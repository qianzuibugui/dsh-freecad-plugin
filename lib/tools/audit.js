/**
 * dsh-freecad-plugin —— 工具族：体检 / 测量 / 网格（audit · audit_mesh · mesh_repair · measure）。
 *
 * v2.11.0 拆单体：从 lib/tool-specs.js 抽出；createToolSpecs 只负责组装。
 */
import { NL, T, HOST_MAX, DO_RPC_TIMEOUT, EXPORT_RPC_TIMEOUT, FEM_RPC_TIMEOUT, SEE_RPC_TIMEOUT, RELOAD_RPC_TIMEOUT, MEASURE_DEFAULT_TIMEOUT_S } from './_constants.js';
import { asRecord, invalidArgs, stillRunningResult, toAttachment, parseProps, parseJsonList, resolveExecTimeout, resolveMeasureTimeout, BOARD_PRESETS, enclosureVerdict, pick, capText, ANY_SCHEMA, renderOne } from './_shared.js';
import { formatExecResult, formatJob, formatTaskRecord, formatComment, commentErrorText, fmtSketchConstraint, fmtSketchGeometry, formatSketchStatus, fmtSheetCell, formatSpreadsheetStatus, formatSpreadsheetBind, formatPartDesignStatus, formatExportResult, formatMeasureResult, formatAssemblyInfo, formatEnclosure } from './_format.js';
import { ok, fail } from '../receipt.js';
import { rpcFailCode } from '../envelope.js';
import { auditScript, meshAuditScript, meshRepairScript } from '../scripts/audit.js';
import { measureScript } from '../scripts/measure.js';

export function registerAudit(reg, env) {
    const { ctx, cfg, rpc, runHeadless, host, port, pythonCfg, exportsDirCfg, freecadExeCfg, freecadCmdCfg, headlessImpl, rpcImpl, downHint, lastSeeHashes } = env;

    // ─────────────────────────── 5) fc_audit ───────────────────────────
    reg('fc-audit', {
        name: 'fc_audit',
        description: "【几何体检】遍历带 Shape 的对象（忽略草图/基准/Origin），报告 isValid / 实体数 / 体积 / 面积 / 包围盒 / 面数，给 solid-ok / shell / invalid 与总体 PASS / WARN / FAIL。导出前必跑。只读。doc_name 给定时只体检该文档（不给 = 所有打开文档）。",
        parameters: {
            doc_name: { type: 'string', description: '文档名（不给 = 所有打开的文档）' },
        },
        output: { schema: ANY_SCHEMA, render: renderOne },
        isConcurrencySafe: () => true,
        timeoutMs: T.audit,
        async execute(args = {}) {
            const r = await rpc('execute_code', [auditScript({ docName: args.doc_name ? String(args.doc_name) : null }), null, false], T.audit);
            if (!r.ok)
                return fail(rpcFailCode(r), '✗ audit 调用失败：' + String(r.error) + NL + '修法: ' + downHint());
            const res = asRecord(r.result);
            const fullText = String(res.message ?? '') + NL + String(res.output ?? '') + NL + String(res.error ?? '');
            const marker = 'FC_AUDIT_JSON';
            const i = fullText.indexOf(marker);
            if (i < 0) {
                return fail('NO_RECEIPT', '✗ audit 脚本没有产出结果（exec 可能报错）：' +
                    String(res.error ?? fullText).slice(0, 600));
            }
            let rows;
            try {
                rows = JSON.parse(fullText.slice(i + marker.length).split(NL)[0]);
            }
            catch (e) {
                return fail('RECEIPT_PARSE_FAILED', '✗ audit 结果解析失败：' + (e instanceof Error ? e.message : String(e)));
            }
            if (!Array.isArray(rows) || rows.length === 0)
                return ok('NO_SHAPES', '没有带 Shape 的对象可体检（文档是空的？）。');
            const lines = [];
            let failed = 0;
            let warnCount = 0;
            for (const e0 of rows) {
                const e = asRecord(e0);
                let verdict;
                if (e.error !== undefined)
                    verdict = 'error';
                else if (e.valid !== true)
                    verdict = 'invalid-shape';
                else if (Number(e.solids ?? 0) > 0 && Number(e.volume_mm3 ?? 0) > 0)
                    verdict = 'solid-ok';
                else if (Number(e.faces ?? 0) > 0)
                    verdict = 'shell/surface(无实体)';
                else
                    verdict = 'empty';
                if (verdict === 'error' || verdict === 'invalid-shape')
                    failed += 1;
                else if (verdict !== 'solid-ok')
                    warnCount += 1;
                const bb = Array.isArray(e.bbox_mm) ? e.bbox_mm.join('×') : '?';
                lines.push(
                    (verdict === 'solid-ok' ? '✓ ' : '⚠ ') +
                    String(e.doc) + '/' + String(e.name) + ' [' + verdict + ']' +
                    ' vol=' + String(e.volume_mm3 ?? '-') + 'mm³' +
                    ' bbox=' + String(bb) + 'mm' +
                    ' faces=' + String(e.faces ?? '?') +
                    (e.error !== undefined ? ' err=' + String(e.error) : ''),
                );
            }
            const overall = failed > 0 ? 'FAIL（' + String(failed) + ' 个对象无效）'
                : warnCount > 0 ? 'WARN（' + String(warnCount) + ' 个非实体对象）'
                    : 'PASS（全部为有效实体）';
            const text = lines.join(NL) + NL + '总体: ' + overall;
            if (failed > 0)
                return fail('AUDIT_FAIL', text);
            if (warnCount > 0)
                return ok('AUDIT_WARN', text);
            return ok('AUDIT_PASS', text);
        },
    });

    // ─────────────────────────── 26) fc_audit_mesh ───────────────────────────
    reg('fc-audit-mesh', {
        name: 'fc_audit_mesh',
        description: "【网格体检】3D 打印前质量门：把 Shape 网格化（或读 Mesh::Feature / STL 文件），报告水密 solid / 非流形 / 自交 / 非法点 / 邻接 / 朝向 / 分量 / facets / volume / area → PASS / FAIL。只读；导出 STL 前建议跑；fc_mesh_repair 可修。",
        parameters: {
            doc_name: { type: 'string', description: '文档名（默认活动文档）' },
            object: { type: 'string', description: '对象名（Part Shape 或 Mesh::Feature）；不给 = 文档里全部' },
            path: { type: 'string', description: 'STL 文件路径：体检该文件（忽略 object / doc_name）' },
            linear_deflection: { type: 'number', description: 'Shape→网格 线性偏差 mm（默认 0.1）' },
            angular_deflection: { type: 'number', description: 'Shape→网格 角度偏差 rad（默认 0.5）' },
        },
        output: { schema: ANY_SCHEMA, render: renderOne },
        isConcurrencySafe: () => true,
        timeoutMs: T.audit,
        async execute(args) {
            const py = meshAuditScript({
                docName: args.doc_name ? String(args.doc_name) : null,
                objName: args.object ? String(args.object) : null,
                stlPath: args.path ? String(args.path) : null,
                ld: args.linear_deflection,
                ad: args.angular_deflection,
            });
            const r = await rpc('execute_code', [py, null, false], T.audit);
            if (!r.ok)
                return fail(rpcFailCode(r), '✗ 网格体检调用失败：' + String(r.error) + NL + '修法: ' + downHint());
            const res = asRecord(r.result);
            const fullText = String(res.message ?? '') + NL + String(res.output ?? '') + NL + String(res.error ?? '');
            const jIdx = fullText.indexOf('FC_MESHAUDIT_JSON');
            if (jIdx >= 0) {
                let rows;
                try {
                    rows = JSON.parse(fullText.slice(jIdx + 'FC_MESHAUDIT_JSON'.length).split(NL)[0]);
                }
                catch {
                    return fail('RECEIPT_PARSE_FAILED', '✗ 网格体检回执解析失败：' + String(res.error ?? fullText).slice(0, 500));
                }
                if (!Array.isArray(rows) || rows.length === 0)
                    return ok('NO_MESH', '没有可体检的网格（文档里没有带 Shape / Mesh 的对象？）');
                const lines = [];
                let bad = 0;
                for (const r0 of rows) {
                    const e = asRecord(r0);
                    if (e.verdict !== 'PASS')
                        bad += 1;
                    lines.push(
                        (e.verdict === 'PASS' ? '✓ ' : '⚠ ') + '网格体检 [' + String(e.verdict) + '] ' + String(e.doc) + '/' + String(e.name) + NL +
                        '  facets ' + String(e.facets ?? '?') + ' · points ' + String(e.points ?? '?') + ' · edges ' + String(e.edges ?? '?') +
                        ' · volume ' + String(e.volume_mm3 ?? '?') + ' mm³ · area ' + String(e.area_mm2 ?? '?') + ' mm²' +
                        ' · avg_wall~' + String(e.avg_wall_mm ?? '?') + ' mm（2V/A 启发式）' + NL +
                        '  solid ' + String(e.solid) + ' · non-manifold ' + String(e.non_manifold) +
                        ' · self-intersections ' + String(e.self_intersections) +
                        ' · invalid_points ' + String(e.invalid_points) + ' · corrupted ' + String(e.corrupted_facets) +
                        ' · invalid_neighbourhood ' + String(e.invalid_neighbourhood) +
                        ' · non_uniform_oriented ' + String(e.non_uniform_oriented) +
                        ' · components ' + String(e.components ?? '?') +
                        (e.error ? NL + '  error: ' + String(e.error) : ''),
                    );
                }
                const text =
                    (bad === 0 ? '✓ 网格体检 PASS' : '⚠ 网格体检 FAIL') +
                    '（' + String(rows.length - bad) + '/' + String(rows.length) + ' 个 PASS）' + NL +
                    lines.join(NL);
                return bad === 0 ? ok('MESH_PASS', text) : fail('MESH_FAIL', text);
            }
            const eIdx = fullText.indexOf('FC_MESHAUDIT_ERR');
            if (eIdx >= 0)
                return fail('MESH_FAIL', '✗ ' + fullText.slice(eIdx + 'FC_MESHAUDIT_ERR'.length).split(NL)[0]);
            return fail('NO_RECEIPT', '✗ 网格体检没有产出回执（exec 可能报错）：' + String(res.error ?? fullText).slice(0, 600));
        },
    });

    // ─────────────────────────── 27) fc_mesh_repair ───────────────────────────
    reg('fc-mesh-repair', {
        name: 'fc_mesh_repair',
        description: "【网格修复】把对象（Part Shape 或 Mesh::Feature）的网格修一遍（去重 / 去非流形 / 修自交 / 法线 / 补洞 / 去重面），存成新 Mesh::Feature（默认 <object>_repaired）。回执含 before / after 体检 + steps + 新名；path 给定时写 STL。修完用 fc_audit_mesh 复核。写操作。",
        parameters: {
            doc_name: { type: 'string', description: '文档名（默认活动文档）' },
            object: { type: 'string', description: '源对象名（必填；Part Shape 或 Mesh::Feature）' },
            name: { type: 'string', description: '新 Mesh::Feature 对象名（默认 <object>_repaired）' },
            path: { type: 'string', description: '可选：修复后的网格写 STL 到该路径' },
            hole_length: { type: 'number', description: 'fillupHoles 的洞边长上限（默认 1000）' },
            linear_deflection: { type: 'number', description: 'Shape→网格 线性偏差 mm（默认 0.1）' },
            angular_deflection: { type: 'number', description: 'Shape→网格 角度偏差 rad（默认 0.5）' },
        },
        output: { schema: ANY_SCHEMA, render: renderOne },
        isConcurrencySafe: () => false,
        timeoutMs: T.audit,
        async execute(args) {
            if (!args.object)
                return invalidArgs('object 必填：要修的对象名（Part Shape 或 Mesh::Feature）。');
            const py = meshRepairScript({
                docName: args.doc_name ? String(args.doc_name) : null,
                objName: String(args.object),
                newName: args.name ? String(args.name) : null,
                stlOutPath: args.path ? String(args.path) : null,
                holeLength: args.hole_length,
                ld: args.linear_deflection,
                ad: args.angular_deflection,
            });
            const r = await rpc('execute_code', [py, null, false], T.audit);
            if (!r.ok)
                return fail(rpcFailCode(r), '✗ 网格修复调用失败：' + String(r.error) + NL + '修法: ' + downHint());
            const res = asRecord(r.result);
            const fullText = String(res.message ?? '') + NL + String(res.output ?? '') + NL + String(res.error ?? '');
            const jIdx = fullText.indexOf('FC_MESHREPAIR_JSON');
            if (jIdx >= 0) {
                let info;
                try {
                    info = asRecord(JSON.parse(fullText.slice(jIdx + 'FC_MESHREPAIR_JSON'.length).split(NL)[0]));
                }
                catch {
                    return fail('RECEIPT_PARSE_FAILED', '✗ 网格修复回执解析失败：' + String(res.error ?? fullText).slice(0, 500));
                }
                const b = asRecord(info.before);
                const a = asRecord(info.after);
                const text =
                    '✓ 网格修复完成 → ' + String(info.name) + NL +
                    'source: ' + String(info.source) + NL +
                    'before: ' + String(b.verdict) + ' · solid ' + String(b.solid) + ' · facets ' + String(b.facets ?? '?') + NL +
                    'after:  ' + String(a.verdict) + ' · solid ' + String(a.solid) + ' · facets ' + String(a.facets ?? '?') + NL +
                    'steps: ' + JSON.stringify(info.steps ?? []) + NL +
                    (info.path ? 'stl: ' + String(info.path) + NL : '') +
                    '复核：fc_audit_mesh(object="' + String(info.name) + '")。';
                // 修复后的体检结论就是这次修复的质量结论：PASS → MESH_PASS；仍未通过 → MESH_FAIL。
                return a.verdict === 'PASS' ? ok('MESH_PASS', text, { result: info })
                    : fail('MESH_FAIL', text, { result: info });
            }
            const eIdx = fullText.indexOf('FC_MESHREPAIR_ERR');
            if (eIdx >= 0)
                return fail('MESH_FAIL', '✗ ' + fullText.slice(eIdx + 'FC_MESHREPAIR_ERR'.length).split(NL)[0]);
            return fail('NO_RECEIPT', '✗ 网格修复没有产出回执（exec 可能报错）：' + String(res.error ?? fullText).slice(0, 600));
        },
    });

    // ─────────────────────────── 31) fc_measure ───────────────────────────
    reg('fc-measure', {
        name: 'fc_measure',
        description: "【测量 / 干涉检查】只读。action: distance（a+b 或对象/子元素最短距离）| angle（两边/两面夹角）| diameter（圆边/圆弧/圆柱面）| interference（a+b 或 objects 两两查重叠体积，tolerance 默认 1e-6 mm³）。引用: 对象名或 Object.Face1 / Object.Edge2 / Object.Vertex3。干涉命中 → INTERFERENCE_FOUND；timeout 秒（默认 300，上限 1800）。",
        parameters: {
            action: { type: 'string', description: 'distance | angle | diameter | interference' },
            doc_name: { type: 'string', description: '文档名（默认活动文档）' },
            a: { type: 'string', description: 'distance / angle / diameter / interference：对象名或 Object.Face1 / Object.Edge2 / Object.Vertex3' },
            b: { type: 'string', description: 'distance / angle / interference：第二个引用' },
            objects: { type: 'json', description: 'interference：对象引用数组（两两检查），如 ["PartA","PartB","PartC"]' },
            tolerance: { type: 'number', description: 'interference：重叠体积阈值 mm³（默认 1e-6）' },
            timeout: { type: 'number', description: 'GUI 线程超时（秒），默认 300，上限 1800；大装配 / 多对干涉调大' },
        },
        output: { schema: ANY_SCHEMA, render: renderOne },
        isConcurrencySafe: () => true,
        timeoutMs: T.measure,
        async execute(args) {
            const action = String(args.action ?? '').toLowerCase();
            if (!['distance', 'angle', 'diameter', 'interference'].includes(action))
                return invalidArgs('不认识的 action: ' + action + '（distance | angle | diameter | interference）');
            const objects = parseJsonList(args.objects, 'objects');
            if (objects.err)
                return invalidArgs(objects.err);
            if ((action === 'distance' || action === 'angle') && (!args.a || !args.b))
                return invalidArgs(action + ' 需要 a 和 b（对象名或 Object.Face1 / Object.Edge2 / Object.Vertex3）');
            if (action === 'diameter' && !args.a)
                return invalidArgs('diameter 需要 a（对象名或 Object.Edge1 / Object.Face1）');
            if (action === 'interference' && !(args.a && args.b) && objects.value.length < 2)
                return invalidArgs('interference 需要 a + b，或 objects 数组（至少 2 个对象）');
            const tm = resolveMeasureTimeout(args.timeout);
            if (tm.error)
                return invalidArgs(tm.error);
            const py = measureScript({
                action,
                docName: args.doc_name ? String(args.doc_name) : null,
                a: args.a ? String(args.a) : null,
                b: args.b ? String(args.b) : null,
                objects: objects.value,
                tolerance: args.tolerance,
            });
            const r = await rpc('execute_code', [py, tm.seconds, false], tm.rpcMs);
            if (!r.ok)
                return fail(rpcFailCode(r), '✗ fc_measure 调用失败：' + String(r.error) + NL + '修法: ' + downHint());
            const res = asRecord(r.result);
            const still = stillRunningResult('fc_measure', res);
            if (still)
                return still;
            const fullText = String(res.message ?? '') + NL + String(res.output ?? '') + NL + String(res.error ?? '');
            const jIdx = fullText.indexOf('FC_MEASURE_JSON');
            if (jIdx >= 0) {
                let info;
                try {
                    info = asRecord(JSON.parse(fullText.slice(jIdx + 'FC_MEASURE_JSON'.length).split(NL)[0]));
                }
                catch (e) {
                    return fail('RECEIPT_PARSE_FAILED', '✗ fc_measure 回执解析失败：' + (e instanceof Error ? e.message : String(e)));
                }
                const text = formatMeasureResult(info);
                if (action === 'interference') {
                    if (info.interferes === true)
                        return fail('INTERFERENCE_FOUND', text, { result: info });
                    if (Number(info.errors ?? 0) > 0)
                        return fail('MEASURE_FAILED', text, { result: info });
                }
                return ok('OK', text, { result: info });
            }
            const eIdx = fullText.indexOf('FC_MEASURE_ERR');
            if (eIdx >= 0)
                return fail('MEASURE_FAILED', '✗ ' + fullText.slice(eIdx + 'FC_MEASURE_ERR'.length).split(NL)[0]);
            return fail('NO_RECEIPT', '✗ fc_measure 没有产出回执（exec 可能报错）：' + String(res.error ?? fullText).slice(0, 600));
        },
    });
}
