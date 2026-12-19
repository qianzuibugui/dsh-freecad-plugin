/**
 * dsh-freecad-plugin —— host 侧入口（v0.7.0）。
 *
 * 对齐 dsh-blender-plugin 的体验：33 个工具让 AI 直接驱动 FreeCAD——
 *   fc_health / fc_scene_info / fc_rt_do / fc_rt_see / fc_audit / fc_export
 *   + fc_rt_do_async / fc_rt_job（重活走后台线程，接 addon execute_code_async）
 *   + fc_obj_create / fc_obj_edit / fc_obj_delete / fc_obj_get（结构化对象操作，object_factory）
 *   + fc_selection / fc_task_status（选择锚点读取 / 同步 GUI 任务轮询）
 *   + fc_snapshot / fc_restore（文档备份点 / 回滚，saveCopy + open）
 *   + fc_fem_run（CalculiX FEM 求解；ccx/gmsh 用 FreeCAD 自带二进制）
 *   + fc_parts_list / fc_part_insert（零件库浏览 / 从库插入零件）
 *   + fc_reload_document（重开文档，拾取外部进程的文件改动）
 *   + fc_comment_create / fc_comment_list / fc_comment_update / fc_comment_delete / fc_comment_confirm
 *     （空间注释：3D 标记 + sidecar 持久化；生命周期 open → resolution_proposed → resolved）
 *   + fc_techdraw_export（TechDraw 工程图：建页 + 投影视图 → 导出 PDF/SVG，补工程交付闭环）
 *   + fc_techdraw_dimension（TechDraw 尺寸标注：给投影视图加 DrawViewDimension；fc_techdraw_export 加 page 复导出）
 *   + fc_sketch（Sketcher 约束草图：create / add 几何·约束 / set_datum / delete_constraint / status）
 * fc_export（v0.7.0）：加 3mf 格式 + STL 网格精度参数（linear/angular deflection）。
 * 空间注释（v0.8.0）：补上 addon 已有但插件没包装的 5 个 spatial-comment RPC 方法。
 * TechDraw 工程图（v0.9.0）：fc_techdraw_export——3D 模型出 2D 工程图（PDF/SVG）。
 * 工程加固（v0.10.0）：返回出口门（losslessSanitize，lib/sanitize.js）+ daemon 看护（pingDaemons，每 30s）
 *   + 按工具注册隔离 + __internals 测试接缝；宿主集成契约见 docs/INTEGRATION.md。
 * 视口修复（v0.10.1）：TechDraw 导出 / reload 后活动子窗口可能停在图纸页（MDIViewPage，无 saveImage）
 *   → fc_rt_see 空回执。现导出 / reload 后自动切回 3D 视图（activateView）；fc_rt_see 空回执时
 *   自动 heal 重试一次，仍失败给明确文案（不再误报"文档没打开"）。
 * 尺寸标注（v0.11.0）：fc_techdraw_dimension——Distance/DistanceX/DistanceY/Radius/Diameter/Angle/Angle3Pt；
 *   refs 0 基子元素名（Edge0/Vertex0）；x/y 不给则自动定位；fc_techdraw_export 加 page 参数复导出已有页面。
 * DXF 导出（v0.12.0）：fc_export_dxf——Import.writeDXFShape（AC1014）；3D Shape 边 或 TechDraw 视图 2D 可见边；
 *   use_polyline；TechDrawGui 无 DXF（spike 结论）。
 * 网格体检 + 修复（v0.13.0）：fc_audit_mesh（isSolid / 非流形 / 自交 / 非法点 / 朝向 → PASS/FAIL）+
 *   fc_mesh_repair（去重 → removeNonManifolds → fixSelfIntersections → harmonizeNormals → fillupHoles → 新 Mesh::Feature）。
 * Sketcher 约束草图（v0.14.0）：fc_sketch——create / add（几何 + 约束）/ set_datum / delete_constraint / status；
 *   solve() 码 + DoF + FullyConstrained + 冲突/冗余索引 + 闭合面积（Wire → Part.Face）；全约束 = solve 0 且 DoF 0。
 * Spreadsheet 参数表（v0.15.0）：fc_spreadsheet——create / set（cells + alias + 公式）/ status / bind（对象属性 ←
 *   FreeCAD 表达式）/ unbind；回执含每格 contents/value/alias、used_range、state、errors、表达式引用清单。
 * PartDesign 特征树（v0.16.0）：fc_partdesign——create_body / add_feature（pad / pocket / fillet / chamfer / pattern）/
 *   status；失败走事务回滚（openTransaction → abortTransaction，无残留）。
 * 通道升级（v0.4.0）：优先走持久 daemon（runtime/fc_rpc_daemon.py，行 JSON 协议），
 *   daemon 起不来时回退一次性 spawn（fc_rpc.py）——每调省 ~200-400ms 解释器启动。
 * 通道升级（v0.6.0）：daemon 每请求一线程并发（addon 是 ThreadingMixIn），非 GUI 方法
 *   不再被长 execute_code 阻塞；fc_health 增报 FEM 工具链/零件库/daemon 状态；
 *   fc_rt_see 帧去重（同画面不重复附附件，force=true 可强制）。
 * 通道：Node → 随包 Python helper（runtime/fc_rpc.py，xmlrpc.client stdlib）
 *   → FreeCADMCP addon XML-RPC（默认 127.0.0.1:9875）。
 *
 * 配置（cordis.patch.yml 的 config）：
 *   rpcHost / rpcPort / python / exportsDir，全部可选，见 docs/DETAIL.md。
 */
import { createHash } from 'node:crypto';
import { defineTool } from '@deepseek-ai/dsh-tools';
import { rpcCall, findPython, channelStatus, pingDaemons } from './lib/rpc.js';
import { registerBundledSkill } from './lib/skill.js';
import { losslessSanitize, guardToolExecute } from './lib/sanitize.js';
import { auditScript, exportScript, snapshotScript, restoreScript, femProbeScript, techDrawScript, activate3DViewScript, techDrawDimensionScript, dxfExportScript, meshAuditScript, meshRepairScript, sketchScript, sketchConstraintSpec, spreadsheetScript, partDesignScript } from './lib/scripts.js';

export const name = 'dsh-freecad-plugin';
export const inject = ['tools'];

const VERSION = '0.16.0';
const NL = String.fromCharCode(10);
const T = {
    health: 15000,
    scene: 30000,
    see: 60000,
    do: 180000,
    audit: 90000,
    export: 180000,
    launch: 30000,
    job: 30000,
    obj: 60000,
    sel: 30000,
    task: 15000,
    snapshot: 60000,
    restore: 60000,
    fem: 615000,
    parts: 15000,
    insert: 60000,
    reload: 60000,
    comment: 30000,
    techdraw: 180000,
};

// —— 图像附件（对齐 dsh-blender-plugin lib/utils/image.js：失败不静默，返回 why 由调用方写进文本）——
async function toAttachment(ctx, data, filename) {
    try {
        const attachments = ctx.get('attachments');
        if (!attachments)
            return { why: '宿主没有 attachments 服务（ctx.get("attachments") 为空）' };
        const mediaTypes = attachments.imageLimits?.mediaTypes ?? [];
        if (!mediaTypes.includes('image/png'))
            return { why: '宿主 imageLimits.mediaTypes 不含 image/png（' + JSON.stringify(mediaTypes) + '）' };
        const ref = await attachments.saveImage({ data, mediaType: 'image/png', name: filename });
        return {
            ref: {
                attachmentId: ref.attachmentId,
                mediaType: ref.mediaType,
                bytes: ref.bytes,
                width: ref.width,
                height: ref.height,
                ...(ref.name === undefined ? {} : { name: ref.name }),
            },
        };
    }
    catch (e) {
        return { why: 'saveImage 失败：' + (e instanceof Error ? e.message : String(e)) };
    }
}

function asRecord(x) {
    return x !== null && typeof x === 'object' && !Array.isArray(x) ? x : {};
}

// defineTool 契约：output { schema, render } 必填；render 把 {text, image} 回执映射成 ContentBlock[]
// （形态对齐 dsh-blender-plugin lib/ui/cards.js 的 renderOne）。
const ANY_SCHEMA = { type: 'json' };
function renderOne(_args, value) {
    const v = asRecord(value);
    const blocks = [{ type: 'text', text: String(v.text ?? '') }];
    if (v.image)
        blocks.push({ type: 'image', attachment: v.image });
    return blocks;
}

function pick(obj, ...keys) {
    for (const k of keys) {
        if (obj && obj[k] !== undefined && obj[k] !== null)
            return obj[k];
    }
    return undefined;
}

// execute_code 的返回体：{success, mutation_outcome, message | error, output?, task_id?}
// GUI 线程超时时 addon 返回 task_id + mutation_outcome="still_running"（gui_dispatch.py L560）：
// 任务仍在 GUI 线程跑、并没有失败——直接重发同样的代码会堆积任务卡死 GUI，
// 所以回执里显式给出 task_id 并指引先用 fc_health 确认空闲再决定重试。
const MAX_EXEC_TEXT = 16 * 1024;

// 回执文本上限：脚本 print 洪水（几 MB 的列表 dump）不能直灌模型上下文。
function capText(s) {
    if (s.length <= MAX_EXEC_TEXT)
        return s;
    return s.slice(0, MAX_EXEC_TEXT) +
        NL + '…[回执已截断：共 ' + String(s.length) + ' 字符，保留前 ' + String(MAX_EXEC_TEXT) +
        ']。脚本 print 过多时请把结果写文件、只 print 摘要。';
}

function formatExecResult(r) {
    if (!r.ok)
        return null;
    const res = asRecord(r.result);
    if (res.success === true) {
        return capText(String(res.message ?? 'executed'));
    }
    const parts = ['✗ ' + String(res.error ?? '未知错误')];
    if (res.output)
        parts.push('stdout: ' + String(res.output));
    parts.push('mutation: ' + String(res.mutation_outcome ?? '?'));
    if (res.task_id !== undefined && res.task_id !== null)
        parts.push('task_id: ' + String(res.task_id));
    if (res.mutation_outcome === 'still_running')
        parts.push('⚠ 任务仍在 GUI 线程运行、并未失败：不要直接重发同样的代码（会堆积任务卡死 GUI）。' +
            '先等一会，用 fc_health 确认 quiescent=true 且队列为 0，再决定要不要重试。');
    if (String(res.error ?? '').includes('RESTRICTED_MODE'))
        parts.push('提示：addon 处于受限模式（restricted_mode），本次操作被拒绝——' +
            '在 addon 设置里关闭受限模式，或改用策略 project_roots 内的文档后重试。');
    return capText(parts.join(NL));
}

// 异步任务记录（addon _record_job）：{id, state, started, finished?, code?, mutation_outcome?, error?, traceback?}
function formatJob(job) {
    const id = String(job.id ?? '?');
    const state = String(job.state ?? '?');
    let line = '[' + state + '] ' + id;
    if (job.code)
        line += ' · code: ' + String(job.code).slice(0, 80).split(NL).join(' ');
    if (state === 'running')
        line += ' · 仍在运行（稍后再 poll）';
    else if (state === 'done')
        line += ' · ✓ 完成 · mutation: ' + String(job.mutation_outcome ?? 'completed');
    else if (state === 'failed') {
        line += ' · ✗ 失败: ' + String(job.error ?? '?');
        if (job.traceback)
            line += NL + String(job.traceback).split(NL).slice(-15).join(NL);
    }
    return line;
}

// properties 参数：宿主一般直接传对象；模型偶尔会传 JSON 字符串——两种都接，解析失败给友好错误。
function parseProps(raw) {
    if (raw === undefined || raw === null)
        return { value: {} };
    let v = raw;
    if (typeof v === 'string') {
        try {
            v = JSON.parse(v);
        }
        catch (e) {
            return { err: '✗ properties 不是合法 JSON：' + (e instanceof Error ? e.message : String(e)) };
        }
    }
    if (typeof v !== 'object' || Array.isArray(v))
        return { err: '✗ properties 必须是 JSON 对象（属性名 → 值）。' };
    return { value: v };
}

// 同步 GUI 任务记录（addon task_history）：{task_id, state, operation?, started, finished?, mutation_outcome?, result?, result_truncated?, error?, caller_timed_out?}
function formatTaskRecord(t) {
    const id = String(t.task_id ?? '?');
    const state = String(t.state ?? '?');
    let line = '[' + state + '] ' + id;
    if (t.operation)
        line += ' · ' + String(t.operation);
    if (state === 'done') {
        line += ' · mutation: ' + String(t.mutation_outcome ?? 'completed');
        if (t.result !== undefined) {
            const r = typeof t.result === 'string' ? t.result : JSON.stringify(t.result);
            line += ' · result: ' + String(r).slice(0, 800) + (t.result_truncated ? '…(结果已截断)' : '');
        }
    }
    else if (state === 'failed' || state === 'cancelled') {
        line += ' · ' + String(t.error ?? '?');
    }
    else if (state === 'timed_out_running') {
        line += ' · 调用方已超时、任务仍在 GUI 线程跑——稍后再 poll，别重发';
    }
    else {
        line += ' · 排队/运行中（稍后再 poll）';
    }
    return line;
}

// 空间注释回执折算（v0.8.0）：单条注释摘要 + 错误（含受限模式提示）。
// 5 个 spatial-comment 方法都在 addon 的 BLOCKED_METHODS 里——受限模式下走 XML-RPC Fault
// （r.ok=false，error 含 RESTRICTED_MODE），这里折算成友好提示而不是裸报错。
function formatComment(c) {
    const cc = asRecord(c);
    const a = asRecord(cc.anchor);
    const p = asRecord(a.position);
    const pos = Number.isFinite(Number(p.x)) && Number.isFinite(Number(p.y)) && Number.isFinite(Number(p.z))
        ? '(' + String(p.x) + ', ' + String(p.y) + ', ' + String(p.z) + ')' : '-';
    const text = String(cc.text ?? '').split(NL)[0];
    return '[' + String(cc.status ?? '?') + '] ' + String(cc.id ?? '?') +
        ' · ' + String(cc.kind ?? '?') +
        ' · ' + (text.length > 60 ? text.slice(0, 60) + '…' : text) +
        ' · ' + String(a.type ?? '?') +
        (a.object_name ? ' object=' + String(a.object_name) : '') +
        (a.subelement ? ' sub=' + String(a.subelement) : '') +
        ' pos=' + pos;
}
function commentErrorText(r, res) {
    const res0 = res ?? {};
    const msg = String(res0.error ?? (r && r.error) ?? '未知错误');
    const parts = ['✗ ' + msg];
    if ((msg + ' ' + String((r && r.error) ?? '')).includes('RESTRICTED_MODE'))
        parts.push('⚠ addon 处于受限模式（restricted_mode），空间注释方法被禁用——在 addon 设置里关闭受限模式后重试。');
    return capText(parts.join(NL));
}

// ── v0.14.0：fc_sketch 回执折算 ─────────────────────────────────────────────
// 约束规格数组：宿主传数组，模型偶尔传 JSON 字符串——两种都接。
function parseJsonList(raw, label) {
    if (raw === undefined || raw === null)
        return { value: [] };
    let v = raw;
    if (typeof v === 'string') {
        try {
            v = JSON.parse(v);
        }
        catch (e) {
            return { err: '✗ ' + label + ' 不是合法 JSON：' + (e instanceof Error ? e.message : String(e)) };
        }
    }
    if (!Array.isArray(v))
        return { err: '✗ ' + label + ' 必须是 JSON 数组。' };
    return { value: v };
}
function fmtSketchConstraint(c) {
    const cc = asRecord(c);
    let s = '#' + String(cc.i ?? '?') + ' ' + String(cc.type ?? '?');
    if (cc.name)
        s += ' "' + String(cc.name) + '"';
    if (cc.value !== undefined)
        s += ' = ' + String(cc.value);
    const f = cc.first, s2 = cc.second, t = cc.third;
    if (Array.isArray(f))
        s += ' [' + f.join(':') + (Array.isArray(s2) ? ' → ' + s2.join(':') : '') + (Array.isArray(t) ? ' → ' + t.join(':') : '') + ']';
    if (cc.driving === false)
        s += ' (driven)';
    return s;
}
function fmtSketchGeometry(g) {
    const gg = asRecord(g);
    let s = '#' + String(gg.i ?? '?') + ' ' + String(gg.type ?? '?');
    if (gg.construction)
        s += ' (construction)';
    if (Array.isArray(gg.from) && Array.isArray(gg.to))
        s += ' (' + gg.from.join(',') + ') → (' + gg.to.join(',') + ')';
    if (Array.isArray(gg.center))
        s += ' center (' + gg.center.join(',') + ')' + (gg.radius !== undefined ? ' r ' + String(gg.radius) : '');
    return s;
}
function formatSketchStatus(info) {
    const solve = Number(info.solve);
    const dof = info.dof === undefined || info.dof === null ? '?' : String(info.dof);
    const nm = String(info.sketch ?? '?');
    const fc = solve === 0 && Number(info.dof) === 0 && info.fully_constrained === true;
    const empty = Number(info.geometry_count) === 0;
    let head;
    if (fc && empty)
        head = '✓ fc_sketch ' + nm + ' · 空草图（0 几何）· DoF 0 · solve 0';
    else if (fc)
        head = '✓ fc_sketch ' + nm + ' · 全约束（DoF 0）· solve 0';
    else if (solve === 0)
        head = '⚠ fc_sketch ' + nm + ' · 欠约束（DoF ' + dof + '）· solve 0';
    else if (solve === -4)
        head = '✗ fc_sketch ' + nm + ' · 过约束（solve -4）· DoF ' + dof;
    else if (solve === -3)
        head = '✗ fc_sketch ' + nm + ' · 冲突约束（solve -3）· DoF ' + dof;
    else if (solve === -2)
        head = '✗ fc_sketch ' + nm + ' · 冗余约束（solve -2）· DoF ' + dof;
    else if (solve === -5)
        head = '✗ fc_sketch ' + nm + ' · 畸形约束（solve -5）· DoF ' + dof;
    else if (solve === -1)
        head = '✗ fc_sketch ' + nm + ' · 求解错误（solve -1）· DoF ' + dof;
    else
        head = '⚠ fc_sketch ' + nm + ' · solve ' + String(info.solve) + ' · DoF ' + dof;
    const lines = [head];
    lines.push('  geometry ' + String(info.geometry_count ?? '?') + ' · constraints ' + String(info.constraint_count ?? '?') +
        ' · closed ' + String(info.closed) + ' · area ' +
        (info.area === null || info.area === undefined ? '-' : String(info.area) + ' mm²') +
        ' · bbox ' + (Array.isArray(info.bbox) ? info.bbox.map((v) => String(v)).join(' × ') + ' mm' : '-'));
    const flags = [];
    for (const k of ['conflicting', 'redundant', 'partially_redundant', 'malformed'])
        if (Array.isArray(info[k]) && info[k].length)
            flags.push(k + ' ' + JSON.stringify(info[k]));
    if (flags.length)
        lines.push('  ⚠ ' + flags.join(' · '));
    if (Array.isArray(info.constraints) && info.constraints.length) {
        lines.push('  constraints:');
        for (const c of info.constraints)
            lines.push('    ' + fmtSketchConstraint(c));
    }
    if (Array.isArray(info.geometry) && info.geometry.length) {
        lines.push('  geometry:');
        for (const g of info.geometry)
            lines.push('    ' + fmtSketchGeometry(g));
    }
    if (fc && empty)
        lines.push('  → 空草图：fc_sketch action=add geometry=[...] 画几何（line / rect / circle / arc / point / polyline）。');
    else if (fc)
        lines.push('  → 全约束。改值：fc_sketch action=set_datum index=<i> value=<新值>，重算后看 area / bbox。');
    else if (solve === 0)
        lines.push('  → 还有 ' + dof + ' 个自由度：继续 fc_sketch action=add constraints=[...] 加约束，直到 DoF 0（solve 0）。');
    else
        lines.push('  → ' + (flags.length ? '看上面的冲突/冗余索引和 constraints 清单；' : '') +
            '用 fc_sketch action=delete_constraint index=<i> 删掉一条再 action=status。');
    if (info.changed)
        lines.push('  changed: #' + String(info.changed.index) + ' ' + String(info.changed.from) + ' → ' + String(info.changed.to));
    if (info.created)
        lines.push('  created: ' + nm);
    if (Array.isArray(info.added_geometry) && info.added_geometry.length)
        lines.push('  added_geometry: ' + JSON.stringify(info.added_geometry));
    if (Array.isArray(info.added_constraints) && info.added_constraints.length)
        lines.push('  added_constraints: ' + JSON.stringify(info.added_constraints));
    if (info.deleted_constraint !== undefined)
        lines.push('  deleted_constraint: #' + String(info.deleted_constraint));
    return lines.join(NL);
}

// ── v0.15.0：fc_spreadsheet 回执折算 ───────────────────────────────────────
function fmtSheetCell(c) {
    const cc = asRecord(c);
    const cell = String(cc.cell ?? '?');
    const contents = cc.contents === undefined ? '' : String(cc.contents);
    const v = cc.value;
    const vs = v === undefined ? '?' : (typeof v === 'string' ? v : JSON.stringify(v));
    const isErr = typeof v === 'string' && v.startsWith('ERR:');
    let s = (isErr ? '⚠ ' : '') + cell + '  ' + contents;
    if (isErr || contents !== vs)
        s += '  → ' + vs;
    if (cc.alias)
        s += '  [alias ' + String(cc.alias) + ']';
    return s;
}
function formatSpreadsheetStatus(info) {
    const cells = Array.isArray(info.cells) ? info.cells : [];
    const errs = Array.isArray(info.errors) ? info.errors : [];
    const state = Array.isArray(info.state) ? info.state.join(',') : String(info.state ?? '?');
    const range = Array.isArray(info.used_range)
        ? String(info.used_range[0]) + '..' + String(info.used_range[1]) : '-';
    const lines = [
        (errs.length ? '⚠ ' : '✓ ') + 'fc_spreadsheet ' + String(info.sheet ?? '?') +
        ' · cells ' + String(info.cell_count ?? cells.length) + ' · range ' + range + ' · state ' + state +
        (info.created ? ' · created' : ''),
    ];
    for (const c of cells)
        lines.push('  ' + fmtSheetCell(c));
    if (errs.length)
        lines.push('  ⚠ 错误单元格: ' + errs.join(', ') + ' —— 看 → 后的 ERR: 文案（公式引用的 alias 是否存在？）。');
    if (Array.isArray(info.expressions) && info.expressions.length) {
        lines.push('  expressions:');
        for (const e of info.expressions)
            lines.push('    ' + String(e.object) + '.' + String(e.property) + ' = ' + String(e.expression));
    }
    if (Array.isArray(info.set_cells) && info.set_cells.length)
        lines.push('  set_cells: ' + JSON.stringify(info.set_cells));
    if (info.created)
        lines.push('  → 用 fc_spreadsheet action=set cells=[...] 填值/alias；bind 把对象属性绑到 alias。');
    return lines.join(NL);
}
function formatSpreadsheetBind(info) {
    if (info.unbound)
        return '✓ fc_spreadsheet unbind ' + String(info.object) + '.' + String(info.property) +
            (info.value !== undefined ? ' · value ' + String(info.value) : '');
    return '✓ fc_spreadsheet bind ' + String(info.object) + '.' + String(info.property) + ' ← ' + String(info.expression) +
        ' = ' + String(info.value ?? '?') + ' · state ' + (Array.isArray(info.state) ? info.state.join(',') : '?') + NL +
        '  expressions: ' + JSON.stringify(info.expressions ?? []);
}

// ── v0.16.0：fc_partdesign 回执折算 ────────────────────────────────────────
function formatPartDesignStatus(info) {
    const lines = [];
    const valid = info.valid === true;
    const vol = info.volume === null || info.volume === undefined ? '-' : String(info.volume) + ' mm³';
    lines.push(
        (valid ? '✓ ' : '✗ ') + 'fc_partdesign ' + String(info.body ?? '?') +
        ' · valid ' + String(valid) + ' · solids ' + String(info.solids ?? '?') + ' · volume ' + vol +
        (info.feature ? ' · feature ' + String(info.feature) + ' (' + String(info.feature_type ?? '?') + ')' : '') +
        (info.created ? ' · created' : ''),
    );
    lines.push('  faces ' + String(info.faces ?? '?') + ' · area ' + String(info.area ?? '?') + ' mm² · bbox ' +
        (Array.isArray(info.bbox) ? info.bbox.map((v) => String(v)).join(' × ') + ' mm' : '-'));
    lines.push('  tip ' + String(info.tip ?? '?') + ' · group ' + JSON.stringify(info.group ?? []));
    if (info.error)
        lines.push('  ⚠ ' + String(info.error));
    if (info.empty)
        lines.push('  → 空 Body（正常）：add_feature feature=pad profile=<草图> length=<mm> 加第一个特征。');
    else if (valid && info.solids > 0)
        lines.push('  → solid-ok。下一步：add_feature（pocket / fillet / chamfer / pattern）或 fc_audit 体检。');
    else if (!valid)
        lines.push('  → Shape 无效：看 group / tip 找失败特征；fc_partdesign 失败已自动回滚（无残留）。');
    return lines.join(NL);
}

export function apply(ctx, config) {
    // 随包 skill 自动注册（可选能力；失败不影响工具面）。
    registerBundledSkill(ctx);

    const cfg = config && typeof config === 'object' ? config : {};
    const host = String(cfg.rpcHost || '127.0.0.1');
    const port = Number(cfg.rpcPort) > 0 ? Number(cfg.rpcPort) : 9875;
    const pythonCfg = String(cfg.python || '');
    const exportsDirCfg = String(cfg.exportsDir || '');
    const rpc = (method, args, timeoutMs) =>
        rpcCall(method, args, { host, port, python: pythonCfg || undefined, timeoutMs });
    const downHint =
        '确认 FreeCAD 正在运行、且 FreeCADMCP addon 的 RPC 在 ' + host + ':' + String(port) +
        ' 监听。没运行就启动 FreeCAD（addon 已配置 auto_start_rpc 会自动起服务）；' +
        '先用 fc_health 看具体诊断。';

    // fc_rt_see 帧去重：上一次截图的 hash（同画面不重复附附件；force=true 强制）
    let lastSeeHash = null;
    // v0.10.0：统一注册助手——一处做三件事，33 个工具全受益：
    //   ① 出口门：execute 返回体一律过 losslessSanitize（宿主门拒收 undefined/NaN/Infinity/-0），
    //      消毒了就附注 + warn——"一个字段写错"不该让整条回执通道不可用；
    //   ② 兜底：execute 抛异常被接住、折成可读回执（指引先 fc_health），不上抛打断通道；
    //   ③ 隔离：单个工具 defineTool/register 失败只记日志，不连累其余工具（降级而非消失）。
    const reg = (key, spec) => {
        const wrapped = { ...spec, execute: guardToolExecute(key, spec.execute) };
        try {
            ctx.effect(() => ctx.tools.register(defineTool(wrapped)), 'dsh-freecad-plugin: ' + key);
        }
        catch (e) {
            console.error('[dsh-freecad] tool registration failed (' + key + '): ' +
                (e instanceof Error ? e.message : String(e)));
        }
    };

    // v0.10.0：主动看护——每 30s 探活已存在的 daemon，挂起的退役（下次调用自动重建）。
    // 只探 map 里已有的（懒重建语义不变）；addon 不可达但 daemon 活着不算挂起（pingDaemons 会区分）。
    ctx.effect(() => {
        const wd = setInterval(() => {
            pingDaemons().catch(() => {
                /* 看护失败静默，下一轮再试 */
            });
        }, 30000);
        return () => clearInterval(wd);
    }, 'dsh-freecad-plugin: daemon-watchdog');

    // ─────────────────────────── 1) fc_health ───────────────────────────
    reg('fc-health', {
        name: 'fc_health',
        description:
            '【FreeCAD 健康检查】一次调用回答：RPC 通不通（127.0.0.1:9875）、addon/协议版本、' +
            'GUI dispatch 状态、持久 daemon 状态、FEM 工具链（ccx/gmsh）、零件库、execute_code 超时上限、本机 Python 路径。' +
            '所有 fc_* 工具报错时先跑它定位是哪一层断了（FreeCAD 没开 / addon 没起 / Python 找不到）。',
        parameters: {},
        output: { schema: ANY_SCHEMA, render: renderOne },
        isConcurrencySafe: () => true,
        timeoutMs: T.health,
        async execute() {
            const py = pythonCfg || findPython();
            const ping = await rpc('ping', [], 8000);
            if (!ping.ok) {
                return {
                    text:
                        '✗ FreeCAD RPC 不可达（' + host + ':' + String(port) + '）— ' + String(ping.error) + NL +
                        'Python: ' + py + NL +
                        '修法: ' + downHint,
                };
            }
            const st = await rpc('get_rpc_status', [], 12000);
            const s = st.ok ? asRecord(st.result) : {};
            const gd = asRecord(s.gui_dispatch);
            const ap = asRecord(s.access_policy);
            const cfgS = asRecord(s.configuration);
            const asyncJobs = Array.isArray(s.async_jobs_running) ? s.async_jobs_running : [];
            const cfgLine = cfgS.restart_required === true
                ? '⚠ 设置已变更，需重启 addon 才生效（' +
                  (Array.isArray(cfgS.changed_fields) ? cfgS.changed_fields.join(', ') : '?') + '）'
                : '已同步';

            // 通道状态：持久 daemon vs 一次性回退
            const chans = channelStatus();
            const aliveChans = chans.filter((c) => c.alive);
            const daemonLine = aliveChans.length > 0
                ? '持久 daemon: ' + String(aliveChans.length) + ' 个活跃（' + aliveChans.map((c) => c.key).join(', ') + '）'
                : '持久 daemon: 未起（当前为一次性模式）';

            // 零件库（非 GUI，best-effort）
            let partsLine = '零件库: 探测失败';
            const pl = await rpc('get_parts_list', [], 8000);
            if (pl.ok && Array.isArray(pl.result))
                partsLine = pl.result.length > 0
                    ? '零件库: ' + String(pl.result.length) + ' 个零件'
                    : '零件库: 已装但空（无 .FCStd）';
            else
                partsLine = '零件库: 未安装或不可用';

            // FEM 工具链（GUI 探测，best-effort，5s 超时——不拖垮主通道诊断）
            let femLine = 'FEM 工具链: 探测跳过';
            const probe = await rpc('execute_code', [femProbeScript(), null, false], 5000);
            if (probe.ok) {
                const pRes = asRecord(probe.result);
                const pTxt = String(pRes.message ?? '') + NL + String(pRes.output ?? '');
                const m = pTxt.match(/FC_FEM_PROBE(\{.*\})/);
                if (m) {
                    try {
                        const info = asRecord(JSON.parse(m[1]));
                        femLine = 'FEM 工具链: ccx=' + String(info.ccx ?? '未找到') +
                            ' · gmsh=' + String(info.gmsh ?? '未找到');
                    }
                    catch {
                        femLine = 'FEM 工具链: 探测输出解析失败';
                    }
                }
                else {
                    femLine = 'FEM 工具链: 无探测输出';
                }
            }
            else {
                femLine = 'FEM 工具链: 探测失败（' + String(probe.error).slice(0, 60) + '，GUI 忙？）';
            }

            return {
                text:
                    '✓ FreeCAD RPC 可达（' + host + ':' + String(port) + '）' + NL +
                    'addon: ' + String(s.addon_version ?? '?') + ' · protocol: ' + String(s.protocol_version ?? '?') + NL +
                    daemonLine + NL +
                    'GUI dispatch: ' + String(gd.state ?? '?') + '（队列 ' + String(gd.queued_tasks ?? '?') + '）· 异步任务运行中: ' + String(asyncJobs.length) + NL +
                    '空闲（quiescent）: ' + String(s.quiescent ?? '?') + NL +
                    '访问策略: ' + String(ap.mode ?? '?') +
                    (ap.mode === 'restricted' ? '（受限模式：写操作可能被拒绝）' : '') + NL +
                    'addon 配置: ' + cfgLine + NL +
                    femLine + NL +
                    partsLine + NL +
                    'execute_code 默认超时: ' + String(s.execute_code_timeout ?? '?') + 's（上限 ' + String(s.max_execute_code_timeout ?? '?') + 's）' + NL +
                    'Python: ' + py,
            };
        },
    });

    // ─────────────────────────── 2) fc_scene_info ───────────────────────────
    reg('fc-scene-info', {
        name: 'fc_scene_info',
        description:
            '【FreeCAD 场景信息】列出所有打开的文档；每个文档给出对象数量、按类型分布与前 15 个对象名。' +
            '建模前先跑它确认工作文档与已有对象，避免重名/重复建模。只读。',
        parameters: {},
        output: { schema: ANY_SCHEMA, render: renderOne },
        isConcurrencySafe: () => true,
        timeoutMs: T.scene,
        async execute() {
            const docs = await rpc('list_documents', [], 10000);
            if (!docs.ok)
                return { text: '✗ list_documents 失败：' + String(docs.error) + NL + '修法: ' + downHint };
            const names = Array.isArray(docs.result) ? docs.result : [];
            if (names.length === 0)
                return { text: '没有打开的 FreeCAD 文档。先 fc_rt_do 跑 FreeCAD.newDocument("名字")，或告诉我文档名我来建。' };
            const lines = ['打开文档 ' + names.length + ' 个: ' + names.join(', ')];
            for (const docName of names.slice(0, 5)) {
                const objs = await rpc('get_objects', [String(docName)], 15000);
                if (!objs.ok) {
                    lines.push('· ' + String(docName) + ': 对象清单获取失败 — ' + String(objs.error));
                    continue;
                }
                const list = Array.isArray(objs.result) ? objs.result : [];
                const byType = {};
                for (const o of list) {
                    const t = String(pick(asRecord(o), 'Type', 'type', 'TypeId') ?? '?');
                    byType[t] = (byType[t] ?? 0) + 1;
                }
                const shown = list.slice(0, 15)
                    .map((o) => String(pick(asRecord(o), 'Name', 'name') ?? '?'))
                    .join(', ');
                const typeLine = Object.entries(byType)
                    .map(([k, v]) => k.replace('Part::', '').replace('PartDesign::', 'PD:') + '×' + String(v))
                    .join(' ');
                lines.push(
                    '· ' + String(docName) + ': ' + String(list.length) + ' 个对象 [' + typeLine + ']' +
                    (list.length > 15 ? '（前 15: ' + shown + ' …）' : list.length ? '（' + shown + '）' : ''),
                );
            }
            if (names.length > 5)
                lines.push('…还有 ' + String(names.length - 5) + ' 个文档未展开');
            return { text: lines.join(NL) };
        },
    });

    // ─────────────────────────── 3) fc_rt_do ───────────────────────────
    reg('fc-rt-do', {
        name: 'fc_rt_do',
        description:
            '【FreeCAD 执行 Python】在 FreeCAD **GUI 线程**执行 Python 代码并等待结果（文档操作 addObject/recompute/save 安全有序）。' +
            '代码里 print() 的内容会随回执返回。可用命名空间含 FreeCAD / FreeCADGui / Part / Draft 等已导入模块。' +
            '注意：GUI 线程执行会短暂卡住 FreeCAD 界面，重活（大布尔运算/大 STEP 导出）要么拆小、要么显式给 timeout。' +
            'rollback=true 把脚本包进一个事务，失败时尝试恢复（拓扑级改动恢复不了，慎用）。' +
            '这是写操作：改场景前想留后路，先 fc_rt_see 截图存证。',
        parameters: {
            code: { type: 'string', description: '要执行的 Python 代码（多行可以；print 输出会回传）' },
            timeout: { type: 'number', description: '本次调用的 GUI 线程超时（秒），覆盖 addon 默认值；不传用默认' },
            rollback: { type: 'boolean', description: 'true = 包进事务、失败尝试回滚（默认 false）' },
        },
        output: { schema: ANY_SCHEMA, render: renderOne },
        isConcurrencySafe: () => false,
        timeoutMs: T.do,
        async execute(args) {
            const code = String(args.code ?? '');
            if (!code.trim())
                return { text: 'code 为空，没执行任何东西。' };
            const timeoutArg =
                args.timeout === undefined || args.timeout === null ? null : Number(args.timeout);
            const rpcTimeoutMs =
                timeoutArg !== null && Number.isFinite(timeoutArg)
                    ? Math.min(600000, Math.max(10000, (timeoutArg + 15) * 1000))
                    : T.do;
            const r = await rpc('execute_code', [code, timeoutArg, args.rollback === true], rpcTimeoutMs);
            if (!r.ok)
                return { text: '✗ execute_code 调用失败：' + String(r.error) + NL + '修法: ' + downHint };
            const text = formatExecResult(r);
            return { text: text ?? '✗ 回执格式异常: ' + JSON.stringify(r.result).slice(0, 500) };
        },
    });

    // ─────────────────────────── 4) fc_rt_see ───────────────────────────
    reg('fc-rt-see', {
        name: 'fc_rt_see',
        description:
            '【看视口】截取 FreeCAD 当前显示视图并作为图像附件回传：建模改一步看一眼就用它。' +
            'view_name 可选 Isometric / Front / Top / Bottom / Left / Right / Back / Dimetric / Trimetric（切视角再截）。' +
            'focus_object 给对象名则镜头对准它；doc_name 限定只截该文档（文档不是活动文档时返回空）。' +
            '需要 FreeCAD 有可见的 3D 视口；纯后台无显示时会失败。只读。' +
            '帧去重：画面与上次完全相同时默认不重复附附件（省 token），force=true 可强制重发。',
        parameters: {
            view_name: { type: 'string', description: '标准视角名，默认 Isometric' },
            width: { type: 'integer', description: '截图宽（像素），默认跟随视口' },
            height: { type: 'integer', description: '截图高（像素），默认跟随视口' },
            focus_object: { type: 'string', description: '对焦的对象名（可选）' },
            doc_name: { type: 'string', description: '限定文档名（可选；非活动文档时返回空）' },
            force: { type: 'boolean', description: 'true = 画面与上次相同时也强制重新附附件（默认不重复附同画面）' },
        },
        output: { schema: ANY_SCHEMA, render: renderOne },
        isConcurrencySafe: () => true,
        timeoutMs: T.see,
        async execute(args, exec) {
            void exec;
            const view = String(args.view_name || 'Isometric');
            const w = args.width === undefined || args.width === null ? null : Math.max(120, Math.min(2048, Number(args.width)));
            const h = args.height === undefined || args.height === null ? null : Math.max(120, Math.min(2048, Number(args.height)));
            const focus = args.focus_object ? String(args.focus_object) : null;
            const doc = args.doc_name ? String(args.doc_name) : null;
            const r = await rpc('get_active_screenshot', [view, w, h, focus, doc], T.see);
            if (!r.ok)
                return { text: '✗ 截图失败：' + String(r.error) + NL + '修法: 确认 FreeCAD 有可见 3D 视口；' + downHint };
            let b64 = r.result;
            let restored = false;
            if (typeof b64 !== 'string' || !b64) {
                // v0.10.1：空回执最常见的原因不是"没文档"，而是活动子窗口不是 3D 视图——
                // TechDraw 图纸页（TechDrawGui::MDIViewPage）或 Start 页没有 saveImage，
                // addon 的 get_displayed_3d_view() 返回 None。先自动切回 3D 视图再重试一次。
                const heal = await rpc('execute_code', [activate3DViewScript(), null, false], 20000);
                if (heal.ok) {
                    const r2 = await rpc('get_active_screenshot', [view, w, h, focus, doc], T.see);
                    if (r2.ok && typeof r2.result === 'string' && r2.result) {
                        b64 = r2.result;
                        restored = true;
                    }
                }
            }
            if (typeof b64 !== 'string' || !b64)
                return {
                    text:
                        'RPC 返回空：当前没有可截图的 3D 视图（已尝试自动切回 3D 视图，仍未取到图）。常见原因：' + NL +
                        '  · 活动子窗口不是 3D 视图——TechDraw 图纸页 / Start 页 / 表格页。修法：fc_rt_do 里执行 ' +
                        'FreeCADGui.activateView("Gui::View3DInventor", False)；' + NL +
                        '  · 没有打开的文档 → fc_scene_info 看文档；' + NL +
                        '  · 传了 doc_name 但该文档不是当前活动文档（addon 只在活动文档上截图）→ 去掉 doc_name 再试，' +
                        '或 fc_rt_do 里 FreeCAD.setActiveDocument("文档名")。' + NL +
                        '先 fc_scene_info / fc_rt_do 确认文档状态。',
                };
            let data;
            try {
                data = Buffer.from(b64, 'base64');
            }
            catch {
                return { text: '✗ base64 解码失败' };
            }
            const base =
                '视口截图: view=' + view +
                (w !== null && h !== null ? ' ' + String(w) + '×' + String(h) : '') +
                (focus ? ' focus=' + focus : '') +
                (doc ? ' doc=' + doc : '') +
                ' · ' + String(data.length) + ' bytes' +
                (restored ? ' · 活动视图已自动切回 3D' : '');
            // 帧去重：画面与上次相同就不重复附附件（省视觉 token）；force=true 强制
            const hash = createHash('sha256').update(data).digest('hex');
            const force = args.force === true;
            const unchanged = !force && lastSeeHash !== null && lastSeeHash === hash;
            lastSeeHash = hash;
            if (unchanged)
                return { text: base + ' · 画面与上次完全相同（未重复附图；force=true 可强制）' };
            const att = await toAttachment(ctx, data, 'fc-see-' + String(Date.now()) + '.png');
            if (att.ref)
                return { text: base, image: att.ref };
            return { text: base + NL + '⚠ 图片未回传：' + String(att.why ?? '未知原因') };
        },
    });

    // ─────────────────────────── 5) fc_audit ───────────────────────────
    reg('fc-audit', {
        name: 'fc_audit',
        description:
            '【几何体检】遍历所有打开文档里带 Shape 的对象，报告：isValid / 实体数 / 体积 mm³ / 面积 mm² / 包围盒 / 面数，' +
            '并给三态 verdict（solid-ok / shell·surface / invalid·error）与总体结论（PASS / WARN / FAIL）。' +
            '导出前必跑：实体体积为 0 或 isValid=false 的模型导出去就是废件。只读。',
        parameters: {},
        output: { schema: ANY_SCHEMA, render: renderOne },
        isConcurrencySafe: () => true,
        timeoutMs: T.audit,
        async execute() {
            const r = await rpc('execute_code', [auditScript(), null, false], T.audit);
            if (!r.ok)
                return { text: '✗ audit 调用失败：' + String(r.error) + NL + '修法: ' + downHint };
            const res = asRecord(r.result);
            const fullText = String(res.message ?? '') + NL + String(res.output ?? '') + NL + String(res.error ?? '');
            const marker = 'FC_AUDIT_JSON';
            const i = fullText.indexOf(marker);
            if (i < 0) {
                return {
                    text: '✗ audit 脚本没有产出结果（exec 可能报错）：' +
                        String(res.error ?? fullText).slice(0, 600),
                };
            }
            let rows;
            try {
                rows = JSON.parse(fullText.slice(i + marker.length).split(NL)[0]);
            }
            catch (e) {
                return { text: '✗ audit 结果解析失败：' + (e instanceof Error ? e.message : String(e)) };
            }
            if (!Array.isArray(rows) || rows.length === 0)
                return { text: '没有带 Shape 的对象可体检（文档是空的？）。' };
            const lines = [];
            let fail = 0;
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
                    fail += 1;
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
            const overall = fail > 0 ? 'FAIL（' + String(fail) + ' 个对象无效）'
                : warnCount > 0 ? 'WARN（' + String(warnCount) + ' 个非实体对象）'
                    : 'PASS（全部为有效实体）';
            return { text: lines.join(NL) + NL + '总体: ' + overall };
        },
    });

    // ─────────────────────────── 6) fc_export ───────────────────────────
    reg('fc-export', {
        name: 'fc_export',
        description:
            '【导出交付】把文档（或指定对象）导出为 glb / step / stl / 3mf，回执含绝对路径 + bytes + md5。' +
            'step 走 Part.export（工程交付/CAM），glb 走 ImportGui.export（渲染/网页），stl 走网格化导出（3D 打印，linear/angular_deflection 控精度），3mf 走 Mesh.export（现代打印格式）。' +
            'objects 不传 = 导出文档里全部带 Shape 的对象。path 不传 = 落到默认导出目录（config.exportsDir 或 文档/freecad-exports）。' +
            '大装配导出慢：显式给 timeout。导出前建议先 fc_audit。',
        parameters: {
            format: { type: 'string', description: 'glb | step | stl | 3mf（默认 glb）' },
            doc_name: { type: 'string', description: '文档名（默认活动文档）' },
            objects: { type: 'string', description: '逗号分隔的对象名（默认全部带 Shape 的对象）' },
            path: { type: 'string', description: '输出文件绝对路径（默认自动命名）' },
            timeout: { type: 'number', description: 'GUI 线程超时（秒），大装配建议 120–300' },
            linear_deflection: { type: 'number', description: 'STL 网格线性偏差（mm），越小越细，默认 0.1；仅影响 stl' },
            angular_deflection: { type: 'number', description: 'STL 网格角度偏差（弧度），越小越细，默认 0.5；仅影响 stl' },
        },
        output: { schema: ANY_SCHEMA, render: renderOne },
        isConcurrencySafe: () => false,
        timeoutMs: T.export,
        async execute(args) {
            const fmtRaw = String(args.format ?? 'glb').toLowerCase();
            if (!['glb', 'step', 'stl', '3mf'].includes(fmtRaw))
                return { text: '✗ format 只支持 glb / step / stl / 3mf（收到 ' + fmtRaw + '）' };
            // path 后缀一致性：format=step 却给 .glb 会把 STEP 内容写进 .glb 且不报错——提前拦下。
            const wantExts = fmtRaw === 'step' ? ['.step', '.stp'] : ['.' + fmtRaw];
            if (args.path) {
                const low = String(args.path).toLowerCase();
                if (!wantExts.some((e) => low.endsWith(e)))
                    return {
                        text: '✗ path 后缀与 format=' + fmtRaw + ' 不一致: ' + String(args.path) + NL +
                            '应使用 ' + wantExts.join(' 或 ') + ' 后缀（或不传 path，让它自动命名）。',
                    };
            }
            const docName = args.doc_name ? String(args.doc_name) : null;
            const objNames = args.objects
                ? String(args.objects).split(',').map((s) => s.trim()).filter(Boolean)
                : [];
            const outPath = args.path ? String(args.path) : null;
            const timeoutArg =
                args.timeout === undefined || args.timeout === null ? null : Number(args.timeout);
            const rpcTimeoutMs =
                timeoutArg !== null && Number.isFinite(timeoutArg)
                    ? Math.min(600000, Math.max(20000, (timeoutArg + 15) * 1000))
                    : T.export;
            const py = exportScript({
                fmt: fmtRaw,
                docName,
                objNames,
                outPath,
                baseDir: exportsDirCfg || '',
                linearDeflection: args.linear_deflection,
                angularDeflection: args.angular_deflection,
            });
            const r = await rpc('execute_code', [py, timeoutArg, false], rpcTimeoutMs);
            if (!r.ok)
                return { text: '✗ export 调用失败：' + String(r.error) + NL + '修法: ' + downHint };
            const res = asRecord(r.result);
            const fullText = String(res.message ?? '') + NL + String(res.output ?? '') + NL + String(res.error ?? '');
            const jIdx = fullText.indexOf('FC_EXPORT_JSON');
            const eIdx = fullText.indexOf('FC_EXPORT_ERR');
            if (jIdx >= 0) {
                let info;
                try {
                    info = asRecord(JSON.parse(fullText.slice(jIdx + 'FC_EXPORT_JSON'.length).split(NL)[0]));
                }
                catch (e) {
                    return { text: '✗ export 回执解析失败：' + (e instanceof Error ? e.message : String(e)) };
                }
                return {
                    text:
                        '✓ 导出完成 [' + String(info.format) + ']' + NL +
                        'path: ' + String(info.path) + NL +
                        'bytes: ' + String(info.bytes) + ' · md5: ' + String(info.md5) + NL +
                        'doc: ' + String(info.doc) + ' · objects: ' + JSON.stringify(info.objects ?? []),
                };
            }
            if (eIdx >= 0)
                return { text: '✗ ' + fullText.slice(eIdx + 'FC_EXPORT_ERR'.length).split(NL)[0] };
            return {
                text: '✗ export 没有产出回执（exec 可能报错）：' + String(res.error ?? fullText).slice(0, 600),
            };
        },
    });

    // ─────────────────────────── 7) fc_rt_do_async ───────────────────────────
    reg('fc-rt-do-async', {
        name: 'fc_rt_do_async',
        description:
            '【FreeCAD 后台执行】把重 OCCT 几何活（布尔 fuse/cut、放样、大装配）放进后台线程，立即返回 job_id、不占 GUI 线程。' +
            '线程安全契约（违反会卡死 FreeCAD）：后台线程不得直接碰文档/视图——赋 obj.Shape、doc.recompute()、addObject、save、ViewObject' +
            '都必须走注入的 commit(fn)：后台算 shape，commit(apply) 写回 GUI 线程。' +
            'print() 不会回传（留在 FreeCAD 控制台）；结果用 commit 写入，或后续 fc_rt_do 从持久命名空间取。' +
            '启动后用 fc_rt_job 轮询。轻活仍用 fc_rt_do。',
        parameters: {
            code: { type: 'string', description: '要在后台线程执行的 Python 代码（写文档必须走 commit(fn)）' },
        },
        output: { schema: ANY_SCHEMA, render: renderOne },
        isConcurrencySafe: () => false,
        timeoutMs: T.launch,
        async execute(args) {
            const code = String(args.code ?? '');
            if (!code.trim())
                return { text: 'code 为空，没启动任何东西。' };
            const r = await rpc('execute_code_async', [code], T.launch);
            if (!r.ok)
                return { text: '✗ execute_code_async 调用失败：' + String(r.error) + NL + '修法: ' + downHint };
            const res = asRecord(r.result);
            if (res.success !== true)
                return { text: '✗ 启动失败: ' + String(res.error ?? '?') + NL + 'job_id: ' + String(res.job_id ?? '?') };
            const jobId = String(res.job_id);
            return {
                text:
                    '⏳ 后台任务已启动 · job_id: ' + jobId + NL +
                    '用 fc_rt_job(job_id="' + jobId + '") 轮询状态。' + NL +
                    '提醒：后台线程里写文档必须走 commit(fn)；print() 不回传。',
            };
        },
    });

    // ─────────────────────────── 8) fc_rt_job ───────────────────────────
    reg('fc-rt-job', {
        name: 'fc_rt_job',
        description:
            '【FreeCAD 任务状态】轮询 fc_rt_do_async 启动的异步任务。给 job_id 返回该任务状态' +
            '（running / done / failed + error/traceback）；不给则列出全部运行中任务与最近 20 个已结束任务。' +
            '只读，不占 GUI 线程。',
        parameters: {
            job_id: { type: 'string', description: 'fc_rt_do_async 返回的任务 ID（可选；不传 = 列出全部任务）' },
        },
        output: { schema: ANY_SCHEMA, render: renderOne },
        isConcurrencySafe: () => true,
        timeoutMs: T.job,
        async execute(args) {
            const jobId = args.job_id ? String(args.job_id) : '';
            const r = await rpc('get_async_status', [jobId], 15000);
            if (!r.ok)
                return { text: '✗ get_async_status 调用失败：' + String(r.error) + NL + '修法: ' + downHint };
            const res = asRecord(r.result);
            if (res.success !== true)
                return { text: '✗ ' + String(res.error ?? '?') };
            if (jobId)
                return { text: formatJob(asRecord(res.job)) };
            const jobs = Array.isArray(res.jobs) ? res.jobs : [];
            if (jobs.length === 0)
                return { text: '没有异步任务（无运行中，也无最近历史）。' };
            const lines = ['异步任务 ' + String(jobs.length) + ' 个:'];
            for (const j0 of jobs.slice(0, 20))
                lines.push('· ' + formatJob(asRecord(j0)));
            return { text: lines.join(NL) };
        },
    });

    // ─────────────────────────── 9) fc_obj_create ───────────────────────────
    reg('fc-obj-create', {
        name: 'fc_obj_create',
        description:
            '【FreeCAD 结构化建对象】用 TypeId + 属性字典建文档对象（相当于 doc.addObject + 属性赋值，但带事务回滚、建后有效性校验、受限模式策略校验）。' +
            '成功回执带 object_name——FreeCAD 会净化/去重名字（Box 可能变 Box001），后续 fc_obj_edit / fc_obj_get / fc_rt_do 都用回执里的实际名。' +
            'properties 支持：尺寸（Part::Box 的 Length/Width/Height 等）、Placement（{"Base":{"x","y","z"},"Rotation":{"Axis":{...},"Angle":..}}）、' +
            'Vector（{"x","y","z"}）、对象引用（字符串对象名，如布尔的 Base/Tool）、References（圆角/倒角拓扑引用 [{"object_name":"Box","face":"Face1"}]）、ShapeColor（RGB/RGBA 数组）。' +
            'FEM 类型（Fem::*）另传 analysis（Fem::AnalysisPython 容器对象名）。' +
            '失败自动回滚（mutation=rolled_back）；建出的对象无效则保留待检（retained_invalid）。',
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
                return { text: '✗ doc_name / name / type 都必填。' };
            const props = parseProps(args.properties);
            if (props.err)
                return { text: props.err };
            const objData = { Name: name, Type: type, Properties: props.value };
            if (args.analysis)
                objData.Analysis = String(args.analysis);
            const r = await rpc('create_object', [docName, objData], T.obj);
            if (!r.ok)
                return { text: '✗ create_object 调用失败：' + String(r.error) + NL + '修法: ' + downHint };
            const res = asRecord(r.result);
            if (res.success === true) {
                const actual = String(res.object_name ?? name);
                return {
                    text:
                        '✓ 已创建 ' + type + ' · object_name: ' + actual +
                        (actual !== name ? '（请求名 "' + name + '" 被净化/去重）' : '') + NL +
                        '后续 fc_obj_edit / fc_obj_get / fc_rt_do 都用 ' + actual + '。',
                };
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
            return { text: capText(parts.join(NL)) };
        },
    });

    // ─────────────────────────── 10) fc_obj_edit ───────────────────────────
    reg('fc-obj-edit', {
        name: 'fc_obj_edit',
        description:
            '【FreeCAD 结构化改对象】修改已有对象的属性（单事务：失败或结果无效整体回滚，mutation=rolled_back）。' +
            'properties 属性名 → 值，支持同 fc_obj_create（尺寸 / Placement / Vector / 对象引用 / References / ShapeColor）。' +
            'obj_name 用实际名（建对象回执的 object_name）。改前先用 fc_obj_get 读当前值。',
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
                return { text: '✗ doc_name / obj_name 必填。' };
            const props = parseProps(args.properties);
            if (props.err)
                return { text: props.err };
            const r = await rpc('edit_object', [docName, objName, { Properties: props.value }], T.obj);
            if (!r.ok)
                return { text: '✗ edit_object 调用失败：' + String(r.error) + NL + '修法: ' + downHint };
            const res = asRecord(r.result);
            if (res.success === true)
                return { text: '✓ 已编辑 ' + objName + ' · mutation: ' + String(res.mutation_outcome ?? 'completed') };
            return { text: capText('✗ 编辑失败: ' + String(res.error ?? '?') + NL + 'mutation: ' + String(res.mutation_outcome ?? '?')) };
        },
    });

    // ─────────────────────────── 11) fc_obj_delete ───────────────────────────
    reg('fc-obj-delete', {
        name: 'fc_obj_delete',
        description:
            '【FreeCAD 删对象】删除文档里的对象。被其他对象引用的（布尔的 Base/Tool、组成员等）删不掉——回执会报错，先解除引用。' +
            '删除无法经插件撤销，risky 操作前先 fc_rt_see 截图存证。',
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
                return { text: '✗ doc_name / obj_name 必填。' };
            const r = await rpc('delete_object', [docName, objName], T.obj);
            if (!r.ok)
                return { text: '✗ delete_object 调用失败：' + String(r.error) + NL + '修法: ' + downHint };
            const res = asRecord(r.result);
            if (res.success === true)
                return { text: '✓ 已删除 ' + objName };
            return { text: '✗ 删除失败: ' + String(res.error ?? '?') + NL + 'mutation: ' + String(res.mutation_outcome ?? '?') };
        },
    });

    // ─────────────────────────── 12) fc_obj_get ───────────────────────────
    reg('fc-obj-get', {
        name: 'fc_obj_get',
        description:
            '【FreeCAD 对象详情】返回对象完整序列化：Name / Label / TypeId / Properties（全部属性及当前值）/ Placement / Shape（体积、面积、包围盒等）/ ViewObject。' +
            '编辑前读当前值、建模后核对尺寸都用它。只读。',
        parameters: {
            doc_name: { type: 'string', description: '文档名' },
            obj_name: { type: 'string', description: '对象实际名' },
        },
        output: { schema: ANY_SCHEMA, render: renderOne },
        isConcurrencySafe: () => true,
        timeoutMs: T.obj,
        async execute(args) {
            const docName = String(args.doc_name ?? '');
            const objName = String(args.obj_name ?? '');
            if (!docName || !objName)
                return { text: '✗ doc_name / obj_name 必填。' };
            const r = await rpc('get_object', [docName, objName], T.obj);
            if (!r.ok)
                return { text: '✗ get_object 失败：' + String(r.error) + NL +
                    '修法: 确认 doc_name / obj_name 存在（fc_scene_info 列对象）；' + downHint };
            let text;
            try {
                text = JSON.stringify(r.result, null, 1);
            }
            catch {
                text = String(r.result);
            }
            return { text: capText(text) };
        },
    });

    // ─────────────────────────── 13) fc_selection ───────────────────────────
    reg('fc-selection', {
        name: 'fc_selection',
        description:
            '【FreeCAD 选择读取】返回用户在 FreeCAD GUI 里的当前选择：对象名、子元素（Face1/Edge2/Vertex1，或 null）、拾取点位置、几何签名。' +
            '要对"用户选中的那个东西"操作（如"把这个边倒角"）时先调它拿目标。没选择时回执会提示用户先在 FreeCAD 窗口里选。只读。',
        parameters: {
            doc_name: { type: 'string', description: '文档名（选择按文档读取）' },
        },
        output: { schema: ANY_SCHEMA, render: renderOne },
        isConcurrencySafe: () => true,
        timeoutMs: T.sel,
        async execute(args) {
            const docName = String(args.doc_name ?? '');
            if (!docName)
                return { text: '✗ doc_name 必填（选择按文档读取；fc_scene_info 列文档）。' };
            const r = await rpc('get_current_selection_anchor', [docName], T.sel);
            if (!r.ok)
                return { text: '✗ 选择读取失败：' + String(r.error) + NL + '修法: ' + downHint };
            const res = asRecord(r.result);
            if (res.success !== true)
                return { text: '✗ ' + String(res.error ?? '?') + NL +
                    '提示：让用户在 FreeCAD 窗口里选中对象/面/边/点后重试。' };
            const a = asRecord(res.anchor);
            const pos = Array.isArray(a.position) ? '(' + a.position.join(', ') + ')' : JSON.stringify(a.position ?? null);
            return {
                text:
                    '✓ 选择: type=' + String(a.type ?? '?') + ' · object=' + String(a.object_name ?? '?') +
                    ' · subelement=' + String(a.subelement ?? '无') + ' · position=' + pos + NL +
                    '详情（含 geometry_signature）: ' + capText(JSON.stringify(a)),
            };
        },
    });

    // ─────────────────────────── 14) fc_task_status ───────────────────────────
    reg('fc-task-status', {
        name: 'fc_task_status',
        description:
            '【FreeCAD 同步任务状态】轮询 GUI 线程任务（execute_code）的执行结果。' +
            'fc_rt_do 超时后回执带 task_id 且 mutation=still_running——任务其实还在跑/已跑完，用本工具带 task_id 读最终结果' +
            '（state=done 时 result 带完整 exec 回执，不必重跑）。不给 task_id 则列出最近全部任务。只读，不占 GUI 线程。',
        parameters: {
            task_id: { type: 'string', description: 'fc_rt_do 返回的 task_id（可选；不传 = 列出最近全部任务）' },
        },
        output: { schema: ANY_SCHEMA, render: renderOne },
        isConcurrencySafe: () => true,
        timeoutMs: T.task,
        async execute(args) {
            const taskId = args.task_id ? String(args.task_id) : null;
            const r = await rpc('get_task_status', [taskId], T.task);
            if (!r.ok)
                return { text: '✗ get_task_status 调用失败：' + String(r.error) + NL + '修法: ' + downHint };
            const res = asRecord(r.result);
            if (res.success !== true)
                return { text: '✗ ' + String(res.error ?? '?') };
            if (taskId !== null)
                return { text: capText(formatTaskRecord(asRecord(res.task))) };
            const tasks = Array.isArray(res.tasks) ? res.tasks : [];
            if (tasks.length === 0)
                return { text: '没有最近任务历史（FreeCAD 退出即清空）。' };
            const lines = ['最近任务 ' + String(tasks.length) + ' 个:'];
            for (const t0 of tasks.slice(-20))
                lines.push('· ' + formatTaskRecord(asRecord(t0)));
            return { text: lines.join(NL) };
        },
    });

    // ─────────────────────────── 15) fc_snapshot ───────────────────────────
    reg('fc-snapshot', {
        name: 'fc_snapshot',
        description:
            '【FreeCAD 快照】给文档做备份点：把当前状态保存到快照目录，回执含 path + bytes + md5。' +
            '已存盘文档用 saveCopy 保存当前内存状态（不改文档的文件关联）；未存盘文档会 saveAs 到快照路径（回执 note 说明）。' +
            'risky 修改前先打快照，回滚用 fc_restore。',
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
                return { text: '✗ snapshot 调用失败：' + String(r.error) + NL + '修法: ' + downHint };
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
                    return { text: '✗ snapshot 回执解析失败：' + (e instanceof Error ? e.message : String(e)) };
                }
                return {
                    text:
                        '✓ 快照完成 · doc: ' + String(info.doc) + NL +
                        'path: ' + String(info.path) + NL +
                        'bytes: ' + String(info.bytes) + ' · md5: ' + String(info.md5) +
                        (info.note ? NL + '⚠ ' + String(info.note) : '') + NL +
                        '回滚用 fc_restore(snapshot_path="' + String(info.path) + '")。',
                };
            }
            if (eIdx >= 0)
                return { text: '✗ ' + fullText.slice(eIdx + 'FC_SNAPSHOT_ERR'.length).split(NL)[0] };
            return {
                text: '✗ snapshot 没有产出回执（exec 可能报错）：' + String(res.error ?? fullText).slice(0, 600),
            };
        },
    });

    // ─────────────────────────── 16) fc_restore ───────────────────────────
    reg('fc-restore', {
        name: 'fc_restore',
        description:
            '【FreeCAD 回滚】从 fc_snapshot 的快照恢复文档：先自动给当前状态做安全快照（pre_restore，改动不会丢），' +
            '再关闭当前文档、重开快照文件。回执含重开后的文档名（快照文件名干，后续调用都用它）+ 安全快照路径。' +
            '注意：当前文档的未保存改动随关闭丢弃——安全快照已把它们存盘，需要时可再恢复。',
        parameters: {
            snapshot_path: { type: 'string', description: 'fc_snapshot 返回的快照路径' },
            doc_name: { type: 'string', description: '要关闭恢复的文档名（默认活动文档；不存在则直接打开快照）' },
        },
        output: { schema: ANY_SCHEMA, render: renderOne },
        isConcurrencySafe: () => false,
        timeoutMs: T.restore,
        async execute(args) {
            const snapPath = args.snapshot_path ? String(args.snapshot_path) : '';
            if (!snapPath)
                return { text: '✗ snapshot_path 必填（fc_snapshot 返回的 path）。' };
            const docName = args.doc_name ? String(args.doc_name) : null;
            const py = restoreScript({ snapPath, docName, baseDir: '' });
            const r = await rpc('execute_code', [py, null, false], T.restore);
            if (!r.ok)
                return { text: '✗ restore 调用失败：' + String(r.error) + NL + '修法: ' + downHint };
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
                    return { text: '✗ restore 回执解析失败：' + (e instanceof Error ? e.message : String(e)) };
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
                return { text: lines.join(NL) };
            }
            if (eIdx >= 0)
                return { text: '✗ ' + fullText.slice(eIdx + 'FC_RESTORE_ERR'.length).split(NL)[0] };
            return {
                text: '✗ restore 没有产出回执（exec 可能报错）：' + String(res.error ?? fullText).slice(0, 600),
            };
        },
    });

    // ─────────────────────────── 17) fc_fem_run ───────────────────────────
    reg('fc-fem-run', {
        name: 'fc_fem_run',
        description:
            '【FreeCAD FEM 求解】对已有 FEM 分析容器跑 CalculiX 求解，返回结果摘要' +
            '（vonMises 应力 max/min MPa、位移 max/min mm、节点数、结果对象名）。' +
            '前提：文档里已有完整 FEM 模型——Fem::AnalysisPython 容器 + 材料（Fem::MaterialCommon）+ 网格' +
            '（Fem::FemMeshGmsh，gmsh 自动划）+ 约束（Fem::ConstraintFixed / Fem::ConstraintForce 等），' +
            '全部可用 fc_obj_create 创建（FEM 类型走 addon 的 Fem 工厂分支）；求解器缺失会自动补。' +
            'CalculiX/gmsh 用 FreeCAD 自带二进制（bin/ccx.exe、bin/gmsh.exe）。' +
            '注意：ConstraintForce 要 Force（带单位，如 "100 N"）+ References（施力面）+ Direction（方向参考）三者齐全，' +
            '缺 References 会被前置检查拒绝。求解占 GUI 线程，秒级到分钟级；长求解显式给 timeout。' +
            '失败回执带 working_dir（.inp/.dat/.frd 输出，排查用）。',
        parameters: {
            doc_name: { type: 'string', description: '文档名' },
            analysis_name: { type: 'string', description: 'FEM 分析容器对象名（Fem::AnalysisPython）' },
            timeout: { type: 'number', description: '求解器超时（秒，整数；不传用 addon 默认 600）' },
        },
        output: { schema: ANY_SCHEMA, render: renderOne },
        isConcurrencySafe: () => false,
        timeoutMs: T.fem,
        async execute(args) {
            const docName = String(args.doc_name ?? '');
            const analysisName = String(args.analysis_name ?? '');
            if (!docName || !analysisName)
                return { text: '✗ doc_name / analysis_name 必填。' };
            const timeoutArg =
                args.timeout === undefined || args.timeout === null ? null : Math.round(Number(args.timeout));
            const validTimeout = timeoutArg !== null && Number.isFinite(timeoutArg) && timeoutArg >= 1;
            // addon 校验 timeout 必须是整数——不传时省略参数走默认 600，别传 null。
            const femArgs = validTimeout ? [docName, analysisName, timeoutArg] : [docName, analysisName];
            const rpcTimeoutMs = validTimeout
                ? Math.min(1800000, Math.max(30000, (timeoutArg + 15) * 1000))
                : T.fem;
            const r = await rpc('run_fem_analysis', femArgs, rpcTimeoutMs);
            if (!r.ok)
                return { text: '✗ run_fem_analysis 调用失败：' + String(r.error) + NL + '修法: ' + downHint };
            const res = asRecord(r.result);
            if (res.success === true) {
                const fmt = (x) => {
                    const n = Number(x);
                    return Number.isFinite(n) ? String(Math.round(n * 1000) / 1000) : '-';
                };
                const loads = Array.isArray(res.applied_loads)
                    ? res.applied_loads.map((l0) => {
                        const l = asRecord(l0);
                        return String(l.kind ?? '?') + '→' + (Array.isArray(l.references) ? l.references.join(',') : '?');
                    }).join('  ')
                    : '?';
                return {
                    text:
                        '✓ 求解完成 · 结果对象: ' + String(res.result_object ?? '?') + NL +
                        '节点数: ' + String(res.node_count ?? '?') + NL +
                        'vonMises(MPa): max ' + fmt(res.max_von_mises_MPa) + ' · min ' + fmt(res.min_von_mises_MPa) + NL +
                        '位移(mm): max ' + fmt(res.max_displacement_mm) + ' · min ' + fmt(res.min_displacement_mm) + NL +
                        '载荷: ' + loads,
                };
            }
            const parts = ['✗ 求解失败: ' + String(res.error ?? '?')];
            if (res.working_dir)
                parts.push('working_dir: ' + String(res.working_dir) + '（含 .inp/.dat/.frd，排查失败看这里）');
            return { text: capText(parts.join(NL)) };
        },
    });

    // ─────────────────────────── 18) fc_parts_list ───────────────────────────
    reg('fc-parts-list', {
        name: 'fc_parts_list',
        description:
            '【FreeCAD 零件库】列出零件库里的 .FCStd 文件（相对路径）。' +
            '零件库目录是 %APPDATA%\\FreeCAD\\v26-3\\Mod\\parts_library；未装零件库插件时返回空列表。' +
            '这里返回的路径可直接传给 fc_part_insert 把零件插入当前文档。只读。',
        parameters: {},
        output: { schema: ANY_SCHEMA, render: renderOne },
        isConcurrencySafe: () => true,
        timeoutMs: T.parts,
        async execute() {
            const r = await rpc('get_parts_list', [], T.parts);
            if (!r.ok)
                return { text: '✗ get_parts_list 调用失败：' + String(r.error) + NL + '修法: ' + downHint };
            const list = Array.isArray(r.result) ? r.result : [];
            if (list.length === 0)
                return { text: '零件库：未安装或为空（%APPDATA%\\FreeCAD\\v26-3\\Mod\\parts_library 下无 .FCStd）。仍可用 fc_rt_do / fc_obj_create 直接建模。' };
            const lines = ['零件库: ' + String(list.length) + ' 个零件（相对路径，供 fc_part_insert）:'];
            for (const p of list.slice(0, 50))
                lines.push('· ' + String(p));
            if (list.length > 50)
                lines.push('…还有 ' + String(list.length - 50) + ' 个');
            return { text: lines.join(NL) };
        },
    });

    // ─────────────────────────── 19) fc_part_insert ───────────────────────────
    reg('fc-part-insert', {
        name: 'fc_part_insert',
        description:
            '【FreeCAD 从零件库插入】把零件库里的零件插入当前文档（mergeProject）。' +
            'relative_path 用 fc_parts_list 返回的相对路径（越出库外的路径会被拒绝）。' +
            '没有打开的文档时会自动新建一个。写操作。',
        parameters: {
            relative_path: { type: 'string', description: 'fc_parts_list 返回的零件相对路径' },
        },
        output: { schema: ANY_SCHEMA, render: renderOne },
        isConcurrencySafe: () => false,
        timeoutMs: T.insert,
        async execute(args) {
            const rel = String(args.relative_path ?? '');
            if (!rel)
                return { text: '✗ relative_path 必填（先用 fc_parts_list 看可用零件）。' };
            const r = await rpc('insert_part_from_library', [rel], T.insert);
            if (!r.ok)
                return { text: '✗ insert_part_from_library 调用失败：' + String(r.error) + NL + '修法: ' + downHint };
            const res = asRecord(r.result);
            if (res.success === true)
                return { text: '✓ 已插入零件: ' + rel + (res.message ? ' · ' + String(res.message) : '') + NL + '用 fc_scene_info / fc_audit 查看插入的对象。' };
            return { text: '✗ 插入失败: ' + String(res.error ?? '?') + NL + '修法: 用 fc_parts_list 确认路径存在且在库内。' };
        },
    });

    // ─────────────────────────── 20) fc_reload_document ───────────────────────────
    reg('fc-reload-document', {
        name: 'fc_reload_document',
        description:
            '【FreeCAD 重开文档】关闭并重开一个文档，拾取外部进程（如 freecadcmd 无头）对文件做的改动。' +
            '重开后的文档按文件名干命名（可能与原文档名不同），回执含实际新名，后续调用都用新名。' +
            '未存盘文档（盘上无文件）无法重载。写操作（会关闭当前文档）。',
        parameters: {
            doc_name: { type: 'string', description: '要重载的文档名' },
        },
        output: { schema: ANY_SCHEMA, render: renderOne },
        isConcurrencySafe: () => false,
        timeoutMs: T.reload,
        async execute(args) {
            const docName = String(args.doc_name ?? '');
            if (!docName)
                return { text: '✗ doc_name 必填。' };
            const r = await rpc('reload_document', [docName], T.reload);
            if (!r.ok)
                return { text: '✗ reload_document 调用失败：' + String(r.error) + NL + '修法: ' + downHint };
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
                return {
                    text:
                        '✓ 已重载 · 新文档名: ' + newName +
                        (newName !== docName ? '（与原名 "' + docName + '" 不同，按文件名干命名）' : '') + NL +
                        '后续 fc_rt_do / fc_obj_* / fc_audit 都用 ' + newName + '。' + healLine,
                };
            }
            return { text: '✗ 重载失败: ' + String(res.error ?? '?') + NL + 'mutation: ' + String(res.mutation_outcome ?? '?') };
        },
    });

    // ─────────────────────────── 21) fc_comment_create ───────────────────────────
    reg('fc-comment-create', {
        name: 'fc_comment_create',
        description:
            '【FreeCAD 空间注释】在 3D 模型里留一条注释：FreeCAD 视口会渲染成 [编号] 标记（open=橙、resolution_proposed=绿），' +
            '随文档 sidecar 持久化。anchor 四种给法：① 不传 → 用 FreeCAD GUI 当前选择（先让用户选中对象/面/边/点）；' +
            '② {"object_name":"Box"} → 对象级（位置自动取包围盒中心）；' +
            '③ {"object_name":"Box","subelement":"Face1"} → 子元素级（Face/Edge/Vertex + 编号）；' +
            '④ {"type":"point","position":{"x":0,"y":0,"z":0}} → 自由点。' +
            '新注释一律从 open 开始；kind 可选 edit_request（默认）/ approval。写操作。',
        parameters: {
            doc_name: { type: 'string', description: '文档名' },
            text: { type: 'string', description: '注释正文（必填，非空）' },
            anchor: { type: 'json', description: '锚点 JSON（可选；不传 = 用 GUI 当前选择）。见 description 的四种给法' },
            kind: { type: 'string', description: 'edit_request（默认）| approval' },
            author: { type: 'string', description: '作者（默认 "user"）' },
        },
        output: { schema: ANY_SCHEMA, render: renderOne },
        isConcurrencySafe: () => false,
        timeoutMs: T.comment,
        async execute(args) {
            const docName = String(args.doc_name ?? '');
            const text = String(args.text ?? '');
            if (!docName)
                return { text: '✗ doc_name 必填。' };
            if (!text.trim())
                return { text: '✗ text 必填且非空（注释正文）。' };
            const anchor = parseProps(args.anchor);
            if (anchor.err)
                return { text: anchor.err };
            const commentData = { text };
            if (args.kind)
                commentData.kind = String(args.kind);
            if (args.author)
                commentData.author = String(args.author);
            // anchor 没传或为空对象 → 不带 anchor 键，让 addon 回退到 GUI 当前选择
            if (args.anchor !== undefined && args.anchor !== null && Object.keys(anchor.value).length > 0)
                commentData.anchor = anchor.value;
            const r = await rpc('create_spatial_comment', [docName, commentData], T.comment);
            if (!r.ok)
                return { text: '✗ create_spatial_comment 调用失败：' + String(r.error) + NL + '修法: ' + downHint };
            const res = asRecord(r.result);
            if (res.success === true) {
                const c = asRecord(res.comment);
                const a = asRecord(c.anchor);
                return {
                    text:
                        '✓ 已创建空间注释 · id: ' + String(c.id ?? '?') + NL +
                        'status: open · kind: ' + String(c.kind ?? 'edit_request') + NL +
                        '正文: ' + capText(String(c.text ?? text)) + NL +
                        'anchor: ' + String(a.type ?? '?') +
                        (a.object_name ? ' · object=' + String(a.object_name) : '') +
                        (a.subelement ? ' · sub=' + String(a.subelement) : '') + NL +
                        '视口会渲染成编号标记；sidecar: ' + String(res.sidecar_path ?? '?'),
                };
            }
            return { text: commentErrorText(r, res) };
        },
    });

    // ─────────────────────────── 22) fc_comment_list ───────────────────────────
    reg('fc-comment-list', {
        name: 'fc_comment_list',
        description:
            '【FreeCAD 空间注释·列表】列出文档里的空间注释（默认不含已解决；include_resolved=true 可含）。' +
            '可按 status / object_name / thread_id 过滤。回执含 sidecar 路径。只读。',
        parameters: {
            doc_name: { type: 'string', description: '文档名' },
            status: { type: 'string', description: '按状态精确过滤：open | resolution_proposed | resolved' },
            include_resolved: { type: 'boolean', description: 'true = 连已解决的一起列（默认不含）' },
            object_name: { type: 'string', description: '只看锚在某个对象上的注释' },
            thread_id: { type: 'string', description: '只看某个讨论串' },
        },
        output: { schema: ANY_SCHEMA, render: renderOne },
        isConcurrencySafe: () => true,
        timeoutMs: T.comment,
        async execute(args) {
            const docName = String(args.doc_name ?? '');
            if (!docName)
                return { text: '✗ doc_name 必填。' };
            const filters = {};
            if (args.status)
                filters.status = String(args.status);
            if (args.include_resolved === true)
                filters.include_resolved = true;
            if (args.object_name)
                filters.object_name = String(args.object_name);
            if (args.thread_id)
                filters.thread_id = String(args.thread_id);
            const r = await rpc('list_spatial_comments', [docName, filters], T.comment);
            if (!r.ok)
                return { text: '✗ list_spatial_comments 调用失败：' + String(r.error) + NL + '修法: ' + downHint };
            const res = asRecord(r.result);
            if (res.success !== true)
                return { text: commentErrorText(r, res) };
            const comments = Array.isArray(res.comments) ? res.comments : [];
            if (comments.length === 0)
                return {
                    text: '文档 ' + docName + ' 没有符合条件的空间注释' +
                        (filters.status ? '（status=' + filters.status + '）' : '（默认不含已解决；include_resolved=true 可含）') + '。',
                };
            const lines = ['空间注释 ' + String(comments.length) + ' 条 · sidecar: ' + String(res.sidecar_path ?? '?') + ':'];
            for (const c of comments.slice(0, 50))
                lines.push('· ' + formatComment(c));
            if (comments.length > 50)
                lines.push('…还有 ' + String(comments.length - 50) + ' 条');
            return { text: lines.join(NL) };
        },
    });

    // ─────────────────────────── 23) fc_comment_update ───────────────────────────
    reg('fc-comment-update', {
        name: 'fc_comment_update',
        description:
            '【FreeCAD 空间注释·更新】改一条注释的正文 / 类别 / 状态 / 解决备注。' +
            'status 只能设 open 或 resolution_proposed（提出解决方案）——不能直接设 resolved，' +
            '最终解决要走 fc_comment_confirm（且需先 propose）。已 resolved 的注释不可再改。写操作。',
        parameters: {
            doc_name: { type: 'string', description: '文档名' },
            comment_id: { type: 'string', description: '注释 id（fc_comment_create / fc_comment_list 返回）' },
            text: { type: 'string', description: '新正文（可选）' },
            kind: { type: 'string', description: 'edit_request | approval（可选）' },
            status: { type: 'string', description: 'open | resolution_proposed（可选；resolved 请用 fc_comment_confirm）' },
            resolution_note: { type: 'string', description: '解决备注（可选；propose 方案时写在这里）' },
        },
        output: { schema: ANY_SCHEMA, render: renderOne },
        isConcurrencySafe: () => false,
        timeoutMs: T.comment,
        async execute(args) {
            const docName = String(args.doc_name ?? '');
            const commentId = String(args.comment_id ?? '');
            if (!docName || !commentId)
                return { text: '✗ doc_name / comment_id 必填。' };
            const patch = {};
            if (args.text !== undefined && args.text !== null)
                patch.text = String(args.text);
            if (args.kind)
                patch.kind = String(args.kind);
            if (args.status) {
                const st = String(args.status);
                if (st === 'resolved')
                    return {
                        text: '✗ status 不能直接设 resolved——最终解决要用 fc_comment_confirm，' +
                            '且需先用本工具 status=resolution_proposed 提出方案。',
                    };
                patch.status = st;
            }
            if (args.resolution_note !== undefined && args.resolution_note !== null)
                patch.resolution_note = String(args.resolution_note);
            if (Object.keys(patch).length === 0)
                return { text: '✗ 至少给一个要改的字段（text / kind / status / resolution_note）。' };
            const r = await rpc('update_spatial_comment', [docName, commentId, patch], T.comment);
            if (!r.ok)
                return { text: '✗ update_spatial_comment 调用失败：' + String(r.error) + NL + '修法: ' + downHint };
            const res = asRecord(r.result);
            if (res.success === true)
                return { text: '✓ 已更新注释 · ' + formatComment(res.comment) };
            return { text: commentErrorText(r, res) };
        },
    });

    // ─────────────────────────── 24) fc_comment_delete ───────────────────────────
    reg('fc-comment-delete', {
        name: 'fc_comment_delete',
        description:
            '【FreeCAD 空间注释·删除】删掉一条注释（视口标记与 sidecar 记录一并移除）。删除无法经插件撤销，' +
            'risky 操作前先 fc_rt_see 截图存证。写操作。',
        parameters: {
            doc_name: { type: 'string', description: '文档名' },
            comment_id: { type: 'string', description: '注释 id' },
        },
        output: { schema: ANY_SCHEMA, render: renderOne },
        isConcurrencySafe: () => false,
        timeoutMs: T.comment,
        async execute(args) {
            const docName = String(args.doc_name ?? '');
            const commentId = String(args.comment_id ?? '');
            if (!docName || !commentId)
                return { text: '✗ doc_name / comment_id 必填。' };
            const r = await rpc('delete_spatial_comment', [docName, commentId], T.comment);
            if (!r.ok)
                return { text: '✗ delete_spatial_comment 调用失败：' + String(r.error) + NL + '修法: ' + downHint };
            const res = asRecord(r.result);
            if (res.success === true)
                return { text: '✓ 已删除注释 ' + commentId };
            return { text: commentErrorText(r, res) };
        },
    });

    // ─────────────────────────── 25) fc_comment_confirm ───────────────────────────
    reg('fc-comment-confirm', {
        name: 'fc_comment_confirm',
        description:
            '【FreeCAD 空间注释·确认解决】把一条注释最终标记为 resolved（可附 resolution_note）。' +
            '前提：注释必须已是 resolution_proposed（先用 fc_comment_update status=resolution_proposed 提出方案），否则报错。' +
            '⚠ addon 的设计意图是「解决方案由用户在 FreeCAD UI 里确认」，AI 通常只应 propose（fc_comment_update）；' +
            '本工具供用户明确授权后代为确认或冒烟测试用——别擅自把用户的注释标成已解决。写操作。',
        parameters: {
            doc_name: { type: 'string', description: '文档名' },
            comment_id: { type: 'string', description: '注释 id（须已是 resolution_proposed）' },
            resolution_note: { type: 'string', description: '解决备注（可选）' },
        },
        output: { schema: ANY_SCHEMA, render: renderOne },
        isConcurrencySafe: () => false,
        timeoutMs: T.comment,
        async execute(args) {
            const docName = String(args.doc_name ?? '');
            const commentId = String(args.comment_id ?? '');
            if (!docName || !commentId)
                return { text: '✗ doc_name / comment_id 必填。' };
            const note = args.resolution_note !== undefined && args.resolution_note !== null
                ? String(args.resolution_note) : null;
            const confirmArgs = note !== null ? [docName, commentId, note] : [docName, commentId];
            const r = await rpc('confirm_spatial_comment_resolution', confirmArgs, T.comment);
            if (!r.ok)
                return { text: '✗ confirm_spatial_comment_resolution 调用失败：' + String(r.error) + NL + '修法: ' + downHint };
            const res = asRecord(r.result);
            if (res.success === true)
                return { text: '✓ 注释已标记为 resolved · ' + formatComment(res.comment) };
            return { text: commentErrorText(r, res) };
        },
    });

    // ─────────────────────────── 26) fc_techdraw_export ───────────────────────────
    reg('fc-techdraw-export', {
        name: 'fc_techdraw_export',
        description:
            '【TechDraw 工程图导出】把 3D 模型出一张 2D 工程图并导出 PDF/SVG，补上工程交付闭环' +
            '（step 给 CAM、PDF 给人看/签审）。建一页（默认 ISO A4 横版模板，带图框 + 标题栏）+ 投影视图，导出。' +
            '自动回填标题栏：图名（title 参数或对象/文档名）、日期、比例。views 给视图方向（逗号分隔）：' +
            'front/back/top/bottom/left/right/iso，默认 front；多视图横向铺开。scale 不给 = 自动；objects 不给 = 全部带 Shape 对象。' +
            '注意：会在文档里新增 Page/Template/View 对象（TechDraw 图纸本就存在于文档中）；本版 TechDrawGui 无 DXF。' +
            '导出前建议先 fc_audit。',
        parameters: {
            doc_name: { type: 'string', description: '文档名（默认活动文档）' },
            objects: { type: 'string', description: '逗号分隔的对象名（默认全部带 Shape 的对象）' },
            views: { type: 'string', description: '逗号分隔的视图方向：front/back/top/bottom/left/right/iso（默认 front）' },
            scale: { type: 'number', description: '视图比例（不给 = 自动）' },
            title: { type: 'string', description: '标题栏图名（不给 = 第一个对象名 / 文档名）；自动回填 FC-Title / FC-Date / FC-SC' },
            template: { type: 'string', description: 'TechDraw 模板（相对 Templates 目录或绝对路径；默认 ISO/A4_Landscape_TD.svg）' },
            format: { type: 'string', description: 'pdf | svg（默认 pdf）' },
            path: { type: 'string', description: '输出文件绝对路径（默认自动命名到导出目录）' },
            page: { type: 'string', description: '已有页面对象名：给定时导出该页面（不再新建 page/view，忽略 objects/views/scale/title/template）' },
            timeout: { type: 'number', description: 'GUI 线程超时（秒），复杂零件建议给大些' },
        },
        output: { schema: ANY_SCHEMA, render: renderOne },
        isConcurrencySafe: () => false,
        timeoutMs: T.techdraw,
        async execute(args) {
            const fmtRaw = String(args.format ?? 'pdf').toLowerCase();
            if (!['pdf', 'svg'].includes(fmtRaw))
                return { text: '✗ format 只支持 pdf / svg（收到 ' + fmtRaw + '）' };
            // path 后缀一致性：format=pdf 却给 .svg 会把 PDF 写进 .svg——提前拦下。
            if (args.path) {
                const low = String(args.path).toLowerCase();
                const wantExt = '.' + fmtRaw;
                if (!low.endsWith(wantExt))
                    return {
                        text: '✗ path 后缀与 format=' + fmtRaw + ' 不一致: ' + String(args.path) + NL +
                            '应使用 ' + wantExt + ' 后缀（或不传 path，让它自动命名）。',
                    };
            }
            const docName = args.doc_name ? String(args.doc_name) : null;
            const objNames = args.objects
                ? String(args.objects).split(',').map((s) => s.trim()).filter(Boolean)
                : [];
            const views = args.views
                ? String(args.views).split(',').map((s) => s.trim().toLowerCase()).filter(Boolean)
                : [];
            const rawScale = args.scale === undefined || args.scale === null ? null : Number(args.scale);
            const scale = rawScale !== null && Number.isFinite(rawScale) && rawScale > 0 ? rawScale : null;
            const timeoutArg = args.timeout === undefined || args.timeout === null ? null : Number(args.timeout);
            const rpcTimeoutMs =
                timeoutArg !== null && Number.isFinite(timeoutArg)
                    ? Math.min(600000, Math.max(20000, (timeoutArg + 15) * 1000))
                    : T.techdraw;
            const py = techDrawScript({
                docName,
                objNames,
                views,
                scale,
                fmt: fmtRaw,
                outPath: args.path ? String(args.path) : null,
                baseDir: exportsDirCfg || '',
                templateName: args.template ? String(args.template) : null,
                title: args.title ? String(args.title) : null,
                pageName: args.page ? String(args.page) : null,
            });
            const r = await rpc('execute_code', [py, timeoutArg, false], rpcTimeoutMs);
            if (!r.ok)
                return { text: '✗ techdraw 调用失败：' + String(r.error) + NL + '修法: ' + downHint };
            const res = asRecord(r.result);
            const fullText = String(res.message ?? '') + NL + String(res.output ?? '') + NL + String(res.error ?? '');
            const jIdx = fullText.indexOf('FC_TECHDRAW_JSON');
            const eIdx = fullText.indexOf('FC_TECHDRAW_ERR');
            if (jIdx >= 0) {
                let info;
                try {
                    info = asRecord(JSON.parse(fullText.slice(jIdx + 'FC_TECHDRAW_JSON'.length).split(NL)[0]));
                }
                catch {
                    return { text: '✗ techdraw 回执解析失败：' + String(res.error ?? fullText).slice(0, 500) };
                }
                return {
                    text:
                        '✓ 工程图导出完成 [' + String(info.format) + ']' + NL +
                        'path: ' + String(info.path) + NL +
                        'bytes: ' + String(info.bytes) + ' · md5: ' + String(info.md5) + NL +
                        'doc: ' + String(info.doc) + ' · page: ' + String(info.page) + NL +
                        'views: ' + JSON.stringify(info.views ?? []) + ' · objects: ' + JSON.stringify(info.objects ?? []),
                };
            }
            if (eIdx >= 0)
                return { text: '✗ ' + fullText.slice(eIdx + 'FC_TECHDRAW_ERR'.length).split(NL)[0] };
            return {
                text: '✗ techdraw 没有产出回执（exec 可能报错）：' + String(res.error ?? fullText).slice(0, 600),
            };
        },
    });

    // ─────────────────────────── 27) fc_techdraw_dimension ───────────────────────────
    reg('fc-techdraw-dimension', {
        name: 'fc_techdraw_dimension',
        description:
            '【TechDraw 尺寸标注】给已有 TechDraw 页面上的投影视图加一条 DrawViewDimension 尺寸标注。' +
            'type：Distance（单边→边长；两顶点→两点距离）/ DistanceX / DistanceY（两顶点）/ Radius / Diameter（圆边）/' +
            'Angle（两边）/ Angle3Pt（三顶点）。refs 是子元素名，逗号分隔，0 基：如 "Edge0"、"Vertex0,Vertex2"、"Edge0,Edge1"。' +
            'page 不给 = 文档里最后一个页面；view 不给 = 页面上唯一的 DrawViewPart。' +
            'x/y 是文字位置（页面 mm；不给 = 自动放在尺寸几何旁）。' +
            '加完用 fc_techdraw_export(page=…) 复导出带尺寸的 PDF/SVG。写操作。',
        parameters: {
            doc_name: { type: 'string', description: '文档名（默认活动文档）' },
            page: { type: 'string', description: '页面对象名（默认：文档里最后一个 TechDraw::DrawPage）' },
            view: { type: 'string', description: '投影视图对象名（默认：页面上唯一的 DrawViewPart）' },
            type: { type: 'string', description: 'Distance | DistanceX | DistanceY | Radius | Diameter | Angle | Angle3Pt（默认 Distance）' },
            refs: { type: 'string', description: '子元素名，逗号分隔（0 基）："Edge0" / "Vertex0,Vertex2" / "Edge0,Edge1"' },
            x: { type: 'number', description: '文字 X（页面 mm；不给 = 自动）' },
            y: { type: 'number', description: '文字 Y（页面 mm；不给 = 自动）' },
            format: { type: 'string', description: 'FormatSpec（默认 %.2w）' },
            measure_type: { type: 'string', description: 'Projected（默认）| True' },
            label: { type: 'string', description: '新对象名（可选）' },
        },
        output: { schema: ANY_SCHEMA, render: renderOne },
        isConcurrencySafe: () => false,
        timeoutMs: T.techdraw,
        async execute(args) {
            const type = String(args.type ?? 'Distance');
            const allowed = ['Distance', 'DistanceX', 'DistanceY', 'Radius', 'Diameter', 'Angle', 'Angle3Pt'];
            if (!allowed.includes(type))
                return { text: '✗ type 不支持: ' + type + NL + '可用: ' + allowed.join(' / ') };
            const refs = args.refs ? String(args.refs).split(',').map((s) => s.trim()).filter(Boolean) : [];
            if (refs.length === 0)
                return { text: '✗ refs 必填：子元素名，逗号分隔（0 基）：如 "Edge0" 或 "Vertex0,Vertex2"。' };
            const xN = args.x === undefined || args.x === null ? null : Number(args.x);
            const yN = args.y === undefined || args.y === null ? null : Number(args.y);
            const py = techDrawDimensionScript({
                docName: args.doc_name ? String(args.doc_name) : null,
                pageName: args.page ? String(args.page) : null,
                viewName: args.view ? String(args.view) : null,
                type,
                refs,
                x: xN !== null && Number.isFinite(xN) ? xN : null,
                y: yN !== null && Number.isFinite(yN) ? yN : null,
                fmt: args.format ? String(args.format) : null,
                measureType: args.measure_type ? String(args.measure_type) : null,
                label: args.label ? String(args.label) : null,
            });
            const r = await rpc('execute_code', [py, null, false], T.techdraw);
            if (!r.ok)
                return { text: '✗ 尺寸标注调用失败：' + String(r.error) + NL + '修法: ' + downHint };
            const res = asRecord(r.result);
            const fullText = String(res.message ?? '') + NL + String(res.output ?? '') + NL + String(res.error ?? '');
            const jIdx = fullText.indexOf('FC_DIM_JSON');
            if (jIdx >= 0) {
                let info;
                try {
                    info = asRecord(JSON.parse(fullText.slice(jIdx + 'FC_DIM_JSON'.length).split(NL)[0]));
                }
                catch {
                    return { text: '✗ 尺寸标注回执解析失败：' + String(res.error ?? fullText).slice(0, 500) };
                }
                return {
                    text:
                        '✓ 尺寸标注已添加 [' + String(info.type) + '] ' + String(info.name) + NL +
                        'value: ' + String(info.value) + ' mm · text: ' + String(info.text) + NL +
                        'page: ' + String(info.page) + ' · view: ' + String(info.view) + NL +
                        'x: ' + String(info.x) + ' · y: ' + String(info.y) + NL +
                        '导出：fc_techdraw_export(page="' + String(info.page) + '")。',
                };
            }
            const eIdx = fullText.indexOf('FC_DIM_ERR');
            if (eIdx >= 0)
                return { text: '✗ ' + fullText.slice(eIdx + 'FC_DIM_ERR'.length).split(NL)[0] };
            return { text: '✗ 尺寸标注没有产出回执（exec 可能报错）：' + String(res.error ?? fullText).slice(0, 600) };
        },
    });

    // ─────────────────────────── 28) fc_export_dxf ───────────────────────────
    reg('fc-export-dxf', {
        name: 'fc_export_dxf',
        description:
            '【DXF 导出】把文档对象（或 TechDraw 投影视图的 2D 可见边）导出为 DXF（AC1014），给制造 / CAM / 激光切割。' +
            'objects 不给 = 全部带 Shape 对象（导它们的 Shape 边）；view 给了 = 导出该 DrawViewPart 的 2D 可见边（忽略 objects）。' +
            'path 不给 = 自动命名到导出目录；use_polyline=true 时连续边写成 LWPOLYLINE（默认 LINE）。' +
            '注意：FreeCAD 26.3 的 TechDrawGui 无 DXF 导出，本工具走 Import.writeDXFShape。导出前建议先 fc_audit。',
        parameters: {
            doc_name: { type: 'string', description: '文档名（默认活动文档）' },
            objects: { type: 'string', description: '逗号分隔的对象名（默认全部带 Shape 的对象）' },
            view: { type: 'string', description: 'TechDraw 投影视图名（DrawViewPart）：给定时导出该视图的 2D 可见边' },
            path: { type: 'string', description: '输出文件绝对路径（.dxf；默认自动命名）' },
            use_polyline: { type: 'boolean', description: 'true = 连续边写成 LWPOLYLINE（默认 false = LINE）' },
            timeout: { type: 'number', description: 'GUI 线程超时（秒）' },
        },
        output: { schema: ANY_SCHEMA, render: renderOne },
        isConcurrencySafe: () => false,
        timeoutMs: T.export,
        async execute(args) {
            if (args.path && !String(args.path).toLowerCase().endsWith('.dxf'))
                return { text: '✗ path 需要 .dxf 后缀: ' + String(args.path) };
            const objNames = args.objects
                ? String(args.objects).split(',').map((s) => s.trim()).filter(Boolean)
                : [];
            const timeoutArg = args.timeout === undefined || args.timeout === null ? null : Number(args.timeout);
            const rpcTimeoutMs =
                timeoutArg !== null && Number.isFinite(timeoutArg)
                    ? Math.min(600000, Math.max(20000, (timeoutArg + 15) * 1000))
                    : T.export;
            const py = dxfExportScript({
                docName: args.doc_name ? String(args.doc_name) : null,
                objNames,
                viewName: args.view ? String(args.view) : null,
                outPath: args.path ? String(args.path) : null,
                baseDir: exportsDirCfg || '',
                usePolyline: args.use_polyline === true,
            });
            const r = await rpc('execute_code', [py, timeoutArg, false], rpcTimeoutMs);
            if (!r.ok)
                return { text: '✗ DXF 导出调用失败：' + String(r.error) + NL + '修法: ' + downHint };
            const res = asRecord(r.result);
            const fullText = String(res.message ?? '') + NL + String(res.output ?? '') + NL + String(res.error ?? '');
            const jIdx = fullText.indexOf('FC_DXF_JSON');
            if (jIdx >= 0) {
                let info;
                try {
                    info = asRecord(JSON.parse(fullText.slice(jIdx + 'FC_DXF_JSON'.length).split(NL)[0]));
                }
                catch {
                    return { text: '✗ DXF 回执解析失败：' + String(res.error ?? fullText).slice(0, 500) };
                }
                return {
                    text:
                        '✓ DXF 导出完成' + NL +
                        'path: ' + String(info.path) + NL +
                        'bytes: ' + String(info.bytes) + ' · md5: ' + String(info.md5) + NL +
                        'doc: ' + String(info.doc) + ' · objects: ' + JSON.stringify(info.objects ?? []) +
                        (info.view ? ' · view: ' + String(info.view) : '') + NL +
                        'entities: LINE ' + String(info.lines ?? '?') + ' · ENTITIES ' + String(info.has_entities),
                };
            }
            const eIdx = fullText.indexOf('FC_DXF_ERR');
            if (eIdx >= 0)
                return { text: '✗ ' + fullText.slice(eIdx + 'FC_DXF_ERR'.length).split(NL)[0] };
            return { text: '✗ DXF 导出没有产出回执（exec 可能报错）：' + String(res.error ?? fullText).slice(0, 600) };
        },
    });

    // ─────────────────────────── 29) fc_audit_mesh ───────────────────────────
    reg('fc-audit-mesh', {
        name: 'fc_audit_mesh',
        description:
            '【网格体检】3D 打印前的网格质量门：把对象的 Shape 网格化（或直接读 Mesh::Feature 的 Mesh / 一个 STL 文件），' +
            '报告 solid(watertight) / 非流形 / 自交 / 非法点 / 邻接 / 朝向 / 分量数 / facets / points / volume / area / avg_wall（2V/A 启发式）。' +
            'verdict：PASS / FAIL / ERROR。只读。导出 STL 前建议跑；fc_mesh_repair 可修。' +
            'object 不给 = 文档里所有带 Shape / Mesh 的对象；path 给了 = 体检该 STL 文件（忽略 object / doc_name）。',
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
                return { text: '✗ 网格体检调用失败：' + String(r.error) + NL + '修法: ' + downHint };
            const res = asRecord(r.result);
            const fullText = String(res.message ?? '') + NL + String(res.output ?? '') + NL + String(res.error ?? '');
            const jIdx = fullText.indexOf('FC_MESHAUDIT_JSON');
            if (jIdx >= 0) {
                let rows;
                try {
                    rows = JSON.parse(fullText.slice(jIdx + 'FC_MESHAUDIT_JSON'.length).split(NL)[0]);
                }
                catch {
                    return { text: '✗ 网格体检回执解析失败：' + String(res.error ?? fullText).slice(0, 500) };
                }
                if (!Array.isArray(rows) || rows.length === 0)
                    return { text: '没有可体检的网格（文档里没有带 Shape / Mesh 的对象？）' };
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
                return {
                    text:
                        (bad === 0 ? '✓ 网格体检 PASS' : '⚠ 网格体检 FAIL') +
                        '（' + String(rows.length - bad) + '/' + String(rows.length) + ' 个 PASS）' + NL +
                        lines.join(NL),
                };
            }
            const eIdx = fullText.indexOf('FC_MESHAUDIT_ERR');
            if (eIdx >= 0)
                return { text: '✗ ' + fullText.slice(eIdx + 'FC_MESHAUDIT_ERR'.length).split(NL)[0] };
            return { text: '✗ 网格体检没有产出回执（exec 可能报错）：' + String(res.error ?? fullText).slice(0, 600) };
        },
    });

    // ─────────────────────────── 30) fc_mesh_repair ───────────────────────────
    reg('fc-mesh-repair', {
        name: 'fc_mesh_repair',
        description:
            '【网格修复】把对象（Part Shape 或 Mesh::Feature）的网格修一遍，结果存成新的 Mesh::Feature（默认名 <object>_repaired）。' +
            '步骤：去重去非法点 → 有则 removeNonManifolds / fixSelfIntersections → harmonizeNormals → 非 solid 则 fillupHoles → 去重面。' +
            '回执含 before / after 体检（verdict）+ steps + 新对象名；path 给了同时写 STL。' +
            '修完用 fc_audit_mesh(object=新名) 复核。写操作。',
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
                return { text: '✗ object 必填：要修的对象名（Part Shape 或 Mesh::Feature）。' };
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
                return { text: '✗ 网格修复调用失败：' + String(r.error) + NL + '修法: ' + downHint };
            const res = asRecord(r.result);
            const fullText = String(res.message ?? '') + NL + String(res.output ?? '') + NL + String(res.error ?? '');
            const jIdx = fullText.indexOf('FC_MESHREPAIR_JSON');
            if (jIdx >= 0) {
                let info;
                try {
                    info = asRecord(JSON.parse(fullText.slice(jIdx + 'FC_MESHREPAIR_JSON'.length).split(NL)[0]));
                }
                catch {
                    return { text: '✗ 网格修复回执解析失败：' + String(res.error ?? fullText).slice(0, 500) };
                }
                const b = asRecord(info.before);
                const a = asRecord(info.after);
                return {
                    text:
                        '✓ 网格修复完成 → ' + String(info.name) + NL +
                        'source: ' + String(info.source) + NL +
                        'before: ' + String(b.verdict) + ' · solid ' + String(b.solid) + ' · facets ' + String(b.facets ?? '?') + NL +
                        'after:  ' + String(a.verdict) + ' · solid ' + String(a.solid) + ' · facets ' + String(a.facets ?? '?') + NL +
                        'steps: ' + JSON.stringify(info.steps ?? []) + NL +
                        (info.path ? 'stl: ' + String(info.path) + NL : '') +
                        '复核：fc_audit_mesh(object="' + String(info.name) + '")。',
                };
            }
            const eIdx = fullText.indexOf('FC_MESHREPAIR_ERR');
            if (eIdx >= 0)
                return { text: '✗ ' + fullText.slice(eIdx + 'FC_MESHREPAIR_ERR'.length).split(NL)[0] };
            return { text: '✗ 网格修复没有产出回执（exec 可能报错）：' + String(res.error ?? fullText).slice(0, 600) };
        },
    });

    // ─────────────────────────── 31) fc_sketch ───────────────────────────
    reg('fc-sketch', {
        name: 'fc_sketch',
        description:
            '【Sketcher 约束草图】画几何 + 加约束 + 解算 + 全约束校验。' +
            'action: create（建 Sketcher::SketchObject，sketch=名字，默认 Sketch）| add（加 geometry / constraints → solve → 回执）| ' +
            'set_datum（改约束值：index + value → solve → 回执）| status（solve + 读 DoF / FullyConstrained / 冲突 / 面积）| ' +
            'delete_constraint（删约束 index → solve）。' +
            'geometry: JSON 数组，每项 {type,...}：line {from:[x,y],to:[x,y]} · rect {at:[x,y],width,height}（4 条线，顺序 下→右→上→左，索引 i..i+3）· ' +
            'circle {center,radius} · arc {center,radius,start,end 度} · point {at} · polyline {points,closed}；construction:true = 构造线。' +
            'constraints: JSON 数组，每项 {type,args:[...]}，args = FreeCAD Sketcher.Constraint 的其余参数；也可用命名写法 ' +
            '{type:"Coincident",a:[0,2],b:[1,1]} / {type:"Horizontal",geo:0} / {type:"DistanceX",geo:0,pos:2,value:20} / {type:"Radius",geo:4,value:5}。' +
            '常用 args：Coincident [i,2,j,1]（角点）· Horizontal [i] · Vertical [i] · Coincident [0,1,-1,1]（点固定到原点）· DistanceX [0,2,20] · DistanceY [1,2,30]。' +
            '回执：solve（0 成功 / -1 求解错误 / -2 冗余 / -3 冲突 / -4 过约束 / -5 畸形）、DoF、FullyConstrained、conflicting / redundant 索引、closed、area mm²、bbox、几何与约束清单（索引）。' +
            '全约束 = solve 0 且 DoF 0。欠约束 → 继续 add constraints；过约束 → delete_constraint 后 status。写操作。',
        parameters: {
            action: { type: 'string', description: 'create | add | set_datum | status | delete_constraint（默认 status）' },
            doc_name: { type: 'string', description: '文档名（默认活动文档）' },
            sketch: { type: 'string', description: '草图对象名（create 时 = 新建名字，默认 Sketch）' },
            geometry: { type: 'json', description: 'add 用：几何规格数组，如 [{"type":"rect","at":[0,0],"width":20,"height":30}]' },
            constraints: { type: 'json', description: 'add 用：约束数组，如 [{"type":"Coincident","a":[0,2],"b":[1,1]}, ...]' },
            index: { type: 'json', description: 'set_datum / delete_constraint：约束索引（0 基）或约束名' },
            value: { type: 'json', description: 'set_datum 新值：数字（mm / rad）或带单位字符串 "30 mm" / "45 deg"' },
        },
        output: { schema: ANY_SCHEMA, render: renderOne },
        isConcurrencySafe: () => false,
        timeoutMs: T.obj,
        async execute(args) {
            const action = String(args.action ?? 'status').toLowerCase();
            const okActions = ['create', 'add', 'set_datum', 'status', 'delete_constraint'];
            if (!okActions.includes(action))
                return { text: '✗ 不认识的 action: ' + action + '（create | add | set_datum | status | delete_constraint）' };
            const geom = parseJsonList(args.geometry, 'geometry');
            if (geom.err)
                return { text: geom.err };
            const cons = parseJsonList(args.constraints, 'constraints');
            if (cons.err)
                return { text: cons.err };
            for (let i = 0; i < geom.value.length; i++) {
                const g = geom.value[i];
                if (g === null || typeof g !== 'object' || Array.isArray(g) || !g.type)
                    return { text: '✗ geometry[' + i + '] 需要对象且带 type（line / rect / circle / arc / point / polyline）。' };
            }
            if (action === 'add' && geom.value.length === 0 && cons.value.length === 0)
                return { text: '✗ add 需要 geometry 和/或 constraints（至少一项）。' };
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
                return { text: '✗ ' + (e instanceof Error ? e.message : String(e)) };
            }
            if ((action === 'set_datum' || action === 'delete_constraint') && (args.index === undefined || args.index === null))
                return { text: '✗ ' + action + ' 需要 index（约束索引，0 基，或约束名）' };
            if (action === 'set_datum' && (args.value === undefined || args.value === null))
                return { text: '✗ set_datum 需要 value（新值，数字 mm 或带单位字符串 "30 mm"）' };
            const py = sketchScript({
                action,
                docName: args.doc_name ? String(args.doc_name) : null,
                sketchName: args.sketch ? String(args.sketch) : null,
                geometry: geom.value,
                constraints: consSpecs,
                index: args.index ?? null,
                value: args.value ?? null,
            });
            const r = await rpc('execute_code', [py, null, false], T.obj);
            if (!r.ok)
                return { text: '✗ fc_sketch 调用失败：' + String(r.error) + NL + '修法: ' + downHint };
            const res = asRecord(r.result);
            const fullText = String(res.message ?? '') + NL + String(res.output ?? '') + NL + String(res.error ?? '');
            const jIdx = fullText.indexOf('FC_SKETCH_JSON');
            if (jIdx >= 0) {
                let info;
                try {
                    info = asRecord(JSON.parse(fullText.slice(jIdx + 'FC_SKETCH_JSON'.length).split(NL)[0]));
                }
                catch {
                    return { text: '✗ fc_sketch 回执解析失败：' + String(res.error ?? fullText).slice(0, 500) };
                }
                return { text: formatSketchStatus(info) };
            }
            const eIdx = fullText.indexOf('FC_SKETCH_ERR');
            if (eIdx >= 0)
                return { text: '✗ ' + fullText.slice(eIdx + 'FC_SKETCH_ERR'.length).split(NL)[0] };
            return { text: '✗ fc_sketch 没有产出回执（exec 可能报错）：' + String(res.error ?? fullText).slice(0, 600) };
        },
    });

    // ─────────────────────────── 32) fc_spreadsheet ───────────────────────────
    reg('fc-spreadsheet', {
        name: 'fc_spreadsheet',
        description:
            '【Spreadsheet 参数表】cells + 公式 + alias → 数据驱动参数化。' +
            'action: create（建 Spreadsheet::Sheet，sheet=名字，默认 Spreadsheet）| ' +
            'set（写 cells：{cell, value, alias?}；value 以 = 开头是公式，如 "=width*depth"）| ' +
            'status（读回：每格 contents / value / alias、used_range、state、errors、表达式引用清单）| ' +
            'bind（把对象属性绑到表达式：object + property + expression，如 object=Box property=Length expression="Params.width"；或只给 alias="width" → 自动 "Params.width"）| ' +
            'unbind（object + property → clearExpression）。' +
            '典型：create → set A1=20 alias width → bind Box.Length ← Params.width → 改 A1=25 → set 回执里 recompute 后 value 变 25。' +
            '回执：cells[].contents（公式原文）/ value（求值）/ alias、state（含 Invalid 即表达式或公式出错）、errors（ERR: 单元格）、expressions（哪些对象属性引用本表）。写操作。',
        parameters: {
            action: { type: 'string', description: 'create | set | status | bind | unbind（默认 status）' },
            doc_name: { type: 'string', description: '文档名（默认活动文档）' },
            sheet: { type: 'string', description: 'Spreadsheet::Sheet 名（create 时 = 新建名字，默认 Spreadsheet；其余不给 = 文档里唯一的表）' },
            cells: { type: 'json', description: 'set 用：数组 [{"cell":"A1","value":"20","alias":"width"},{"cell":"B1","value":"=width*depth"}]' },
            object: { type: 'string', description: 'bind / unbind：对象名（如 Box）' },
            property: { type: 'string', description: 'bind / unbind：属性名（如 Length）' },
            expression: { type: 'string', description: 'bind：FreeCAD 表达式（如 "Params.width" 或 "Params.width * 2"）' },
            alias: { type: 'string', description: 'bind：只给 alias → 自动 "<sheet>.<alias>"' },
        },
        output: { schema: ANY_SCHEMA, render: renderOne },
        isConcurrencySafe: () => false,
        timeoutMs: T.obj,
        async execute(args) {
            const action = String(args.action ?? 'status').toLowerCase();
            const okActions = ['create', 'set', 'status', 'bind', 'unbind'];
            if (!okActions.includes(action))
                return { text: '✗ 不认识的 action: ' + action + '（create | set | status | bind | unbind）' };
            const cells = parseJsonList(args.cells, 'cells');
            if (cells.err)
                return { text: cells.err };
            if (action === 'set') {
                if (cells.value.length === 0)
                    return { text: '✗ set 需要 cells（如 [{"cell":"A1","value":"20","alias":"width"}]）。' };
                for (let i = 0; i < cells.value.length; i++) {
                    const c = cells.value[i];
                    if (c === null || typeof c !== 'object' || Array.isArray(c) || !c.cell)
                        return { text: '✗ cells[' + i + '] 需要对象且带 cell（如 A1）。' };
                    if (c.value === undefined)
                        return { text: '✗ cells[' + i + '] (' + String(c.cell) + ') 缺 value。' };
                }
            }
            if (action === 'bind' || action === 'unbind') {
                if (!args.object)
                    return { text: '✗ ' + action + ' 需要 object（对象名）。' };
                if (!args.property)
                    return { text: '✗ ' + action + ' 需要 property（属性名，如 Length）。' };
                if (action === 'bind' && !args.expression && !args.alias)
                    return { text: '✗ bind 需要 expression（如 "Params.width"）或 alias（如 "width"）。' };
            }
            const py = spreadsheetScript({
                action,
                docName: args.doc_name ? String(args.doc_name) : null,
                sheetName: args.sheet ? String(args.sheet) : null,
                cells: cells.value,
                object: args.object ? String(args.object) : null,
                property: args.property ? String(args.property) : null,
                expression: args.expression ?? null,
                alias: args.alias ? String(args.alias) : null,
            });
            const r = await rpc('execute_code', [py, null, false], T.obj);
            if (!r.ok)
                return { text: '✗ fc_spreadsheet 调用失败：' + String(r.error) + NL + '修法: ' + downHint };
            const res = asRecord(r.result);
            const fullText = String(res.message ?? '') + NL + String(res.output ?? '') + NL + String(res.error ?? '');
            const jIdx = fullText.indexOf('FC_SPREADSHEET_JSON');
            if (jIdx >= 0) {
                let info;
                try {
                    info = asRecord(JSON.parse(fullText.slice(jIdx + 'FC_SPREADSHEET_JSON'.length).split(NL)[0]));
                }
                catch {
                    return { text: '✗ fc_spreadsheet 回执解析失败：' + String(res.error ?? fullText).slice(0, 500) };
                }
                if (action === 'bind' || action === 'unbind')
                    return { text: formatSpreadsheetBind(info) };
                return { text: formatSpreadsheetStatus(info) };
            }
            const eIdx = fullText.indexOf('FC_SPREADSHEET_ERR');
            if (eIdx >= 0)
                return { text: '✗ ' + fullText.slice(eIdx + 'FC_SPREADSHEET_ERR'.length).split(NL)[0] };
            return { text: '✗ fc_spreadsheet 没有产出回执（exec 可能报错）：' + String(res.error ?? fullText).slice(0, 600) };
        },
    });

    // ─────────────────────────── 33) fc_partdesign ───────────────────────────
    reg('fc-partdesign', {
        name: 'fc_partdesign',
        description:
            '【PartDesign 特征树】结构化封装 Pad / Pocket / Fillet / Chamfer / Pattern（事务回滚）。' +
            'action: create_body（建 PartDesign::Body，body=名字，默认 Body）| ' +
            'add_feature（feature: pad | pocket | fillet | chamfer | pattern → 建特征 + 挂到 Body + recompute → 回执）| ' +
            'status（recompute + 读 valid / solids / volume / area / bbox / tip / group）。' +
            'pad: profile（草图名，必填）+ length（mm）+ reversed/midplane（可选）。' +
            'pocket: profile + type（Length 默认 | ThroughAll | UpToFace | UpToFirst）+ length（type=Length 时必填）+ reversed/midplane。' +
            'fillet: radius（mm）+ base（[特征名, [边名…]]，如 ["Pocket",["Edge1"]]；不给 base = UseAllEdges）。' +
            'chamfer: size（mm）+ angle（度，可选）+ base（同 fillet）。' +
            'pattern: originals（[特征名…]）+ spacing（mm）+ occurrences（默认 2）+ direction（方向轴对象名，如 X_Axis；不给 = Body 的 X 轴）。' +
            '失败自动事务回滚（openTransaction → abortTransaction，无残留）。回执：valid / solids / volume / area / bbox / tip / group / feature。写操作。',
        parameters: {
            action: { type: 'string', description: 'create_body | add_feature | status（默认 status）' },
            doc_name: { type: 'string', description: '文档名（默认活动文档）' },
            body: { type: 'string', description: 'PartDesign::Body 名（create_body 时 = 新建名字，默认 Body；其余不给 = 文档里唯一的 Body）' },
            feature: { type: 'string', description: 'add_feature：pad | pocket | fillet | chamfer | pattern' },
            feature_name: { type: 'string', description: '特征对象名（默认自动：Pad / Pocket / Fillet001 …）' },
            profile: { type: 'string', description: 'pad / pocket：草图对象名（必填）' },
            length: { type: 'number', description: 'pad / pocket：拉伸 / 切除深度 mm（pocket type=Length 时必填）' },
            type: { type: 'string', description: 'pocket：Length（默认）| ThroughAll | UpToFace | UpToFirst' },
            reversed: { type: 'boolean', description: 'pad / pocket / pattern：方向反转' },
            midplane: { type: 'boolean', description: 'pad / pocket：中面' },
            base: { type: 'json', description: 'fillet / chamfer：[特征名, [边名…]]，如 ["Pocket",["Edge1","Edge3"]]；不给 = UseAllEdges' },
            radius: { type: 'number', description: 'fillet：半径 mm' },
            size: { type: 'number', description: 'chamfer：倒角尺寸 mm' },
            angle: { type: 'number', description: 'chamfer：角度（度，可选）' },
            originals: { type: 'json', description: 'pattern：要阵列的特征名数组，如 ["Pocket"]' },
            direction: { type: 'string', description: 'pattern：方向轴对象名（如 X_Axis；不给 = Body 的 X 轴）' },
            spacing: { type: 'number', description: 'pattern：间距 mm' },
            occurrences: { type: 'number', description: 'pattern：个数（默认 2）' },
        },
        output: { schema: ANY_SCHEMA, render: renderOne },
        isConcurrencySafe: () => false,
        timeoutMs: T.obj,
        async execute(args) {
            const action = String(args.action ?? 'status').toLowerCase();
            const okActions = ['create_body', 'add_feature', 'status'];
            if (!okActions.includes(action))
                return { text: '✗ 不认识的 action: ' + action + '（create_body | add_feature | status）' };
            if (action === 'add_feature') {
                const feat = String(args.feature ?? '').toLowerCase();
                const okFeatures = ['pad', 'pocket', 'fillet', 'chamfer', 'pattern'];
                if (!okFeatures.includes(feat))
                    return { text: '✗ add_feature 需要 feature: pad | pocket | fillet | chamfer | pattern' };
                if ((feat === 'pad' || feat === 'pocket') && !args.profile)
                    return { text: '✗ ' + feat + ' 需要 profile（草图对象名）。' };
                if (feat === 'pad' && (args.length === undefined || args.length === null))
                    return { text: '✗ pad 需要 length（拉伸深度 mm）。' };
                if (feat === 'pocket' && String(args.type ?? 'Length') === 'Length' && (args.length === undefined || args.length === null))
                    return { text: '✗ pocket type=Length 需要 length（切除深度 mm）。' };
                if (feat === 'fillet' && (args.radius === undefined || args.radius === null))
                    return { text: '✗ fillet 需要 radius（mm）。' };
                if (feat === 'chamfer' && (args.size === undefined || args.size === null))
                    return { text: '✗ chamfer 需要 size（mm）。' };
                if (feat === 'pattern') {
                    // originals 可能是数组或 JSON 字符串（宿主两种都传过）——统一折成数组再交给脚本校验。
                    let orig = args.originals;
                    if (typeof orig === 'string') {
                        try {
                            orig = JSON.parse(orig);
                        }
                        catch {
                            return { text: '✗ originals 不是合法 JSON 数组（如 ["Pocket"]）。' };
                        }
                    }
                    if (!Array.isArray(orig) || orig.length === 0)
                        return { text: '✗ pattern 需要 originals（要阵列的特征名数组，如 ["Pocket"]）。' };
                    if (args.spacing === undefined || args.spacing === null)
                        return { text: '✗ pattern 需要 spacing（间距 mm）。' };
                }
            }
            // originals / base 可能是数组或 JSON 字符串（宿主两种都传过）——统一折成数组/对象再交给脚本。
            const normList = (v) => {
                if (v === undefined || v === null)
                    return null;
                if (typeof v === 'string') {
                    try {
                        const p = JSON.parse(v);
                        return Array.isArray(p) ? p : [p];
                    }
                    catch {
                        return [v];
                    }
                }
                return Array.isArray(v) ? v : [v];
            };
            const py = partDesignScript({
                action,
                docName: args.doc_name ? String(args.doc_name) : null,
                bodyName: args.body ? String(args.body) : null,
                feature: args.feature ? String(args.feature) : null,
                featureName: args.feature_name ? String(args.feature_name) : null,
                profile: args.profile ? String(args.profile) : null,
                length: args.length ?? null,
                type: args.type ? String(args.type) : null,
                reversed: args.reversed === true,
                midplane: args.midplane === true,
                base: normList(args.base),
                radius: args.radius ?? null,
                size: args.size ?? null,
                angle: args.angle ?? null,
                originals: normList(args.originals),
                direction: args.direction ? String(args.direction) : null,
                spacing: args.spacing ?? null,
                occurrences: args.occurrences ?? null,
            });
            const r = await rpc('execute_code', [py, null, false], T.obj);
            if (!r.ok)
                return { text: '✗ fc_partdesign 调用失败：' + String(r.error) + NL + '修法: ' + downHint };
            const res = asRecord(r.result);
            const fullText = String(res.message ?? '') + NL + String(res.output ?? '') + NL + String(res.error ?? '');
            const jIdx = fullText.indexOf('FC_PARTDESIGN_JSON');
            if (jIdx >= 0) {
                let info;
                try {
                    info = asRecord(JSON.parse(fullText.slice(jIdx + 'FC_PARTDESIGN_JSON'.length).split(NL)[0]));
                }
                catch {
                    return { text: '✗ fc_partdesign 回执解析失败：' + String(res.error ?? fullText).slice(0, 500) };
                }
                return { text: formatPartDesignStatus(info) };
            }
            const eIdx = fullText.indexOf('FC_PARTDESIGN_ERR');
            if (eIdx >= 0)
                return { text: '✗ ' + fullText.slice(eIdx + 'FC_PARTDESIGN_ERR'.length).split(NL)[0] };
            return { text: '✗ fc_partdesign 没有产出回执（exec 可能报错）：' + String(res.error ?? fullText).slice(0, 600) };
        },
    });
}

// v0.10.0：测试接缝——导出内部件，让单测能 import 真实的出口门 / 回执映射并用宿主真校验器
// 断言"本插件任何一个回执都过得了 lossless-JSON 门"（对齐 dsh-blender-plugin 的 __internals 语义）。
export const __internals = { VERSION, T, losslessSanitize, capText, renderOne, asRecord };
