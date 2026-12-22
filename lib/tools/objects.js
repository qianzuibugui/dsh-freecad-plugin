/**
 * dsh-freecad-plugin —— 工具族：结构化对象 / 快照 / 回滚 / 重载 / 零件库（obj_* · snapshot · restore · reload_document · parts_list · part_insert）。
 *
 * v2.11.0 拆单体：从 lib/tool-specs.js 抽出；createToolSpecs 只负责组装。
 */
import { NL, T, HOST_MAX, DO_RPC_TIMEOUT, EXPORT_RPC_TIMEOUT, FEM_RPC_TIMEOUT, SEE_RPC_TIMEOUT, RELOAD_RPC_TIMEOUT, MEASURE_DEFAULT_TIMEOUT_S } from './_constants.js';
import { asRecord, invalidArgs, stillRunningResult, toAttachment, parseProps, parseJsonList, resolveExecTimeout, resolveMeasureTimeout, BOARD_PRESETS, enclosureVerdict, pick, capText, ANY_SCHEMA, renderOne } from './_shared.js';
import { formatExecResult, formatJob, formatTaskRecord, formatComment, commentErrorText, fmtSketchConstraint, fmtSketchGeometry, formatSketchStatus, fmtSheetCell, formatSpreadsheetStatus, formatSpreadsheetBind, formatPartDesignStatus, formatExportResult, formatMeasureResult, formatAssemblyInfo, formatEnclosure } from './_format.js';
import { ok, fail } from '../receipt.js';
import { rpcFailCode } from '../envelope.js';
import { snapshotScript, restoreScript, reloadSafetyScript, activate3DViewScript } from '../scripts/doc.js';

export function registerObjects(reg, env) {
    const { ctx, cfg, rpc, runHeadless, host, port, pythonCfg, exportsDirCfg, freecadExeCfg, freecadCmdCfg, headlessImpl, rpcImpl, downHint, lastSeeHashes } = env;

    // ─────────────────────────── 9) fc_obj_create ───────────────────────────
    reg('fc-obj-create', {
        name: 'fc_obj_create',
        description: "【FreeCAD 结构化建对象】用 TypeId + properties 建对象（事务回滚 + 有效性校验 + 受限模式策略）。成功回执带实际 object_name（可能被净化/去重为 Box001）。properties 支持尺寸 / Placement / Vector / 引用 / References / ShapeColor；FEM 类型另传 analysis。失败 mutation=rolled_back 或 retained_invalid。",
        parameters: {
            doc_name: { type: 'string', description: '文档名' },
            name: { type: 'string', description: '对象名（回执返回净化后的实际名）' },
            type: { type: 'string', description: 'TypeId，如 Part::Box / Part::Cylinder / Part::Feature / Draft::Rectangle / Fem::MaterialCommon' },
            properties: { type: 'json', description: 'JSON 对象：属性名 → 值（尺寸、Placement、引用等；没有就传 {}）' },
            analysis: { type: 'string', description: '仅 FEM：放入的 Fem::AnalysisPython 容器对象名（可选）' },
        },
        output: { schema: ANY_SCHEMA, render: renderOne },
        isConcurrencySafe: () => false,
        timeoutMs: T.obj,
        async execute(args) {
            const docName = String(args.doc_name ?? '');
            const name = String(args.name ?? '');
            const type = String(args.type ?? '');
            if (!docName || !name || !type)
                return invalidArgs('doc_name / name / type 都必填。');
            const props = parseProps(args.properties);
            if (props.err)
                return invalidArgs(props.err);
            const objData = { Name: name, Type: type, Properties: props.value };
            if (args.analysis)
                objData.Analysis = String(args.analysis);
            const r = await rpc('create_object', [docName, objData], T.obj);
            if (!r.ok)
                return fail(rpcFailCode(r), '✗ create_object 调用失败：' + String(r.error) + NL + '修法: ' + downHint());
            const res = asRecord(r.result);
            if (res.success === true) {
                const actual = String(res.object_name ?? name);
                return ok('OK',
                    '✓ 已创建 ' + type + ' · object_name: ' + actual +
                    (actual !== name ? '（请求名 "' + name + '" 被净化/去重）' : '') + NL +
                    '后续 fc_obj_edit / fc_obj_get / fc_rt_do 都用 ' + actual + '。');
            }
            const outcome = String(res.mutation_outcome ?? '?');
            const parts = ['✗ 创建失败: ' + String(res.error ?? '?')];
            parts.push('mutation: ' + outcome);
            if (outcome === 'retained_invalid' && res.object_name)
                parts.push('⚠ 对象已创建但无效，保留待检: ' + String(res.object_name) + '（fc_obj_get / fc_audit 查看，必要时删掉或修正）');
            if (outcome === 'cleanup_incomplete' && Array.isArray(res.remaining_objects))
                parts.push('⚠ 清理未完成，残留对象: ' + res.remaining_objects.join(', ') + '——先 fc_scene_info 检查文档再重试');
            if (outcome === 'rolled_back')
                parts.push('已回滚，文档无残留。');
            return fail('OBJECT_FAILED', capText(parts.join(NL)),
                res.mutation_outcome !== undefined && res.mutation_outcome !== null ? { details: { mutation_outcome: outcome } } : undefined);
        },
    });

    // ─────────────────────────── 10) fc_obj_edit ───────────────────────────
    reg('fc-obj-edit', {
        name: 'fc_obj_edit',
        description: "【FreeCAD 结构化改对象】修改已有对象的属性（单事务：失败或结果无效整体回滚，mutation=rolled_back）。properties 属性名 → 值，支持同 fc_obj_create（尺寸 / Placement / Vector / 对象引用 / References / ShapeColor）。obj_name 用实际名（建对象回执的 object_name）。改前先用 fc_obj_get 读当前值。",
        parameters: {
            doc_name: { type: 'string', description: '文档名' },
            obj_name: { type: 'string', description: '对象实际名' },
            properties: { type: 'json', description: 'JSON 对象：属性名 → 值（如 {"Height": 20}）' },
        },
        output: { schema: ANY_SCHEMA, render: renderOne },
        isConcurrencySafe: () => false,
        timeoutMs: T.obj,
        async execute(args) {
            const docName = String(args.doc_name ?? '');
            const objName = String(args.obj_name ?? '');
            if (!docName || !objName)
                return invalidArgs('doc_name / obj_name 必填。');
            const props = parseProps(args.properties);
            if (props.err)
                return invalidArgs(props.err);
            const r = await rpc('edit_object', [docName, objName, { Properties: props.value }], T.obj);
            if (!r.ok)
                return fail(rpcFailCode(r), '✗ edit_object 调用失败：' + String(r.error) + NL + '修法: ' + downHint());
            const res = asRecord(r.result);
            if (res.success === true)
                return ok('OK', '✓ 已编辑 ' + objName + ' · mutation: ' + String(res.mutation_outcome ?? 'completed'));
            return fail('OBJECT_FAILED', capText('✗ 编辑失败: ' + String(res.error ?? '?') + NL + 'mutation: ' + String(res.mutation_outcome ?? '?')),
                res.mutation_outcome !== undefined && res.mutation_outcome !== null ? { details: { mutation_outcome: String(res.mutation_outcome) } } : undefined);
        },
    });

    // ─────────────────────────── 11) fc_obj_delete ───────────────────────────
    reg('fc-obj-delete', {
        name: 'fc_obj_delete',
        description: "【FreeCAD 删对象】删除文档里的对象。被其他对象引用的（布尔的 Base/Tool、组成员等）删不掉——回执会报错，先解除引用。删除无法经插件撤销，risky 操作前先 fc_rt_see 截图存证。",
        parameters: {
            doc_name: { type: 'string', description: '文档名' },
            obj_name: { type: 'string', description: '对象实际名' },
        },
        output: { schema: ANY_SCHEMA, render: renderOne },
        isConcurrencySafe: () => false,
        timeoutMs: T.obj,
        async execute(args) {
            const docName = String(args.doc_name ?? '');
            const objName = String(args.obj_name ?? '');
            if (!docName || !objName)
                return invalidArgs('doc_name / obj_name 必填。');
            const r = await rpc('delete_object', [docName, objName], T.obj);
            if (!r.ok)
                return fail(rpcFailCode(r), '✗ delete_object 调用失败：' + String(r.error) + NL + '修法: ' + downHint());
            const res = asRecord(r.result);
            if (res.success === true)
                return ok('OK', '✓ 已删除 ' + objName);
            return fail('OBJECT_FAILED', '✗ 删除失败: ' + String(res.error ?? '?') + NL + 'mutation: ' + String(res.mutation_outcome ?? '?'),
                res.mutation_outcome !== undefined && res.mutation_outcome !== null ? { details: { mutation_outcome: String(res.mutation_outcome) } } : undefined);
        },
    });

    // ─────────────────────────── 12) fc_obj_get ───────────────────────────
    reg('fc-obj-get', {
        name: 'fc_obj_get',
        description: "【FreeCAD 对象详情】返回对象序列化：Name / Label / TypeId / Properties（全部属性及当前值）/ Placement / Shape（体积、面积、包围盒等）/ ViewObject。编辑前读当前值、建模后核对尺寸都用它。只读。超长时自动降级为摘要（不截坏 JSON）；可用 properties 逗号分隔筛选属性，或 summary=true 强制摘要。",
        parameters: {
            doc_name: { type: 'string', description: '文档名' },
            obj_name: { type: 'string', description: '对象实际名' },
            properties: { type: 'string', description: '可选：逗号分隔的属性名，只返回这些属性（如 "Shape,Placement,Length"）' },
            summary: { type: 'boolean', description: 'true = 只返回摘要（Name/Label/TypeId/Placement/Shape/属性名清单）' },
        },
        output: { schema: ANY_SCHEMA, render: renderOne },
        isConcurrencySafe: () => true,
        timeoutMs: T.obj,
        async execute(args) {
            const docName = String(args.doc_name ?? '');
            const objName = String(args.obj_name ?? '');
            if (!docName || !objName)
                return invalidArgs('doc_name / obj_name 必填。');
            const r = await rpc('get_object', [docName, objName], T.obj);
            if (!r.ok)
                return fail(rpcFailCode(r), '✗ get_object 失败：' + String(r.error) + NL +
                    '修法: 确认 doc_name / obj_name 存在（fc_scene_info 列对象）；' + downHint());
            const obj = asRecord(r.result);
            const allProps = asRecord(obj.Properties);
            const wantProps = args.properties
                ? String(args.properties).split(',').map((s) => s.trim()).filter(Boolean)
                : null;
            let payload = obj;
            if (args.summary === true) {
                payload = {
                    Name: obj.Name, Label: obj.Label, TypeId: obj.TypeId,
                    Placement: obj.Placement, Shape: obj.Shape,
                    PropertyNames: Object.keys(allProps),
                };
            }
            else if (wantProps) {
                const filtered = {};
                for (const k of wantProps)
                    filtered[k] = allProps[k] ?? null;
                payload = { ...obj, Properties: filtered };
            }
            let text;
            try {
                text = JSON.stringify(payload, null, 1);
            }
            catch {
                text = String(payload);
            }
            if (text.length > MAX_EXEC_TEXT) {
                const summary = {
                    Name: obj.Name, Label: obj.Label, TypeId: obj.TypeId,
                    Placement: obj.Placement, Shape: obj.Shape,
                    PropertyNames: Object.keys(allProps),
                    Note: '完整序列化 ' + String(text.length) + ' 字符，超过回执上限；已返回摘要。用 properties="A,B" 筛选属性，或 summary=true 强制摘要。',
                };
                try {
                    text = JSON.stringify(summary, null, 1);
                }
                catch {
                    text = String(summary);
                }
            }
            return ok('OK', text);
        },
    });

    // ─────────────────────────── 15) fc_snapshot ───────────────────────────
    reg('fc-snapshot', {
        name: 'fc_snapshot',
        description: "【FreeCAD 快照】给文档做备份点：把当前状态保存到快照目录，回执含 path + bytes + md5。已存盘文档用 saveCopy 保存当前内存状态（不改文档的文件关联）；未存盘文档会 saveAs 到快照路径（回执 note 说明）。risky 修改前先打快照，回滚用 fc_restore。",
        parameters: {
            doc_name: { type: 'string', description: '文档名（默认活动文档）' },
            label: { type: 'string', description: '快照标签（可选；拼进文件名，如 "before_fillet"）' },
        },
        output: { schema: ANY_SCHEMA, render: renderOne },
        isConcurrencySafe: () => false,
        timeoutMs: T.snapshot,
        async execute(args) {
            const docName = args.doc_name ? String(args.doc_name) : null;
            const label = args.label ? String(args.label) : null;
            const py = snapshotScript({ docName, label, baseDir: '' });
            const r = await rpc('execute_code', [py, null, false], T.snapshot);
            if (!r.ok)
                return fail(rpcFailCode(r), '✗ snapshot 调用失败：' + String(r.error) + NL + '修法: ' + downHint());
            const res = asRecord(r.result);
            const fullText = String(res.message ?? '') + NL + String(res.output ?? '') + NL + String(res.error ?? '');
            const jIdx = fullText.indexOf('FC_SNAPSHOT_JSON');
            const eIdx = fullText.indexOf('FC_SNAPSHOT_ERR');
            if (jIdx >= 0) {
                let info;
                try {
                    info = asRecord(JSON.parse(fullText.slice(jIdx + 'FC_SNAPSHOT_JSON'.length).split(NL)[0]));
                }
                catch (e) {
                    return fail('RECEIPT_PARSE_FAILED', '✗ snapshot 回执解析失败：' + (e instanceof Error ? e.message : String(e)));
                }
                return ok('OK',
                    '✓ 快照完成 · doc: ' + String(info.doc) + NL +
                    'path: ' + String(info.path) + NL +
                    'bytes: ' + String(info.bytes) + ' · md5: ' + String(info.md5) +
                    (info.note ? NL + '⚠ ' + String(info.note) : '') + NL +
                    '回滚用 fc_restore(snapshot_path="' + String(info.path) + '")。');
            }
            if (eIdx >= 0)
                return fail('EXEC_FAILED', '✗ ' + fullText.slice(eIdx + 'FC_SNAPSHOT_ERR'.length).split(NL)[0]);
            return fail('NO_RECEIPT', '✗ snapshot 没有产出回执（exec 可能报错）：' + String(res.error ?? fullText).slice(0, 600));
        },
    });

    // ─────────────────────────── 16) fc_restore ───────────────────────────
    reg('fc-restore', {
        name: 'fc_restore',
        description: "【FreeCAD 回滚】从 fc_snapshot 的快照恢复文档：先自动给当前状态做安全快照（pre_restore，改动不会丢），再关闭当前文档、重开快照文件。回执含重开后的文档名（快照文件名干，后续调用都用它）+ 安全快照路径。注意：当前文档的未保存改动随关闭丢弃——安全快照已把它们存盘，需要时可再恢复。安全快照失败时默认中止恢复、不关闭当前文档；如确认无需安全快照可传 force=true。",
        parameters: {
            snapshot_path: { type: 'string', description: 'fc_snapshot 返回的快照路径' },
            doc_name: { type: 'string', description: '要关闭恢复的文档名（默认活动文档；不存在则直接打开快照）' },
            force: { type: 'boolean', description: 'true = 即使安全快照失败也继续恢复（默认 false）' },
        },
        output: { schema: ANY_SCHEMA, render: renderOne },
        isConcurrencySafe: () => false,
        timeoutMs: T.restore,
        async execute(args) {
            const snapPath = args.snapshot_path ? String(args.snapshot_path) : '';
            if (!snapPath)
                return invalidArgs('snapshot_path 必填（fc_snapshot 返回的 path）。');
            const docName = args.doc_name ? String(args.doc_name) : null;
            const py = restoreScript({ snapPath, docName, baseDir: '', force: args.force === true });
            const r = await rpc('execute_code', [py, null, false], T.restore);
            if (!r.ok)
                return fail(rpcFailCode(r), '✗ restore 调用失败：' + String(r.error) + NL + '修法: ' + downHint());
            const res = asRecord(r.result);
            const fullText = String(res.message ?? '') + NL + String(res.output ?? '') + NL + String(res.error ?? '');
            const jIdx = fullText.indexOf('FC_RESTORE_JSON');
            const eIdx = fullText.indexOf('FC_RESTORE_ERR');
            if (jIdx >= 0) {
                let info;
                try {
                    info = asRecord(JSON.parse(fullText.slice(jIdx + 'FC_RESTORE_JSON'.length).split(NL)[0]));
                }
                catch (e) {
                    return fail('RECEIPT_PARSE_FAILED', '✗ restore 回执解析失败：' + (e instanceof Error ? e.message : String(e)));
                }
                const lines = [
                    '✓ 已恢复 · 重开文档: ' + String(info.opened) + NL +
                    'snapshot: ' + String(info.path),
                ];
                if (info.safety)
                    lines.push('安全快照（恢复前的状态）: ' + String(info.safety));
                if (info.safety_note)
                    lines.push('⚠ ' + String(info.safety_note));
                lines.push('后续 fc_rt_do / fc_obj_* / fc_audit 都用新文档名 ' + String(info.opened) + '。');
                return ok('OK', lines.join(NL));
            }
            if (eIdx >= 0)
                return fail('EXEC_FAILED', '✗ ' + fullText.slice(eIdx + 'FC_RESTORE_ERR'.length).split(NL)[0]);
            return fail('NO_RECEIPT', '✗ restore 没有产出回执（exec 可能报错）：' + String(res.error ?? fullText).slice(0, 600));
        },
    });

    // ─────────────────────────── 18) fc_parts_list ───────────────────────────
    reg('fc-parts-list', {
        name: 'fc_parts_list',
        description: "【FreeCAD 零件库】列出零件库里的 .FCStd 文件（相对路径）。零件库目录是 %APPDATA%\\FreeCAD\\v26-3\\Mod\\parts_library；未装零件库插件时返回空列表。这里返回的路径可直接传给 fc_part_insert 把零件插入当前文档。只读。",
        parameters: {},
        output: { schema: ANY_SCHEMA, render: renderOne },
        isConcurrencySafe: () => true,
        timeoutMs: T.parts,
        async execute() {
            const r = await rpc('get_parts_list', [], T.parts);
            if (!r.ok)
                return fail(rpcFailCode(r), '✗ get_parts_list 调用失败：' + String(r.error) + NL + '修法: ' + downHint());
            const list = Array.isArray(r.result) ? r.result : [];
            if (list.length === 0)
                return ok('NO_PARTS', '零件库：未安装或为空（%APPDATA%\\FreeCAD\\v26-3\\Mod\\parts_library 下无 .FCStd）。仍可用 fc_rt_do / fc_obj_create 直接建模。');
            const lines = ['零件库: ' + String(list.length) + ' 个零件（相对路径，供 fc_part_insert）:'];
            for (const p of list.slice(0, 50))
                lines.push('· ' + String(p));
            if (list.length > 50)
                lines.push('…还有 ' + String(list.length - 50) + ' 个');
            return ok('OK', lines.join(NL));
        },
    });

    // ─────────────────────────── 19) fc_part_insert ───────────────────────────
    reg('fc-part-insert', {
        name: 'fc_part_insert',
        description: "【FreeCAD 从零件库插入】把零件库里的零件插入当前文档（mergeProject）。relative_path 用 fc_parts_list 返回的相对路径（越出库外的路径会被拒绝）。没有打开的文档时会自动新建一个。写操作。",
        parameters: {
            relative_path: { type: 'string', description: 'fc_parts_list 返回的零件相对路径' },
        },
        output: { schema: ANY_SCHEMA, render: renderOne },
        isConcurrencySafe: () => false,
        timeoutMs: T.insert,
        async execute(args) {
            const rel = String(args.relative_path ?? '');
            if (!rel)
                return invalidArgs('relative_path 必填（先用 fc_parts_list 看可用零件）。');
            const r = await rpc('insert_part_from_library', [rel], T.insert);
            if (!r.ok)
                return fail(rpcFailCode(r), '✗ insert_part_from_library 调用失败：' + String(r.error) + NL + '修法: ' + downHint());
            const res = asRecord(r.result);
            if (res.success === true)
                return ok('OK', '✓ 已插入零件: ' + rel + (res.message ? ' · ' + String(res.message) : '') + NL + '用 fc_scene_info / fc_audit 查看插入的对象。');
            return fail('EXEC_FAILED', '✗ 插入失败: ' + String(res.error ?? '?') + NL + '修法: 用 fc_parts_list 确认路径存在且在库内。');
        },
    });

    // ─────────────────────────── 20) fc_reload_document ───────────────────────────
    reg('fc-reload-document', {
        name: 'fc_reload_document',
        description: "【FreeCAD 重开文档】关闭并重开一个文档，拾取外部进程（如 freecadcmd 无头）对文件做的改动。重开后的文档按文件名干命名（可能与原文档名不同），回执含实际新名，后续调用都用新名。重载前自动做 pre_reload 安全快照（saveCopy）；快照失败则中止重载、不关闭文档（可传 force=true 跳过）。未存盘文档（盘上无文件）无法重载。写操作（会关闭当前文档）。",
        parameters: {
            doc_name: { type: 'string', description: '要重载的文档名' },
            force: { type: 'boolean', description: 'true = 跳过 pre_reload 安全快照（默认 false）' },
        },
        output: { schema: ANY_SCHEMA, render: renderOne },
        isConcurrencySafe: () => false,
        timeoutMs: T.reload,
        async execute(args) {
            const docName = String(args.doc_name ?? '');
            if (!docName)
                return invalidArgs('doc_name 必填。');
            const force = args.force === true;
            let safetyPath = null;
            if (!force) {
                const sp = reloadSafetyScript({ docName, baseDir: '' });
                const sr = await rpc('execute_code', [sp, null, false], 30000);
                if (!sr.ok)
                    return fail(rpcFailCode(sr), '✗ pre_reload 安全快照调用失败，已中止重载（未关闭文档）：' + String(sr.error) + NL + '修法: ' + downHint());
                const sres = asRecord(sr.result);
                const sfull = String(sres.message ?? '') + NL + String(sres.output ?? '') + NL + String(sres.error ?? '');
                const sIdx = sfull.indexOf('FC_RELOADSAFE_JSON');
                const seIdx = sfull.indexOf('FC_RELOADSAFE_ERR');
                if (sIdx >= 0) {
                    try {
                        const info = asRecord(JSON.parse(sfull.slice(sIdx + 'FC_RELOADSAFE_JSON'.length).split(NL)[0]));
                        safetyPath = String(info.path ?? '');
                    }
                    catch {
                        return fail('RECEIPT_PARSE_FAILED', '✗ pre_reload 安全快照回执解析失败，已中止重载（未关闭文档）：' + sfull.slice(0, 300));
                    }
                }
                else if (seIdx >= 0) {
                    return fail('EXEC_FAILED',
                        '✗ pre_reload 安全快照失败，已中止重载（未关闭文档）：' +
                        sfull.slice(seIdx + 'FC_RELOADSAFE_ERR'.length).split(NL)[0] + NL +
                        '如确认无未保存改动，可传 force=true 跳过安全快照。');
                }
                else {
                    return fail('NO_RECEIPT', '✗ pre_reload 安全快照没有产出回执，已中止重载（未关闭文档）：' + sfull.slice(0, 300));
                }
            }
            const r = await rpc('reload_document', [docName], RELOAD_RPC_TIMEOUT);
            if (!r.ok)
                return fail(rpcFailCode(r),
                    '✗ reload_document 调用失败：' + String(r.error) + NL + '修法: ' + downHint() +
                    (safetyPath ? NL + '安全快照（重载前）: ' + safetyPath : ''));
            const res = asRecord(r.result);
            if (res.success === true) {
                const newName = String(res.document_name ?? docName);
                // v0.10.1：重开文档后 FreeCAD 会恢复上次的活动子窗口（可能是 TechDraw 图纸页），
                // 图纸页没有 saveImage → 随后的 fc_rt_see 会空回执。这里主动切回 3D 视图。
                const heal = await rpc('execute_code', [activate3DViewScript(), null, false], 20000);
                let healLine = '';
                if (heal.ok) {
                    const hr = asRecord(heal.result);
                    const ht = String(hr.message ?? '') + NL + String(hr.output ?? '') + NL + String(hr.error ?? '');
                    if (ht.includes('FC_ACTIVATE3D_JSON') && ht.includes('"ok": true'))
                        healLine = NL + '已切回 3D 视图（fc_rt_see 可直接截图）。';
                }
                return ok('OK',
                    '✓ 已重载 · 新文档名: ' + newName +
                    (newName !== docName ? '（与原名 "' + docName + '" 不同，按文件名干命名）' : '') + NL +
                    (safetyPath ? '安全快照（重载前）: ' + safetyPath + NL : '') +
                    '后续 fc_rt_do / fc_obj_* / fc_audit 都用 ' + newName + '。' + healLine);
            }
            return fail('EXEC_FAILED',
                '✗ 重载失败: ' + String(res.error ?? '?') + NL + 'mutation: ' + String(res.mutation_outcome ?? '?') +
                (safetyPath ? NL + '安全快照（重载前）: ' + safetyPath : ''),
                res.mutation_outcome !== undefined && res.mutation_outcome !== null ? { details: { mutation_outcome: String(res.mutation_outcome) } } : undefined);
        },
    });
}
