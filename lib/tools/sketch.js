/**
 * dsh-freecad-plugin —— 工具族：Sketcher 约束草图（sketch）。
 *
 * v2.11.0 拆单体：从 lib/tool-specs.js 抽出；createToolSpecs 只负责组装。
 */
import { NL, T, HOST_MAX, DO_RPC_TIMEOUT, EXPORT_RPC_TIMEOUT, FEM_RPC_TIMEOUT, SEE_RPC_TIMEOUT, RELOAD_RPC_TIMEOUT, MEASURE_DEFAULT_TIMEOUT_S } from './_constants.js';
import { asRecord, invalidArgs, stillRunningResult, toAttachment, parseProps, parseJsonList, resolveExecTimeout, resolveMeasureTimeout, BOARD_PRESETS, enclosureVerdict, pick, capText, ANY_SCHEMA, renderOne } from './_shared.js';
import { formatExecResult, formatJob, formatTaskRecord, formatComment, commentErrorText, fmtSketchConstraint, fmtSketchGeometry, formatSketchStatus, sketchVerdict, fmtSheetCell, formatSpreadsheetStatus, formatSpreadsheetBind, formatPartDesignStatus, formatExportResult, formatMeasureResult, formatAssemblyInfo, formatEnclosure } from './_format.js';
import { ok, fail } from '../receipt.js';
import { rpcFailCode } from '../envelope.js';
import { sketchConstraintSpec, sketchScript } from '../scripts/sketch.js';

export function registerSketch(reg, env) {
    const { ctx, cfg, rpc, runHeadless, host, port, pythonCfg, exportsDirCfg, freecadExeCfg, freecadCmdCfg, headlessImpl, rpcImpl, downHint, lastSeeHashes } = env;

    // ─────────────────────────── 28) fc_sketch ───────────────────────────
    reg('fc-sketch', {
        name: 'fc_sketch',
        description: "【Sketcher 约束草图】action: create|add|set_datum|status|delete_constraint。geometry: line/rect/circle/arc/point/polyline；constraints 用 Sketcher.Constraint 参数/命名写法。回执: solve 码+DoF+FullyConstrained+冲突索引+area。dry_run 预检回滚；timeout 秒；详见 references/sketch.md。",
        parameters: {
            action: { type: 'string', description: 'create | add | set_datum | status | delete_constraint（默认 status）' },
            doc_name: { type: 'string', description: '文档名（默认活动文档）' },
            sketch: { type: 'string', description: '草图对象名（create 时 = 新建名字，默认 Sketch）' },
            geometry: { type: 'json', description: 'add 用：几何规格数组，如 [{"type":"rect","at":[0,0],"width":20,"height":30}]' },
            constraints: { type: 'json', description: 'add 用：约束数组，如 [{"type":"Coincident","a":[0,2],"b":[1,1]}, ...]' },
            index: { type: 'json', description: 'set_datum / delete_constraint：约束索引（0 基）或约束名' },
            value: { type: 'json', description: 'set_datum 新值：数字（mm / rad）或带单位字符串 "30 mm" / "45 deg"' },
            dry_run: { type: 'boolean', description: 'true = 预检：在事务里执行并立刻回滚（不写入文档）；用于先验证草图 / 约束是否可解' },
            timeout: { type: 'number', description: 'GUI 线程超时（秒），默认 300，上限 1800；重活调大' },
        },
        output: { schema: ANY_SCHEMA, render: renderOne },
        isConcurrencySafe: () => false,
        timeoutMs: T.model,
        async execute(args) {
            const action = String(args.action ?? 'status').toLowerCase();
            const okActions = ['create', 'add', 'set_datum', 'status', 'delete_constraint'];
            if (!okActions.includes(action))
                return invalidArgs('不认识的 action: ' + action + '（create | add | set_datum | status | delete_constraint）');
            const geom = parseJsonList(args.geometry, 'geometry');
            if (geom.err)
                return invalidArgs(geom.err);
            const cons = parseJsonList(args.constraints, 'constraints');
            if (cons.err)
                return invalidArgs(cons.err);
            for (let i = 0; i < geom.value.length; i++) {
                const g = geom.value[i];
                if (g === null || typeof g !== 'object' || Array.isArray(g) || !g.type)
                    return invalidArgs('geometry[' + i + '] 需要对象且带 type（line / rect / circle / arc / point / polyline）。');
            }
            if (action === 'add' && geom.value.length === 0 && cons.value.length === 0)
                return invalidArgs('add 需要 geometry 和/或 constraints（至少一项）。');
            let consSpecs = [];
            try {
                consSpecs = cons.value.map((c, i) => {
                    try {
                        return sketchConstraintSpec(c);
                    }
                    catch (e) {
                        throw new Error('constraints[' + i + ']: ' + (e instanceof Error ? e.message : String(e)));
                    }
                });
            }
            catch (e) {
                return invalidArgs(e instanceof Error ? e.message : String(e));
            }
            if ((action === 'set_datum' || action === 'delete_constraint') && (args.index === undefined || args.index === null))
                return invalidArgs(action + ' 需要 index（约束索引，0 基，或约束名）');
            if (action === 'set_datum' && (args.value === undefined || args.value === null))
                return invalidArgs('set_datum 需要 value（新值，数字 mm 或带单位字符串 "30 mm"）');
            const tm = resolveExecTimeout(args.timeout);
            if (tm.error)
                return invalidArgs(tm.error);
            const py = sketchScript({
                action,
                docName: args.doc_name ? String(args.doc_name) : null,
                sketchName: args.sketch ? String(args.sketch) : null,
                geometry: geom.value,
                constraints: consSpecs,
                index: args.index ?? null,
                value: args.value ?? null,
                dryRun: args.dry_run === true,
            });
            const r = await rpc('execute_code', [py, tm.seconds, false], tm.rpcMs);
            if (!r.ok)
                return fail(rpcFailCode(r), '✗ fc_sketch 调用失败：' + String(r.error) + NL + '修法: ' + downHint());
            const res = asRecord(r.result);
            const still = stillRunningResult('fc_sketch', res);
            if (still)
                return still;
            const fullText = String(res.message ?? '') + NL + String(res.output ?? '') + NL + String(res.error ?? '');
            const jIdx = fullText.indexOf('FC_SKETCH_JSON');
            if (jIdx >= 0) {
                let info;
                try {
                    info = asRecord(JSON.parse(fullText.slice(jIdx + 'FC_SKETCH_JSON'.length).split(NL)[0]));
                }
                catch {
                    return fail('RECEIPT_PARSE_FAILED', '✗ fc_sketch 回执解析失败：' + String(res.error ?? fullText).slice(0, 500));
                }
                const verdict = sketchVerdict(info);
                const details = { solve: Number(info.solve) };
                if (info.dof !== undefined && info.dof !== null)
                    details.dof = Number(info.dof);
                const text = formatSketchStatus(info);
                return verdict.ok ? ok(verdict.code, text, { details }) : fail(verdict.code, text, { details });
            }
            const eIdx = fullText.indexOf('FC_SKETCH_ERR');
            if (eIdx >= 0)
                return fail('SKETCH_SOLVE_ERROR', '✗ ' + fullText.slice(eIdx + 'FC_SKETCH_ERR'.length).split(NL)[0]);
            return fail('NO_RECEIPT', '✗ fc_sketch 没有产出回执（exec 可能报错）：' + String(res.error ?? fullText).slice(0, 600));
        },
    });
}
