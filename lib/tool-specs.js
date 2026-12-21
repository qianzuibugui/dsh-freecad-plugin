/**
 * dsh-freecad-plugin —— 工具规格层（v2.10.0）。
 *
 * 37 个 fc_* 工具的 name / description / parameters / execute 与回执格式化。
 * 不 import @deepseek-ai/dsh-tools：index.js 负责 defineTool / ctx.tools.register，
 * tests/host.mjs 可以直接 import createToolSpecs 做无宿主依赖的工具面测试。
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { rpcCall, findPython, channelStatus } from './rpc.js';
import { losslessSanitize, guardToolExecute, capText, MAX_EXEC_TEXT } from './sanitize.js';
import { auditScript, exportScript, snapshotScript, restoreScript, reloadSafetyScript, femProbeScript, activate3DViewScript, techDrawScript, techDrawDimensionScript, meshAuditScript, meshRepairScript, sketchScript, sketchConstraintSpec, spreadsheetScript, partDesignScript, measureScript, assemblyScript, enclosureScript } from './scripts.js';
import { probePort, findFreeCADExe, detectAddonDir, isLegacyAddonDir, spawnFreeCAD, waitForAddonReady, formatLaunchReport } from './launch.js';
import { headlessRun, headlessFailCode, probeFreecadCmd } from './headless.js';
import { buildCapabilityMatrix, formatCapabilityMatrix } from './capabilities.js';
import { validateEnclosureArgs } from './enclosure-args.js';

// 版本单一真源：读 package.json（避免 index.js / package.json 双写漂移；host 测试再兜一道）。
export const VERSION = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
const NL = String.fromCharCode(10);
// 宿主调用预算 vs 内部 RPC 超时：addon 允许 execute_code 最长 1800s；RPC 预算 = addon 超时 + 15s 余量。
const HOST_MAX = 1830000;
const DO_RPC_TIMEOUT = 180000;
const EXPORT_RPC_TIMEOUT = 180000;
const FEM_RPC_TIMEOUT = 615000;
const SEE_RPC_TIMEOUT = 60000;
const RELOAD_RPC_TIMEOUT = 60000;
// fc_measure 的 GUI 线程超时：默认 300s（45 对齿轮干涉实测 121s）；显式 timeout 上限 1800s（addon 上限）。
const MEASURE_DEFAULT_TIMEOUT_S = 300;
export const T = {
    health: 40000,
    scene: 90000,
    see: 150000,
    do: HOST_MAX,
    audit: 90000,
    export: HOST_MAX,
    measure: HOST_MAX,
    assembly: HOST_MAX,
    // v2.7.0：fc_sketch / fc_spreadsheet / fc_partdesign 的可选 timeout（默认 300s / 上限 1800s）。
    model: HOST_MAX,
    // v2.9.0：fc_headless 的宿主预算——无头进程 timeout 上限 1800s，留 30s 余量（= HOST_MAX）。
    headless: HOST_MAX,
    // v2.10.0：fc_techdraw_export / fc_techdraw_dimension 的宿主预算——可选 timeout 上限 1800s（= HOST_MAX）。
    techdraw: HOST_MAX,
    launch: 30000,
    job: 30000,
    obj: 60000,
    sel: 30000,
    task: 15000,
    snapshot: 60000,
    restore: 60000,
    fem: HOST_MAX,
    parts: 15000,
    insert: 60000,
    reload: 100000,
    comment: 30000,
    // fc_launch：诊断只读很快；launch=true 时 wait 默认 60s / 上限 150s，留足余量。
    fcLaunch: 180000,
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

/** v2.7.0：host 层参数错误统一回执——显式 ok:false / code:INVALID_ARGS（不依赖文本分类）。 */
function invalidArgs(text) {
    const t = String(text ?? '');
    return { text: t.startsWith('✗') ? t : '✗ ' + t, ok: false, code: 'INVALID_ARGS' };
}

/**
 * v2.7.0：execute_code 的 still_running 回执——任务没失败，只是调用方等超时了。
 * 必须保留 task_id（交给 fc_task_status 取最终结果），别落到「没有产出回执」。
 */
function stillRunningResult(toolName, res) {
    const r = asRecord(res);
    if (r.mutation_outcome !== 'still_running')
        return null;
    const taskId = r.task_id;
    const lines = ['✗ ' + toolName + ' 调用方超时，但任务仍在 GUI 线程运行（并未失败）'];
    if (taskId !== undefined && taskId !== null)
        lines.push('task_id: ' + String(taskId));
    lines.push('mutation: still_running');
    if (r.error)
        lines.push(String(r.error));
    lines.push('⚠ 不要直接重发同样的调用（会堆积任务）。先用 fc_task_status 带 task_id 取最终结果；' +
        '或 fc_health 确认 quiescent=true 后再决定。');
    const out = { text: lines.join(NL), ok: false, code: 'TIMEOUT_STILL_RUNNING' };
    if (taskId !== undefined && taskId !== null)
        out.task_id = taskId;
    return out;
}

// defineTool 契约：output { schema, render } 必填；render 把 {text, image} 回执映射成 ContentBlock[]
// （形态对齐 dsh-blender-plugin lib/ui/cards.js 的 renderOne）。
const ANY_SCHEMA = { type: 'json' };
function renderOne(_args, value) {
    const v = asRecord(value);
    let text = String(v.text ?? '');
    // v2.1.0：把统一回执信封暴露给模型——一行机器可读的 ok / code。
    // value 的结构化字段本身不进模型上下文；模型看到的是 render 返回的 blocks。
    if (typeof v.ok === 'boolean' && typeof v.code === 'string')
        text += NL + 'envelope: ok=' + String(v.ok) + ' · code=' + String(v.code);
    const blocks = [{ type: 'text', text }];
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
    if (msg.includes('Finish the current document transaction'))
        parts.push('⚠ FreeCAD 26.3 已知问题：事务外 removeObject() 留下粘性 HasPendingTransaction，阻塞注释写入（本地 addon 已于 2026-12-20 补丁根治——删除包事务）。若用的是旧版 addon 或状态已产生：先 fc_reload_document 重开文档再重试。');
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
    if (info.dry_run)
        lines.push('  dry_run: true · 已回滚（未写入文档）');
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
    if (info.dry_run)
        lines.push('  dry_run: true · 已回滚（未写入文档）');
    return lines.join(NL);
}
function formatSpreadsheetBind(info) {
    const dry = info.dry_run ? NL + '  dry_run: true · 已回滚（未写入文档）' : '';
    if (info.unbound)
        return '✓ fc_spreadsheet unbind ' + String(info.object) + '.' + String(info.property) +
            (info.value !== undefined ? ' · value ' + String(info.value) : '') + dry;
    return '✓ fc_spreadsheet bind ' + String(info.object) + '.' + String(info.property) + ' ← ' + String(info.expression) +
        ' = ' + String(info.value ?? '?') + ' · state ' + (Array.isArray(info.state) ? info.state.join(',') : '?') + NL +
        '  expressions: ' + JSON.stringify(info.expressions ?? []) + dry;
}

// ── v0.16.0：fc_partdesign 回执折算 ────────────────────────────────────────
function formatPartDesignStatus(info) {
    const lines = [];
    const valid = info.valid === true;
    const empty = info.empty === true;
    const vol = info.volume === null || info.volume === undefined ? '-' : String(info.volume) + ' mm³';
    lines.push(
        (empty ? '○ ' : (valid ? '✓ ' : '✗ ')) + 'fc_partdesign ' + String(info.body ?? '?') +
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
    if (info.dry_run)
        lines.push('  dry_run: true · 已回滚（未写入文档）');
    return lines.join(NL);
}

function formatExportResult(info) {
    const fmt = String(info.format ?? '?');
    const v = info.verify && typeof info.verify === 'object' ? info.verify : null;
    const lines = [];
    if (!v)
        lines.push('✓ 导出完成（未回读校验，verify=false）[' + fmt + ']');
    else if (v.ok === true)
        lines.push('✓ 导出完成并回读校验通过 [' + fmt + ']');
    else
        lines.push('✗ 导出回读校验失败 [' + fmt + ']');
    lines.push('path: ' + String(info.path));
    lines.push('bytes: ' + String(info.bytes) + ' · md5: ' + String(info.md5));
    lines.push('doc: ' + String(info.doc) + ' · objects: ' + JSON.stringify(info.objects ?? []));
    if (v) {
        const bbox = Array.isArray(v.bbox) ? v.bbox.map((x) => String(x)).join(' × ') : '-';
        lines.push(
            'verify: ' + (v.ok ? '✓' : '✗') +
            ' reopened=' + String(v.reopened) +
            ' · exists=' + String(v.exists) +
            ' · bytes=' + String(v.bytes ?? '?') +
            ' · valid=' + String(v.valid) +
            ' · solids=' + String(v.solids ?? '?') +
            ' · faces=' + String(v.faces ?? '?') +
            ' · volume=' + (v.volume === null || v.volume === undefined ? '-' : String(v.volume) + ' mm³') +
            ' · bbox=' + bbox + ' mm',
        );
        const compare = [];
        if (v.volume_checked)
            compare.push('volume_delta=' + String(v.volume_delta ?? '?') + ' mm³ (ok=' + String(v.volume_ok) + ')');
        else
            compare.push('volume 不适用（' + fmt + ' 是展示网格）');
        compare.push('bbox_delta=' + String(v.bbox_delta ?? '?') + ' mm (ok=' + String(v.bbox_ok) + ')');
        lines.push('compare: ' + compare.join(' · '));
        if (v.source) {
            const sb = Array.isArray(v.source.bbox) ? v.source.bbox.map((x) => String(x)).join(' × ') : '-';
            lines.push('source: volume=' + (v.source.volume === null || v.source.volume === undefined ? '-' : String(v.source.volume) + ' mm³') +
                ' · solids=' + String(v.source.solids ?? '?') + ' · faces=' + String(v.source.faces ?? '?') +
                ' · bbox=' + sb + ' mm');
        }
        if (v.error)
            lines.push('verify_error: ' + String(v.error));
        if (v.ok === false)
            lines.push('⚠ 文件已写出但未通过回读校验；不要直接用于交付。先 fc_audit / 重新导出。');
    }
    return lines.join(NL);
}

function formatMeasureResult(info) {
    const action = String(info.action ?? '?');
    const lines = [];
    if (action === 'distance') {
        lines.push('✓ fc_measure distance · ' + String(info.a ?? '?') + ' ↔ ' + String(info.b ?? '?'));
        lines.push('  distance: ' + String(info.distance_mm ?? '?') + ' mm');
        if (Array.isArray(info.closest) && info.closest.length) {
            for (const p of info.closest.slice(0, 3))
                lines.push('  closest: (' + (p[0] ?? []).join(',') + ') ↔ (' + (p[1] ?? []).join(',') + ')');
        }
        if (info.note)
            lines.push('  ' + String(info.note));
        return lines.join(NL);
    }
    if (action === 'angle') {
        lines.push('✓ fc_measure angle · ' + String(info.a ?? '?') + ' ↔ ' + String(info.b ?? '?'));
        lines.push('  angle: ' + String(info.angle_deg ?? '?') + '° · acute: ' + String(info.acute_deg ?? '?') + '°');
        lines.push('  directions: ' + JSON.stringify(info.a_direction ?? []) + ' ↔ ' + JSON.stringify(info.b_direction ?? []));
        return lines.join(NL);
    }
    if (action === 'diameter') {
        lines.push('✓ fc_measure diameter · ' + String(info.ref ?? '?'));
        for (const d of Array.isArray(info.diameters) ? info.diameters : []) {
            lines.push('  Ø ' + String(d.diameter ?? '?') + ' mm · radius ' + String(d.radius ?? '?') +
                ' · source ' + String(d.source ?? '?') +
                (Array.isArray(d.center) ? ' · center (' + d.center.join(',') + ')' : '') +
                (Array.isArray(d.axis) ? ' · axis (' + d.axis.join(',') + ')' : ''));
        }
        return lines.join(NL);
    }
    if (action === 'interference') {
        if (info.interferes)
            lines.push('⚠ fc_measure interference · 检测到干涉');
        else if (Number(info.errors ?? 0) > 0)
            lines.push('⚠ fc_measure interference · 有 ' + String(info.errors) + ' 对读取失败');
        else
            lines.push('✓ fc_measure interference · 未检测到干涉');
        lines.push('  pairs: ' + String(info.pair_count ?? '?') + ' · tolerance: ' + String(info.tolerance_mm3 ?? '?') + ' mm³');
        for (const p of Array.isArray(info.pairs) ? info.pairs : []) {
            if (p.error)
                lines.push('  ' + String(p.a) + ' ↔ ' + String(p.b) + ': ✗ ' + String(p.error));
            else
                lines.push('  ' + String(p.a) + ' ↔ ' + String(p.b) + ': overlap ' + String(p.overlap_volume_mm3 ?? '?') +
                    ' mm³ · min_distance ' + (p.min_distance_mm === null || p.min_distance_mm === undefined ? '-' : String(p.min_distance_mm) + ' mm'));
        }
        return lines.join(NL);
    }
    return '✓ fc_measure ' + action + NL + JSON.stringify(info);
}

// v2.7.0：通用 GUI 线程超时解析（fc_measure / fc_assembly / fc_enclosure / fc_sketch /
// fc_spreadsheet / fc_partdesign 共用）：默认 300s；显式 timeout 按秒钳到 (0, 1800]；
// RPC 预算 = addon 超时 + 15s 余量，宿主 timeoutMs（T.measure / T.assembly / T.model / T.do）= HOST_MAX
// 覆盖内部最坏值。
function resolveExecTimeout(raw, defaultSeconds = MEASURE_DEFAULT_TIMEOUT_S) {
    if (raw === undefined || raw === null)
        return { seconds: defaultSeconds, rpcMs: (defaultSeconds + 15) * 1000 };
    if (typeof raw === 'boolean')
        return { error: '✗ timeout 必须是正数（秒），如 600' };
    const n = Number(raw);
    if (!Number.isFinite(n) || n <= 0)
        return { error: '✗ timeout 必须是正数（秒），如 600' };
    const seconds = Math.min(1800, n);
    return { seconds, rpcMs: Math.min(HOST_MAX, Math.max(10000, (seconds + 15) * 1000)) };
}
function resolveMeasureTimeout(raw) {
    return resolveExecTimeout(raw, MEASURE_DEFAULT_TIMEOUT_S);
}

// ── v2.2.0：fc_assembly 回执折算 ─────────────────────────────────────────────
const ASSEMBLY_SOLVE_MEANINGS = {
    0: '成功',
    '-1': '求解器错误',
    '-2': '冗余约束',
    '-3': '约束冲突',
    '-4': '过约束',
    '-5': '约束畸形',
    '-6': '没有固定件（先用 fc_rt_do 给一个零件加 GroundedJoint）',
};

function formatAssemblyInfo(info) {
    const a = asRecord(info);
    const action = String(a.action ?? '');
    const hasSolve = a.solve !== undefined && a.solve !== null;
    const solveNum = hasSolve ? Number(a.solve) : null;
    const bad = hasSolve && solveNum !== 0;
    const lines = [];
    lines.push((bad ? '⚠ ' : '✓ ') + 'fc_assembly ' + action + ' · ' + String(a.doc ?? '?') + ' · ' + String(a.assembly ?? '?'));
    if (a.created === true)
        lines.push('  created: 新装配体 · joint group: ' + String(a.joint_group ?? '?'));
    if (a.created === false)
        lines.push('  created: false（装配体已存在，复用）· joint group: ' + String(a.joint_group ?? '?'));
    if (a.part !== undefined)
        lines.push('  part: ' + String(a.part) + ' ← ' + String(a.source ?? '?') +
            (a.linked === true ? '（App::Link 链接）' : '（移入装配）'));
    if (action === 'add_joint')
        lines.push('  joint: ' + String(a.joint ?? '?') + ' · ' + String(a.type ?? '?'));
    if (action === 'ground')
        lines.push('  ground: ' + String(a.grounded_part ?? '?') + ' · ' + String(a.joint ?? '?'));
    if (a.deleted !== undefined)
        lines.push('  deleted: ' + String(a.deleted));
    if (a.released === true)
        lines.push('  released: ' + String(a.joint ?? '?') + '（还原到 drive 之前的类型 / Placement）');
    if (action === 'suppress')
        lines.push('  suppressed: ' + String(a.joint ?? '?') + ' = ' + String(a.suppressed === true));
    if (action === 'resume')
        lines.push('  resumed: 全部关节 Suppressed=false');
    if (Array.isArray(a.explode))
        lines.push('  explode: ' + a.explode.map((m) => String(asRecord(m).part ?? '?') + ' ' +
            JSON.stringify(asRecord(m).offset ?? [])).join(' · ') + '（关节全部 suppressed）');
    if (a.joint !== undefined && a.base_type !== undefined && action === 'drive')
        lines.push('  drive: ' + String(a.joint) + ' · ' + String(a.base_type) + ' → Fixed · value=' +
            String(a.value ?? '?') + (a.base_type === 'Revolute' ? '°' : ' mm') + ' · side ' + String(a.side ?? '?') +
            (a.achieved !== undefined ? ' · achieved=' + String(a.achieved) : ''));
    if (hasSolve)
        lines.push('  solve: ' + String(solveNum) + ' · ' + (ASSEMBLY_SOLVE_MEANINGS[String(solveNum)] ?? '未知返回码'));
    if (Array.isArray(a.healed) && a.healed.length > 0)
        lines.push('  healed: ' + a.healed.join(', ') +
            '（重开后关节 ViewObject.Proxy 损坏 → 置空以恢复求解；关节标记不再显示）');
    const comps = Array.isArray(a.components) ? a.components : [];
    if (comps.length > 0) {
        lines.push('  components (' + String(comps.length) + '):');
        for (const c of comps.slice(0, 40)) {
            const cc = asRecord(c);
            let s = '    ' + String(cc.name ?? '?') + ' · ' + String(cc.type ?? '?');
            if (cc.grounded === true)
                s += ' [grounded]';
            if (cc.connected === false)
                s += ' [unconnected]';
            s += ' · pos=(' + (Array.isArray(cc.pos) ? cc.pos.join(', ') : '?') + ')';
            if (cc.yaw !== undefined)
                s += ' · yaw=' + String(cc.yaw) + '°';
            if (cc.axis_angle && typeof cc.axis_angle === 'object') {
                const aa = cc.axis_angle;
                s += ' · axis=(' + (Array.isArray(aa.axis) ? aa.axis.join(', ') : '?') + ')@' +
                    String(aa.angle_deg ?? '?') + '°';
            }
            if (cc.volume !== undefined && cc.volume !== null)
                s += ' · vol=' + String(cc.volume) + ' mm³';
            lines.push(s);
        }
        if (comps.length > 40)
            lines.push('    … 还有 ' + String(comps.length - 40) + ' 个零件');
    }
    if (hasSolve && comps.length > 0 && !comps.some((c) => asRecord(c).grounded === true))
        lines.push('  ⚠ 没有 grounded 零件 → solve 会返回 0 但机构不会动；先 action=ground part1=<零件>');
    const joints = Array.isArray(a.joints) ? a.joints : [];
    if (joints.length > 0) {
        lines.push('  joints (' + String(joints.length) + '):');
        for (const j of joints.slice(0, 40)) {
            const jj = asRecord(j);
            let s = '    ' + String(jj.name ?? '?') + ' · ' + String(jj.type ?? '?');
            if (jj.ref1 || jj.ref2)
                s += ' · ' + String(jj.ref1 ?? '?') + ' ↔ ' + String(jj.ref2 ?? '?');
            if (jj.suppressed === true)
                s += ' · suppressed';
            if (jj.driven === true)
                s += ' · driven(' + String(jj.base_type ?? '?') + '→Fixed, value=' + String(jj.value ?? '?') +
                    (jj.base_type === 'Revolute' ? '°' : ' mm') + ')';
            lines.push(s);
        }
        if (joints.length > 40)
            lines.push('    … 还有 ' + String(joints.length - 40) + ' 个关节');
    }
    if (a.dry_run === true)
        lines.push('  dry_run: true · 已在临时副本上执行并回滚（原文档未改动）');
    if (a.nudged === true)
        lines.push('  nudged: 求解器首步没动 → 给运动件小扰动后重解（已收敛到目标值）');
    if (a.drive_mismatch === true)
        lines.push('  ⚠ drive 未生效：实测关节值 ' + String(a.achieved ?? '?') + ' ≠ 目标 ' + String(a.value ?? '?') +
            '（solve 返回 0 但没到目标位形）');
    return lines.join(NL);
}

// v2.3.0：板子预设——fc_enclosure 把预设名展开成尺寸 / 孔距 / 接口（显式参数优先）。
// 接口位置 = 板局部坐标（原点 = 孔基准角，与 mount_inset 同约定）。
// v2.4.0：数值按官方机械图重校（Pi 4 DXF + Pi 5 STEP 实测）：
//   · 坐标轴约定：front = y=0 长边（USB-C / micro HDMI 边），x 从 0→85，y 从 0→56；
//     Pi 4 的 USB/网口在 right 边（x=85），不是 left——旧版左右镜像了。
//   · cav_z 由预设给默认值（27.0）：容得下叠层 USB-A（最高 ~16.5mm）+ 卡扣窗口带。
export const BOARD_PRESETS = {
    rpi4b: {
        board_w: 85, board_h: 56, board_t: 1.5,
        mount_pitch_x: 58, mount_pitch_y: 49, mount_inset: 3.5, mount_dia: 2.7,
        ports: {
            front: [["usbc", 11.2], ["hdmi", 26.0], ["hdmi", 39.5], ["audio", 54.0]],
            right: [["eth", 45.75], ["usb_stack", 8.6], ["usb_stack", 27.3]],
        },
        cav_z: 27.0,
    },
    // v2.4.0：Raspberry Pi 5 —— 与 Pi 4 同外形（85×56，孔距 58×49，Ø2.7），但接口布局变了：
    //   · front：USB-C 11.2、micro HDMI 25.8 / 39.2（与 Pi 4 同边，位置略移）
    //   · right：网口 10.2（移到靠 USB-C 角）、USB 3.0 叠层 29.05、USB 2.0 叠层 47.0
    //   · 无 3.5mm 音频口；microSD / 电源键在 left 边（本工具只切接口带，未含）
    rpi5: {
        board_w: 85, board_h: 56, board_t: 1.5,
        mount_pitch_x: 58, mount_pitch_y: 49, mount_inset: 3.5, mount_dia: 2.7,
        ports: {
            front: [["usbc", 11.2], ["hdmi", 25.8], ["hdmi", 39.2]],
            right: [["eth", 10.2], ["usb_stack", 29.05], ["usb_stack", 47.0]],
        },
        cav_z: 27.0,
    },
    // v2.5.0：Raspberry Pi Zero 2 W —— 65×30 小板（板厚 1.6，官方 STEP 实测；机械图 RP-008358-DS 的 65 / 30 / 58 / 23 / 3.5 / 12.4 / 41.4 / 54 全部对上）：
    //   · 三个外部接口都在同一条长边（front，y=0）：mini HDMI 12.4、micro USB 41.4（数据 OTG）、micro USB 54.0（PWR）
    //   · 另一条长边是 40-pin GPIO（未开孔）；microSD 槽在 +x 短边、CSI 排线座在 −x 短边（本工具只切接口带，未含）
    //   · 接口带 [6.4, 13.0]（want = 1.6 + max_h 4.0 + 1.0）；cav_z 16.0 → 卡扣窗口带 14.8–17.4 在接口带上方
    //   · 外形 70.8×35.8×18.4；mini_hdmi 12.0×4.0 / micro_usb 8.8×3.2（STEP 实测口宽 11.2 / 8.0，板上高度 3.45 / 2.7，各留余量）
    zero2w: {
        board_w: 65, board_h: 30, board_t: 1.6,
        mount_pitch_x: 58, mount_pitch_y: 23, mount_inset: 3.5, mount_dia: 2.7,
        ports: {
            front: [["mini_hdmi", 12.4], ["micro_usb", 41.4], ["micro_usb", 54.0]],
        },
        cav_z: 16.0,
    },
};

// fc_enclosure 回执格式化：五关判据逐行渲染（✓/✗ + 关键数字）。
function formatEnclosure(info) {
    const a = asRecord(info);
    const lines = [];
    const allPass = a.all_pass === true;
    lines.push((allPass ? '✓ ' : '⚠ ') + 'fc_enclosure · ' + String(a.doc ?? '?') + ' · closure=' + String(a.closure ?? '?'));
    const b = asRecord(a.base);
    const l = asRecord(a.lid);
    if (b.volume !== undefined)
        lines.push('  ' + String(b.name ?? 'Base') + ': vol=' + String(b.volume) + ' mm³ · faces=' + String(b.faces ?? '?') + ' · solids=' + String(b.solids ?? '?'));
    if (l.volume !== undefined)
        lines.push('  ' + String(l.name ?? 'Lid') + ': vol=' + String(l.volume) + ' mm³ · faces=' + String(l.faces ?? '?') + ' · solids=' + String(l.solids ?? '?'));
    const dims = asRecord(a.dims);
    if (Array.isArray(dims.out))
        lines.push('  外形: ' + dims.out.join(' × ') + ' mm · 内腔: ' + (Array.isArray(dims.cav) ? dims.cav.join(' × ') : '?') + ' mm');
    if (Array.isArray(dims.port_band))
        lines.push('  接口带: z ' + String(dims.port_band[0]) + ' – ' + String(dims.port_band[1]) + ' mm');
    const style = asRecord(dims.style);
    if (style.corner_radius !== undefined || style.seam_chamfer !== undefined)
        lines.push('  造型: 外圆角 R' + String(style.corner_radius ?? '?') + ' mm · 接缝倒角 ' + String(style.seam_chamfer ?? '?') +
            ' mm · 接口圆角 R' + String(style.port_fillet ?? '?') + ' / 外口倒角 ' + String(style.port_chamfer ?? '?') + ' mm');
    if (Array.isArray(style.snap_sides)) {
        const notch = style.finger_notch && typeof style.finger_notch === 'object' ? style.finger_notch : null;
        lines.push('  卡扣: ' + (style.snap_sides.length ? style.snap_sides.join(' / ') : '无') + ' · 指槽: ' +
            (notch && notch.side ? String(notch.side) + ' ' + String(notch.width) + ' × ' + String(notch.height) + ' mm' : '无'));
    }
    const crit = asRecord(a.criteria);
    for (const k of ['fit', 'holes', 'snap', 'press', 'audit', 'mesh']) {
        const c = asRecord(crit[k]);
        if (!c || c.pass === undefined)
            continue;
        let s = '  ' + (c.pass === true ? '✓ ' : '✗ ') + k + ':';
        if (k === 'fit') {
            s += ' 每边间隙 ' + (Array.isArray(c.clearance_per_side)
                ? c.clearance_per_side.map((v) => (v === null || v === undefined ? '?' : String(v))).join(' / ')
                : '?') + ' mm';
            if (c.interference_mm3 !== undefined)
                s += ' · 板-底盒干涉 ' + String(c.interference_mm3) + ' mm³';
            if (c.z_clearance_mm !== undefined)
                s += ' · z 净空 ' + String(c.z_clearance_mm) + ' mm';
        }
        else if (k === 'holes') {
            const m = asRecord(c.measured);
            s += ' 实测孔数 ' + String(m.n ?? '?') + ' · 孔距 ' + String(m.pitch_x ?? '?') + ' × ' + String(m.pitch_y ?? '?') +
                '（期望 ' + (Array.isArray(c.expected) ? c.expected.join(' × ') : '?') + '）';
        }
        else if (k === 'snap') {
            s += ' 自由抬升 ' + String(c.free_lift_mm ?? '?') + ' mm → ' + String(c.engage_lift_mm ?? '?') +
                ' mm 咬合（重叠 ' + String(c.engage_overlap_mm3 ?? '?') + ' mm³）';
            const ps = asRecord(c.per_side);
            const sn = Object.keys(ps);
            if (sn.length)
                s += ' · 逐边 ' + sn.map((n) => n + (asRecord(ps[n]).engaged === true ? '=咬合' : '=未咬合')).join(' ');
        }
        else if (k === 'press')
            s += ' 闭合重叠 ' + String(c.overlap_mm3 ?? '?') + ' mm³ · 就位=' + String(c.seat_ok ?? '?');
        else if (k === 'audit')
            s += ' Base 有效=' + String(c.base_valid) + ' / Lid 有效=' + String(c.lid_valid);
        else if (k === 'mesh') {
            const mb = asRecord(c.base);
            s += ' Base 水密=' + String(mb.solid) + ' · facets=' + String(mb.facets ?? '?');
        }
        lines.push(s);
    }
    if (a.dry_run === true)
        lines.push('  dry_run: true · 已在临时副本上执行并回滚（原文档未改动）');
    if (a.rolled_back === true)
        lines.push('  事务: 判据未过 → 已回滚，文档没有留下本次新建的对象');
    if (a.note)
        lines.push('  注意: ' + String(a.note));
    lines.push('  判据: ' + (allPass ? '全部通过' : '有未通过项（看上面 ✗）'));
    return lines.join(NL);
}

/**
 * fc_enclosure 的 criteria → (ok, code) 纯函数。execute 与 e2e 共用，避免两边漂移。
 * press 闭合失败（重叠 / 未就位）归入 ENCLOSURE_FIT_FAILED（属于配合/闭合失败）。
 */
export function enclosureVerdict(info) {
    const a = asRecord(info);
    const crit = asRecord(a.criteria);
    if (asRecord(crit.fit).pass === false || asRecord(crit.holes).pass === false)
        return { ok: false, code: 'ENCLOSURE_FIT_FAILED' };
    if (asRecord(crit.snap).pass === false)
        return { ok: false, code: 'SNAP_NOT_ENGAGED' };
    if (asRecord(crit.press).pass === false)
        return { ok: false, code: 'ENCLOSURE_FIT_FAILED' };
    if (asRecord(crit.audit).pass === false)
        return { ok: false, code: 'ENCLOSURE_AUDIT_FAILED' };
    if (asRecord(crit.mesh).pass === false)
        return { ok: false, code: 'ENCLOSURE_MESH_FAILED' };
    if (a.all_pass !== true)
        return { ok: false, code: 'ENCLOSURE_FAILED' };
    return { ok: true, code: 'ENCLOSURE_PASS' };
}

export function createToolSpecs(ctx, config) {
    const cfg = config && typeof config === 'object' ? config : {};
    const host = String(cfg.rpcHost || '127.0.0.1');
    const port = Number(cfg.rpcPort) > 0 ? Number(cfg.rpcPort) : 9875;
    const pythonCfg = String(cfg.python || '');
    const exportsDirCfg = String(cfg.exportsDir || '');
    const freecadExeCfg = String(cfg.freecadExe || '');
    // v2.9.0：无头通道——freecadcmd.exe 覆盖路径（不配则从 freecadExe 同目录 / 安装目录扫描推导）。
    const freecadCmdCfg = String(cfg.freecadCmdExe || '');
    // 测试接缝：cfg.rpcImpl 可注入假的 RPC（host 测试验证 timeout 透传 / still_running 回执，不依赖 FreeCAD）。
    const rpcImpl = typeof cfg.rpcImpl === 'function' ? cfg.rpcImpl : null;
    const rpc = (method, args, timeoutMs) =>
        rpcImpl
            ? rpcImpl(method, args, timeoutMs)
            : rpcCall(method, args, { host, port, python: pythonCfg || undefined, timeoutMs });
    // v2.9.0 测试接缝：cfg.headlessImpl 可注入假的无头运行（host 测试验证回执格式化 / 参数校验，不真跑 freecadcmd）。
    const headlessImpl = typeof cfg.headlessImpl === 'function' ? cfg.headlessImpl : null;
    const runHeadless = (o) => (headlessImpl ? headlessImpl(o) : headlessRun(o));
    const downHint =
        '确认 FreeCAD 正在运行、且 FreeCADMCP addon 的 RPC 在 ' + host + ':' + String(port) +
        ' 监听。没运行就启动 FreeCAD（addon 已配置 auto_start_rpc 会自动起服务）；' +
        '先用 fc_health 看具体诊断。';

    // fc_rt_see 帧去重：按 doc/view/focus 分别记住上一次截图的 hash（同画面不重复附附件；force=true 强制）
    const lastSeeHashes = new Map();
    // 出口门 + 异常兜底：每个工具 execute 统一经 guardToolExecute 包装
    // （losslessSanitize 消毒；抛异常折成可读回执）。
    // defineTool/register 的注册与隔离在 index.js 的 apply 里完成。

    const specs = [];
    const reg = (key, spec) => {
        specs.push({ key, spec: { ...spec, execute: guardToolExecute(key, spec.execute) } });
    };

    // ─────────────────────────── 1) fc_health ───────────────────────────
    reg('fc-health', {
        name: 'fc_health',
        description:
            '【FreeCAD 健康检查】一次调用回答：RPC 通不通（127.0.0.1:9875）、addon/协议版本、' +
            'GUI dispatch 状态、持久 daemon 状态、FEM 工具链（ccx/gmsh）、零件库、execute_code 超时上限、本机 Python 路径。' +
            '并输出**能力矩阵**：rpc / gui_dispatch / sync_exec / async_jobs / viewport / fem / parts / launch / headless / export / access 的状态（ok / degraded / unavailable / unknown）与每工具可用性；' +
            '缺失时给 detail + fix，显式报告不支持，而不是跑一半才失败。' +
            '所有 fc_* 工具报错时先跑它定位是哪一层断了（FreeCAD 没开 / addon 没起 / Python 找不到）。',
        parameters: {},
        output: { schema: ANY_SCHEMA, render: renderOne },
        isConcurrencySafe: () => true,
        timeoutMs: T.health,
        async execute() {
            const py = pythonCfg || findPython();
            const toolNames = specs.map((s) => s.spec.name);
            const addonDirProbe = detectAddonDir();
            const launchProbe = { exe: findFreeCADExe(freecadExeCfg), addonDir: addonDirProbe,
                addonLegacy: isLegacyAddonDir(addonDirProbe) };
            // v2.9.0：无头通道探测（只 existsSync 不 spawn——诊断不等 ~2s 的进程拉起）。
            const headlessProbe = probeFreecadCmd({ configured: freecadCmdCfg, freecadExeHit: launchProbe.exe });
            const ping = await rpc('ping', [], 8000);
            if (!ping.ok) {
                const capabilities = buildCapabilityMatrix({
                    rpcOk: false,
                    rpcError: String(ping.error),
                    status: null,
                    fem: null,
                    parts: null,
                    launch: launchProbe,
                    headless: headlessProbe,
                    toolNames,
                });
                return {
                    text:
                        '✗ FreeCAD RPC 不可达（' + host + ':' + String(port) + '）— ' + String(ping.error) + NL +
                        'Python: ' + py + NL +
                        '修法: ' + downHint + NL +
                        formatCapabilityMatrix(capabilities),
                    capabilities,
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
            const parts = { ok: false, count: 0, error: null };
            const pl = await rpc('get_parts_list', [], 8000);
            if (pl.ok && Array.isArray(pl.result)) {
                parts.ok = true;
                parts.count = pl.result.length;
                partsLine = pl.result.length > 0
                    ? '零件库: ' + String(pl.result.length) + ' 个零件'
                    : '零件库: 已装但空（无 .FCStd）';
            }
            else {
                parts.error = String(pl.error ?? 'get_parts_list 失败');
                partsLine = '零件库: 未安装或不可用';
            }

            // FEM 工具链（GUI 探测，best-effort，5s 超时——不拖垮主通道诊断）
            let femLine = 'FEM 工具链: 探测跳过';
            let fem = { probed: false };
            const probe = await rpc('execute_code', [femProbeScript(), null, false], 5000);
            if (probe.ok) {
                const pRes = asRecord(probe.result);
                const pTxt = String(pRes.message ?? '') + NL + String(pRes.output ?? '');
                const m = pTxt.match(/FC_FEM_PROBE(\{.*\})/);
                if (m) {
                    try {
                        const info = asRecord(JSON.parse(m[1]));
                        fem = { probed: true, ccx: info.ccx ?? null, gmsh: info.gmsh ?? null };
                        femLine = 'FEM 工具链: ccx=' + String(info.ccx ?? '未找到') +
                            ' · gmsh=' + String(info.gmsh ?? '未找到');
                    }
                    catch {
                        fem = { probed: false, error: '探测输出解析失败' };
                        femLine = 'FEM 工具链: 探测输出解析失败';
                    }
                }
                else {
                    fem = { probed: false, error: '无探测输出' };
                    femLine = 'FEM 工具链: 无探测输出';
                }
            }
            else {
                fem = { probed: false, error: '探测失败（GUI 忙？）' };
                femLine = 'FEM 工具链: 探测失败（' + String(probe.error).slice(0, 60) + '，GUI 忙？）';
            }

            const capabilities = buildCapabilityMatrix({
                rpcOk: true,
                rpcError: null,
                status: s,
                fem,
                parts,
                launch: launchProbe,
                headless: headlessProbe,
                toolNames,
            });

            const headlessLine = headlessProbe.found
                ? '✓ 无头通道（freecadcmd）: ' + String(headlessProbe.path) + '（' + String(headlessProbe.source) + '）'
                : '✗ 无头通道（freecadcmd）: 未找到——批处理 / CI 不可用；修法: ' +
                  '设 config.freecadCmdExe 指向 FreeCAD bin 目录下的 freecadcmd.exe（通常与 freecadExe 同目录）';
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
                    'Python: ' + py + NL +
                    headlessLine + NL +
                    formatCapabilityMatrix(capabilities),
                capabilities,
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
            ? Math.min(HOST_MAX, Math.max(10000, (timeoutArg + 15) * 1000))
            : DO_RPC_TIMEOUT;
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
        isConcurrencySafe: () => false,
        timeoutMs: T.see,
        async execute(args, exec) {
            void exec;
            const view = String(args.view_name || 'Isometric');
            const w = args.width === undefined || args.width === null ? null : Math.max(120, Math.min(2048, Number(args.width)));
            const h = args.height === undefined || args.height === null ? null : Math.max(120, Math.min(2048, Number(args.height)));
            const focus = args.focus_object ? String(args.focus_object) : null;
            const doc = args.doc_name ? String(args.doc_name) : null;
            const r = await rpc('get_active_screenshot', [view, w, h, focus, doc], SEE_RPC_TIMEOUT);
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
                    const r2 = await rpc('get_active_screenshot', [view, w, h, focus, doc], SEE_RPC_TIMEOUT);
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
            const seeKey = (doc || '') + '|' + (focus || '') + '|' + view;
            const unchanged = !force && lastSeeHashes.get(seeKey) === hash;
            lastSeeHashes.set(seeKey, hash);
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
            '【几何体检】遍历所有打开文档里带 Shape 的对象（忽略草图 / 基准 / Origin 辅助对象），报告：isValid / 实体数 / 体积 mm³ / 面积 mm² / 包围盒 / 面数，' +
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
            '【导出交付】把文档（或指定对象）导出为 glb / step / stl / 3mf / iges / brep，回执含绝对路径 + bytes + md5，并**默认重开文件做回读校验**：exists / bytes / valid / solids / faces / volume / bbox，' +
            '与导出前源对象的体积 / 包围盒比对（step / brep 严格；stl / 3mf 允许网格近似；glb 为展示网格、iges 为曲面制，不校验实体体积）。校验失败返回 ok=false + EXPORT_VERIFY_FAILED。' +
            'step / iges / brep 走 Part.export（工程交付/CAM/曲面交换），glb 走 ImportGui.export（渲染/网页），stl 走网格化导出（3D 打印，linear/angular_deflection 控精度），3mf 走 Mesh.export（现代打印格式）。' +
            'objects 不传 = 导出文档里全部带 Shape 的对象。path 不传 = 落到默认导出目录（config.exportsDir 或 文档/freecad-exports）。' +
            '大装配导出慢：显式给 timeout。verify=false 可跳过回读（只算 bytes/md5，不推荐交付）。导出前建议先 fc_audit。',
        parameters: {
            format: { type: 'string', description: 'glb | step | stl | 3mf | iges | brep（默认 glb）' },
            doc_name: { type: 'string', description: '文档名（默认活动文档）' },
            objects: { type: 'string', description: '逗号分隔的对象名（默认全部带 Shape 的对象）' },
            path: { type: 'string', description: '输出文件绝对路径（默认自动命名）' },
            timeout: { type: 'number', description: 'GUI 线程超时（秒），大装配建议 120–300' },
            linear_deflection: { type: 'number', description: 'STL 网格线性偏差（mm），越小越细，默认 0.1；仅影响 stl' },
            angular_deflection: { type: 'number', description: 'STL 网格角度偏差（弧度），越小越细，默认 0.5；仅影响 stl' },
            verify: { type: 'boolean', description: 'true（默认）= 导出后重开文件回读校验；false = 跳过（只报 bytes/md5，不推荐交付）' },
        },
        output: { schema: ANY_SCHEMA, render: renderOne },
        isConcurrencySafe: () => false,
        timeoutMs: T.export,
        async execute(args) {
            const fmtRaw = String(args.format ?? 'glb').toLowerCase();
            if (!['glb', 'step', 'stl', '3mf', 'iges', 'brep'].includes(fmtRaw))
                return { text: '✗ format 只支持 glb / step / stl / 3mf / iges / brep（收到 ' + fmtRaw + '）' };
            // path 后缀一致性：format=step 却给 .glb 会把 STEP 内容写进 .glb 且不报错——提前拦下。
            const wantExts = fmtRaw === 'step' ? ['.step', '.stp']
                : fmtRaw === 'iges' ? ['.iges', '.igs']
                : ['.' + fmtRaw];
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
            ? Math.min(HOST_MAX, Math.max(20000, (timeoutArg + 15) * 1000))
            : EXPORT_RPC_TIMEOUT;
            const py = exportScript({
                fmt: fmtRaw,
                docName,
                objNames,
                outPath,
                baseDir: exportsDirCfg || '',
                linearDeflection: args.linear_deflection,
                angularDeflection: args.angular_deflection,
                verify: args.verify !== false,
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
                const text = formatExportResult(info);
                if (info.verify && info.verify.ok === false)
                    return { text, ok: false, code: 'EXPORT_VERIFY_FAILED', verify: info.verify };
                return { text, verify: info.verify };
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
            '【FreeCAD 对象详情】返回对象序列化：Name / Label / TypeId / Properties（全部属性及当前值）/ Placement / Shape（体积、面积、包围盒等）/ ViewObject。' +
            '编辑前读当前值、建模后核对尺寸都用它。只读。' +
            '超长时自动降级为摘要（不截坏 JSON）；可用 properties 逗号分隔筛选属性，或 summary=true 强制摘要。',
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
                return { text: '✗ doc_name / obj_name 必填。' };
            const r = await rpc('get_object', [docName, objName], T.obj);
            if (!r.ok)
                return { text: '✗ get_object 失败：' + String(r.error) + NL +
                    '修法: 确认 doc_name / obj_name 存在（fc_scene_info 列对象）；' + downHint };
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
            return { text };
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
            '注意：当前文档的未保存改动随关闭丢弃——安全快照已把它们存盘，需要时可再恢复。' +
            '安全快照失败时默认中止恢复、不关闭当前文档；如确认无需安全快照可传 force=true。',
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
                return { text: '✗ snapshot_path 必填（fc_snapshot 返回的 path）。' };
            const docName = args.doc_name ? String(args.doc_name) : null;
            const py = restoreScript({ snapPath, docName, baseDir: '', force: args.force === true });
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
                ? Math.min(HOST_MAX, Math.max(30000, (timeoutArg + 15) * 1000))
                : FEM_RPC_TIMEOUT;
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
            '重载前自动做 pre_reload 安全快照（saveCopy）；快照失败则中止重载、不关闭文档（可传 force=true 跳过）。' +
            '未存盘文档（盘上无文件）无法重载。写操作（会关闭当前文档）。',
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
                return { text: '✗ doc_name 必填。' };
            const force = args.force === true;
            let safetyPath = null;
            if (!force) {
                const sp = reloadSafetyScript({ docName, baseDir: '' });
                const sr = await rpc('execute_code', [sp, null, false], 30000);
                if (!sr.ok)
                    return { text: '✗ pre_reload 安全快照调用失败，已中止重载（未关闭文档）：' + String(sr.error) + NL + '修法: ' + downHint };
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
                        return { text: '✗ pre_reload 安全快照回执解析失败，已中止重载（未关闭文档）：' + sfull.slice(0, 300) };
                    }
                }
                else if (seIdx >= 0) {
                    return {
                        text: '✗ pre_reload 安全快照失败，已中止重载（未关闭文档）：' +
                            sfull.slice(seIdx + 'FC_RELOADSAFE_ERR'.length).split(NL)[0] + NL +
                            '如确认无未保存改动，可传 force=true 跳过安全快照。',
                    };
                }
                else {
                    return { text: '✗ pre_reload 安全快照没有产出回执，已中止重载（未关闭文档）：' + sfull.slice(0, 300) };
                }
            }
            const r = await rpc('reload_document', [docName], RELOAD_RPC_TIMEOUT);
            if (!r.ok)
                return {
                    text: '✗ reload_document 调用失败：' + String(r.error) + NL + '修法: ' + downHint +
                        (safetyPath ? NL + '安全快照（重载前）: ' + safetyPath : ''),
                };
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
                        (safetyPath ? '安全快照（重载前）: ' + safetyPath + NL : '') +
                        '后续 fc_rt_do / fc_obj_* / fc_audit 都用 ' + newName + '。' + healLine,
                };
            }
            return {
                text: '✗ 重载失败: ' + String(res.error ?? '?') + NL + 'mutation: ' + String(res.mutation_outcome ?? '?') +
                    (safetyPath ? NL + '安全快照（重载前）: ' + safetyPath : ''),
            };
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

    // ─────────────────────────── 26) fc_audit_mesh ───────────────────────────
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

    // ─────────────────────────── 27) fc_mesh_repair ───────────────────────────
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

    // ─────────────────────────── 28) fc_sketch ───────────────────────────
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
                return { text: '✗ fc_sketch 调用失败：' + String(r.error) + NL + '修法: ' + downHint };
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

    // ─────────────────────────── 29) fc_spreadsheet ───────────────────────────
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
            dry_run: { type: 'boolean', description: 'true = 预检：在事务里执行并立刻回滚（不写入文档）；用于先验证单元格 / 公式 / 绑定' },
            timeout: { type: 'number', description: 'GUI 线程超时（秒），默认 300，上限 1800；重活调大' },
        },
        output: { schema: ANY_SCHEMA, render: renderOne },
        isConcurrencySafe: () => false,
        timeoutMs: T.model,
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
            const tm = resolveExecTimeout(args.timeout);
            if (tm.error)
                return invalidArgs(tm.error);
            const py = spreadsheetScript({
                action,
                docName: args.doc_name ? String(args.doc_name) : null,
                sheetName: args.sheet ? String(args.sheet) : null,
                cells: cells.value,
                object: args.object ? String(args.object) : null,
                property: args.property ? String(args.property) : null,
                expression: args.expression ?? null,
                alias: args.alias ? String(args.alias) : null,
                dryRun: args.dry_run === true,
            });
            const r = await rpc('execute_code', [py, tm.seconds, false], tm.rpcMs);
            if (!r.ok)
                return { text: '✗ fc_spreadsheet 调用失败：' + String(r.error) + NL + '修法: ' + downHint };
            const res = asRecord(r.result);
            const still = stillRunningResult('fc_spreadsheet', res);
            if (still)
                return still;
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

    // ─────────────────────────── 30) fc_partdesign ───────────────────────────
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
            'pattern: pattern_kind=linear（默认）→ originals（[特征名…]）+ spacing（相邻副本间距 mm）+ occurrences（默认 2）+ direction（方向轴对象名，如 X_Axis；不给 = Body 的 X 轴）。' +
            'pattern_kind=polar → PolarPattern 圆周阵列（法兰螺栓孔等）：originals + angle（总角度 deg，默认 360，范围 (0, 360]）+ occurrences（默认 2）+ direction（轴对象名，不给 = Body 的 Z_Axis）；' +
            'FreeCAD 26.3 实测：Angle=360 时按 occurrences 均布（避免首尾重叠），部分角度按 Angle/(occurrences-1) 含两端点。' +
            '失败自动事务回滚（openTransaction → abortTransaction，无残留）。回执：valid / solids / volume / area / bbox / tip / group / feature。写操作。',
        parameters: {
            action: { type: 'string', description: 'create_body | add_feature | status（默认 status）' },
            doc_name: { type: 'string', description: '文档名（默认活动文档）' },
            body: { type: 'string', description: 'PartDesign::Body 名（create_body 时 = 新建名字，默认 Body；其余不给 = 文档里唯一的 Body）' },
            feature: { type: 'string', description: 'add_feature：pad | pocket | fillet | chamfer | pattern' },
            pattern_kind: { type: 'string', description: 'pattern：linear（默认，LinearPattern 线性阵列）| polar（PolarPattern 圆周阵列）' },
            feature_name: { type: 'string', description: '特征对象名（默认自动：Pad / Pocket / Fillet001 …）' },
            profile: { type: 'string', description: 'pad / pocket：草图对象名（必填）' },
            length: { type: 'number', description: 'pad / pocket：拉伸 / 切除深度 mm（pocket type=Length 时必填）' },
            type: { type: 'string', description: 'pocket：Length（默认）| ThroughAll | UpToFace | UpToFirst' },
            reversed: { type: 'boolean', description: 'pad / pocket / pattern：方向反转' },
            midplane: { type: 'boolean', description: 'pad / pocket：中面' },
            base: { type: 'json', description: 'fillet / chamfer：[特征名, [边名…]]，如 ["Pocket",["Edge1","Edge3"]]；不给 = UseAllEdges' },
            radius: { type: 'number', description: 'fillet：半径 mm' },
            size: { type: 'number', description: 'chamfer：倒角尺寸 mm' },
            angle: { type: 'number', description: 'chamfer：角度（度，可选）；pattern_kind=polar：总角度（度，默认 360，范围 (0, 360]）' },
            originals: { type: 'json', description: 'pattern：要阵列的特征名数组，如 ["Pocket"]' },
            direction: { type: 'string', description: 'pattern：轴对象名（linear 默认 Body 的 X_Axis；polar 默认 Body 的 Z_Axis）' },
            spacing: { type: 'number', description: 'pattern（linear）：相邻副本间距 mm（polar 不需要）' },
            occurrences: { type: 'number', description: 'pattern：个数（默认 2）' },
            dry_run: { type: 'boolean', description: 'true = 预检：在事务里执行并立刻回滚（不写入文档）；用于先验证特征能否成功计算' },
            timeout: { type: 'number', description: 'GUI 线程超时（秒），默认 300，上限 1800；重活调大' },
        },
        output: { schema: ANY_SCHEMA, render: renderOne },
        isConcurrencySafe: () => false,
        timeoutMs: T.model,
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
                    const kind = String(args.pattern_kind ?? 'linear').toLowerCase();
                    if (!['linear', 'polar'].includes(kind))
                        return { text: '✗ pattern_kind 只支持 linear / polar（收到 ' + kind + '）。' };
                    if (kind === 'linear' && (args.spacing === undefined || args.spacing === null))
                        return { text: '✗ linear pattern 需要 spacing（间距 mm）。' };
                    if (kind === 'polar' && args.angle !== undefined && args.angle !== null) {
                        const ang = Number(args.angle);
                        if (!Number.isFinite(ang) || ang <= 0 || ang > 360)
                            return { text: '✗ polar pattern 的 angle 须在 (0, 360] 度（收到 ' + String(args.angle) + '）。' };
                    }
                }
            }
            const tm = resolveExecTimeout(args.timeout);
            if (tm.error)
                return invalidArgs(tm.error);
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
                patternKind: args.pattern_kind ? String(args.pattern_kind).toLowerCase() : 'linear',
                dryRun: args.dry_run === true,
            });
            const r = await rpc('execute_code', [py, tm.seconds, false], tm.rpcMs);
            if (!r.ok)
                return { text: '✗ fc_partdesign 调用失败：' + String(r.error) + NL + '修法: ' + downHint };
            const res = asRecord(r.result);
            const still = stillRunningResult('fc_partdesign', res);
            if (still)
                return still;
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

    // ─────────────────────────── 31) fc_measure ───────────────────────────
    reg('fc-measure', {
        name: 'fc_measure',
        description:
            '【测量 / 干涉检查】只读，不修改模型。action: distance（两点/两对象最短距离，a + b）| ' +
            'angle（两边/两面夹角，a + b，需子元素，返回 0–180° 与锐角）| ' +
            'diameter（圆边 / 圆弧 / 圆柱面直径，a；整对象会扫描所有圆边与圆柱面并去重）| ' +
            'interference（a + b，或 objects 数组两两检查；返回重叠体积与最小距离）。' +
            '引用写法：对象名，或 Object.Face1 / Object.Edge2 / Object.Vertex3（也接受 Object:Face1）。' +
            'interference 的 tolerance 是重叠体积阈值 mm³（默认 1e-6）；检测到重叠返回 ok=false + INTERFERENCE_FOUND。' +
            '大装配 / 多对干涉可传 timeout（秒，默认 300，上限 1800）放宽 GUI 线程超时——' +
            '45 对齿轮干涉实测约 121s；不传用默认 300s。' +
            'distance 为 0 表示接触或重叠；angle 的法向夹角 180° 表示两面反向（acute_deg=0）。',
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
                return { text: '✗ 不认识的 action: ' + action + '（distance | angle | diameter | interference）' };
            const objects = parseJsonList(args.objects, 'objects');
            if (objects.err)
                return { text: objects.err };
            if ((action === 'distance' || action === 'angle') && (!args.a || !args.b))
                return { text: '✗ ' + action + ' 需要 a 和 b（对象名或 Object.Face1 / Object.Edge2 / Object.Vertex3）' };
            if (action === 'diameter' && !args.a)
                return { text: '✗ diameter 需要 a（对象名或 Object.Edge1 / Object.Face1）' };
            if (action === 'interference' && !(args.a && args.b) && objects.value.length < 2)
                return { text: '✗ interference 需要 a + b，或 objects 数组（至少 2 个对象）' };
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
                return { text: '✗ fc_measure 调用失败：' + String(r.error) + NL + '修法: ' + downHint };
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
                    return { text: '✗ fc_measure 回执解析失败：' + (e instanceof Error ? e.message : String(e)) };
                }
                const text = formatMeasureResult(info);
                if (action === 'interference') {
                    if (info.interferes === true)
                        return { text, ok: false, code: 'INTERFERENCE_FOUND', result: info };
                    if (Number(info.errors ?? 0) > 0)
                        return { text, ok: false, code: 'MEASURE_FAILED', result: info };
                }
                return { text, result: info };
            }
            const eIdx = fullText.indexOf('FC_MEASURE_ERR');
            if (eIdx >= 0)
                return { text: '✗ ' + fullText.slice(eIdx + 'FC_MEASURE_ERR'.length).split(NL)[0] };
            return { text: '✗ fc_measure 没有产出回执（exec 可能报错）：' + String(res.error ?? fullText).slice(0, 600) };
        },
    });

    // ─────────────────────────── 32) fc_launch ───────────────────────────
    reg('fc-launch', {
        name: 'fc_launch',
        description:
            '【FreeCAD 启动诊断 / 拉起】回答「FreeCAD 到底开没开、addon RPC 通不通」，并可在显式要求下拉起 FreeCAD。' +
            '默认（launch 不传 / false）只诊断、绝不 spawn：探 host:port → 通就 ping addon 确认就绪；' +
            '不通就报告 FreeCAD.exe 探测结果（config.freecadExe 或 Program Files 扫描）+ addon 安装情况。' +
            'launch=true 才真正拉起：detached spawn FreeCAD.exe，轮询端口 + ping 直到 addon 就绪（wait 秒，默认 60，上限 150）。' +
            '⚠ spawn 成功 ≠ 端口会开：addon 没装 / auto_start_rpc 没开时端口永远不开——回执会区分「就绪 / 端口开但 addon 不应答 / 端口没开」。' +
            '拉起的进程不受插件管理（插件卸载不 kill），要停用 taskkill /PID。诊断只读安全；拉起会抢前台焦点。',
        parameters: {
            launch: { type: 'boolean', description: 'true = 实际启动 FreeCAD（默认 false = 只诊断，绝不 spawn）' },
            wait: { type: 'number', description: 'launch=true 时等待 addon RPC 就绪的最长秒数（默认 60，上限 150）' },
        },
        output: { schema: ANY_SCHEMA, render: renderOne },
        isConcurrencySafe: () => false,
        timeoutMs: T.fcLaunch,
        async execute(args) {
            const wantLaunch = args.launch === true;
            const waitSec = Math.min(150, Math.max(5, Number(args.wait) || 60));
            // 1) 探端口：通 → ping addon 确认就绪；不通 → 诊断 exe / addon。
            const portOpen = await probePort(host, port, 1500);
            if (portOpen) {
                const ping = await rpc('ping', [], 8000);
                if (ping.ok) {
                    // best-effort 版本信息（拿不到也不影响就绪结论）。
                    let addonVersion = null;
                    let protocol = null;
                    const st = await rpc('get_rpc_status', [], 6000);
                    if (st.ok) {
                        const s = asRecord(st.result);
                        addonVersion = s.addon_version ?? null;
                        protocol = s.protocol_version ?? null;
                    }
                    return { text: formatLaunchReport({ state: 'ready', host, port, addonVersion, protocol }) };
                }
                return { text: formatLaunchReport({ state: 'port_open_addon_silent', host, port, pingError: ping.error }) };
            }
            // 2) 端口没开 → 诊断 FreeCAD.exe / addon 安装情况。
            const exe = findFreeCADExe(freecadExeCfg);
            const addonDir = detectAddonDir();
            if (!wantLaunch) {
                return { text: formatLaunchReport({ state: 'not_running', host, port, exe, addonDir }) };
            }
            // 3) 显式拉起：exe 找不到就不盲目 spawn。
            if (!exe) {
                return { text: formatLaunchReport({ state: 'exe_not_found', host, port, addonDir }) };
            }
            const pid = spawnFreeCAD(exe.path);
            if (pid === null) {
                return { text: formatLaunchReport({ state: 'spawn_failed', host, port, exe }) };
            }
            const res = await waitForAddonReady(host, port, waitSec * 1000, () => rpc('ping', [], 5000));
            if (res.state === 'ready') {
                return { text: formatLaunchReport({ state: 'launched_ready', host, port, exe, pid, waitSec }) };
            }
            if (res.state === 'port_open_addon_silent') {
                return { text: formatLaunchReport({ state: 'launched_port_silent', host, port, exe, pid, waitSec }) };
            }
            return { text: formatLaunchReport({ state: 'launched_no_port', host, port, exe, pid, waitSec }) };
        },
    });

    // ─────────────────────────── 33) fc_assembly ───────────────────────────
    reg('fc-assembly', {
        name: 'fc_assembly',
        description:
            '【原生装配 Assembly】建装配体 + 加零件 + 关节约束 + 求解 + 驱动（FreeCAD 自带 Assembly 工作台 / Ondsel 求解器）。' +
            'action: create（新建 Assembly::AssemblyObject + JointGroup；assembly=名字，默认 Assembly）| ' +
            'add_part（把已有对象加进装配：source=对象名；link=true → 建 App::Link 引用（可多实例），默认 false → 移入装配；' +
            'part=链接名；placement={"position":[x,y,z],"axis":[x,y,z],"angle":deg}）| ' +
            'ground（把零件固定到地面：part1=零件对象名，joint=Ground 对象名（默认 Ground_<part>）——没有 ground 时 solve 返回 0 但机构不会动）| ' +
            'add_joint（joint=关节名；type=Fixed|Revolute|Cylindrical|Slider|Ball|Distance|Parallel|Perpendicular|Angle；' +
            'part1/part2=两个零件对象名；point1/point2=JCS 原点（零件局部坐标，默认 [0,0,0]）；axis1/axis2=JCS 的 Z 轴方向（局部，默认 [0,0,1]）——' +
            '这就是转轴 / 滑动轴；x_axis1/x_axis2=JCS 的 X 方向（定 roll，Fixed 用）；' +
            'ref1/ref2=子元素名（如 "Face6" 或 "Face6,Vertex7"；默认 Face1）——Detach + 显式 JCS 下引用只是锚点，几何由 Placement 决定；' +
            'value=Distance(mm)/Angle(deg) 的值）| ' +
            '⚠ 求解器支持实测（FreeCAD 26.3）：Parallel 为 experimental——强制力依赖初始位形（两 JCS 恰垂直且共轴时不收敛：返回 0 但不挪零件；' +
            '请用一般初始位形如 45°，或改用 Fixed / Revolute 替代）；Perpendicular 无法处理两 JCS 平行的初始位形（JointObject.preventParallel 记载的限制），请用非平行初始位形。' +
            'solve（重算 + assembly.solve() → 返回码）| status（零件 + 关节清单，只读）| ' +
            'drive（joint + value：Revolute=角度 deg / Slider=距离 mm；把关节临时改 Fixed + 绕/沿 JCS 自身 Z 转/移 → solve；可反复 drive）| ' +
            'release（还原被 drive 的关节）| suppress（joint + suppressed=true/false）| delete（删关节）| ' +
            'explode（moves=[{"part":"Crank","offset":[0,0,20]}]：先 Suppress 全部关节再挪零件，做爆炸图）| ' +
            'resume（取消全部 Suppressed → solve）| dry_run=true：在临时文档副本上执行后回滚（原文档不动）。' +
            'solve 返回码: 0 成功 · -1 求解器错误 · -2 冗余约束 · -3 冲突 · -4 过约束 · -5 畸形 · -6 没有固定件（用 fc_rt_do 给一个零件加 GroundedJoint）。' +
            '回执: solve + components（pos/yaw/grounded/volume）+ joints（type/suppressed/driven/value/ref）。' +
            '⚠ 重开文档后 FreeCAD 26.3 的关节 ViewObject.Proxy 会坏（int）→ 关节 Invalid 被求解器忽略、solve 返回 0 却不动；工具会自动 heal（置 None）并继续。',
        parameters: {
            action: { type: 'string', description: 'create | add_part | ground | add_joint | solve | status | drive | release | suppress | delete | explode | resume' },
            doc_name: { type: 'string', description: '文档名（默认活动文档）' },
            assembly: { type: 'string', description: '装配对象名（默认：文档里唯一的 Assembly::AssemblyObject；create 时=新建名字，默认 Assembly）' },
            joints: { type: 'string', description: 'create：JointGroup 名字（默认 Joints）' },
            source: { type: 'string', description: 'add_part：要加进装配的已有对象名' },
            part: { type: 'string', description: 'add_part + link=true：新建链接名（默认 Link_<source>）' },
            link: { type: 'boolean', description: 'add_part：true = 建 App::Link 引用（可多实例）；默认 false = 把 source 移入装配' },
            placement: { type: 'json', description: 'add_part：{"position":[x,y,z],"axis":[x,y,z],"angle":deg}（可选，设组件 Placement）' },
            joint: { type: 'string', description: 'add_joint：新关节名；ground：Ground 对象名（默认 Ground_<part>）；drive / release / suppress / delete：目标关节名' },
            type: { type: 'string', description: 'add_joint：Fixed | Revolute | Cylindrical | Slider | Ball | Distance | Parallel | Perpendicular | Angle' },
            part1: { type: 'string', description: 'add_joint：第一个零件对象名（Reference1）；ground：要固定的零件对象名' },
            part2: { type: 'string', description: 'add_joint：第二个零件对象名（Reference2）' },
            ref1: { type: 'string', description: 'add_joint：Reference1 的子元素名，如 "Face6" 或 "Face6,Vertex7"（默认 Face1）' },
            ref2: { type: 'string', description: 'add_joint：Reference2 的子元素名（默认 Face1）' },
            point1: { type: 'json', description: 'add_joint：JCS1 原点 [x,y,z]（part1 局部坐标，默认 [0,0,0]）' },
            point2: { type: 'json', description: 'add_joint：JCS2 原点 [x,y,z]（part2 局部坐标，默认 [0,0,0]）' },
            axis1: { type: 'json', description: 'add_joint：JCS1 的 Z 轴方向 [x,y,z]（局部，默认 [0,0,1]；转轴 / 滑动轴）' },
            axis2: { type: 'json', description: 'add_joint：JCS2 的 Z 轴方向 [x,y,z]（局部，默认 [0,0,1]）' },
            x_axis1: { type: 'json', description: 'add_joint：JCS1 的 X 方向 [x,y,z]（定 roll，Fixed 用）' },
            x_axis2: { type: 'json', description: 'add_joint：JCS2 的 X 方向 [x,y,z]（定 roll，Fixed 用）' },
            value: { type: 'number', description: 'add_joint：Distance(mm)/Angle(deg) 的值；drive：目标值（Revolute=deg / Slider=mm）' },
            suppressed: { type: 'boolean', description: 'add_joint / suppress：是否抑制该关节' },
            moves: { type: 'json', description: 'explode：[{"part":"Crank","offset":[0,0,20]}, ...]' },
            dry_run: { type: 'boolean', description: 'true = 在临时文档副本上执行并回滚（原文档不动）' },
            timeout: { type: 'number', description: 'GUI 线程超时（秒），默认 300，上限 1800' },
        },
        output: { schema: ANY_SCHEMA, render: renderOne },
        isConcurrencySafe: () => false,
        timeoutMs: T.assembly,
        async execute(args) {
            const action = String(args.action ?? 'status').toLowerCase();
            const okActions = ['create', 'add_part', 'ground', 'add_joint', 'solve', 'status', 'drive', 'release', 'suppress', 'delete', 'explode', 'resume'];
            if (!okActions.includes(action))
                return { text: '✗ 不认识的 action: ' + action + '（create | add_part | ground | add_joint | solve | status | drive | release | suppress | delete | explode | resume）' };
            const jointTypes = ['Fixed', 'Revolute', 'Cylindrical', 'Slider', 'Ball', 'Distance', 'Parallel', 'Perpendicular', 'Angle'];
            if (action === 'add_part' && !args.source)
                return { text: '✗ add_part 需要 source（要加进装配的已有对象名）。' };
            if (action === 'ground' && !args.part1)
                return { text: '✗ ground 需要 part1（要固定的零件对象名）。' };
            if (action === 'add_joint') {
                if (!args.joint)
                    return { text: '✗ add_joint 需要 joint（新关节名）。' };
                if (!args.type)
                    return { text: '✗ add_joint 需要 type（' + jointTypes.join(' | ') + '）。' };
                if (!jointTypes.includes(String(args.type)))
                    return { text: '✗ 不支持的关节类型: ' + String(args.type) + '（支持 ' + jointTypes.join(' | ') + '；Gears/Belt/RackPinion/Screw 用 fc_rt_do 兜底）' };
                if (!args.part1 || !args.part2)
                    return { text: '✗ add_joint 需要 part1 和 part2（零件对象名）。' };
                if (args.value !== undefined && args.value !== null && !['Distance', 'Angle'].includes(String(args.type)))
                    return { text: '✗ 关节类型 ' + String(args.type) + ' 不接受 value（只有 Distance / Angle 用）。' };
            }
            if (['drive', 'release', 'suppress', 'delete'].includes(action) && !args.joint)
                return { text: '✗ ' + action + ' 需要 joint（关节对象名）。' };
            if (action === 'drive' && (args.value === undefined || args.value === null || !Number.isFinite(Number(args.value))))
                return { text: '✗ drive 需要 value（数字：Revolute 角度 deg / Slider 距离 mm）。' };
            if (action === 'explode' && (args.moves === undefined || args.moves === null))
                return { text: '✗ explode 需要 moves：JSON 数组 [{"part":"Crank","offset":[0,0,20]}]。' };
            // json 参数既可能是数组 / 对象，也可能是 JSON 字符串——两种都接。
            const jsonVal = (raw, label) => {
                if (raw === undefined || raw === null)
                    return { value: null };
                let v = raw;
                if (typeof v === 'string') {
                    try {
                        v = JSON.parse(v);
                    }
                    catch (e) {
                        return { err: '✗ ' + label + ' 不是合法 JSON：' + (e instanceof Error ? e.message : String(e)) };
                    }
                }
                return { value: v };
            };
            const isVec3 = (v) => Array.isArray(v) && v.length === 3 && v.every((n) => typeof n === 'number' && Number.isFinite(n));
            const vecs = {};
            for (const k of ['point1', 'point2', 'axis1', 'axis2', 'x_axis1', 'x_axis2']) {
                const rv = jsonVal(args[k], k);
                if (rv.err)
                    return { text: rv.err };
                if (rv.value !== null && !isVec3(rv.value))
                    return { text: '✗ ' + k + ' 需要 [x, y, z] 三个数。' };
                vecs[k] = rv.value;
            }
            const pl = jsonVal(args.placement, 'placement');
            if (pl.err)
                return { text: pl.err };
            if (pl.value !== null && (typeof pl.value !== 'object' || Array.isArray(pl.value)))
                return { text: '✗ placement 需要对象：{"position":[x,y,z],"axis":[x,y,z],"angle":deg}' };
            const mv = jsonVal(args.moves, 'moves');
            if (mv.err)
                return { text: mv.err };
            if (mv.value !== null && !Array.isArray(mv.value))
                return { text: '✗ moves 必须是 JSON 数组：[{"part":"Crank","offset":[0,0,20]}]' };
            const tm = resolveMeasureTimeout(args.timeout);
            if (tm.error)
                return invalidArgs(tm.error);
            const py = assemblyScript({
                action,
                docName: args.doc_name ? String(args.doc_name) : null,
                assemblyName: args.assembly ? String(args.assembly) : null,
                jointsName: args.joints ? String(args.joints) : null,
                source: args.source ? String(args.source) : null,
                partName: args.part ? String(args.part) : null,
                link: args.link === true,
                placement: pl.value,
                jointName: args.joint ? String(args.joint) : null,
                jointType: args.type ? String(args.type) : null,
                part1: args.part1 ? String(args.part1) : null,
                part2: args.part2 ? String(args.part2) : null,
                ref1: args.ref1 !== undefined && args.ref1 !== null ? args.ref1 : null,
                ref2: args.ref2 !== undefined && args.ref2 !== null ? args.ref2 : null,
                point1: vecs.point1,
                point2: vecs.point2,
                axis1: vecs.axis1,
                axis2: vecs.axis2,
                xaxis1: vecs.x_axis1,
                xaxis2: vecs.x_axis2,
                value: args.value !== undefined && args.value !== null ? Number(args.value) : null,
                suppressed: typeof args.suppressed === 'boolean' ? args.suppressed : null,
                moves: mv.value,
                dryRun: args.dry_run === true,
            });
            const r = await rpc('execute_code', [py, tm.seconds, false], tm.rpcMs);
            if (!r.ok)
                return { text: '✗ fc_assembly 调用失败：' + String(r.error) + NL + '修法: ' + downHint };
            const res = asRecord(r.result);
            const still = stillRunningResult('fc_assembly', res);
            if (still)
                return still;
            const fullText = String(res.message ?? '') + NL + String(res.output ?? '') + NL + String(res.error ?? '');
            const jIdx = fullText.indexOf('FC_ASSEMBLY_JSON');
            if (jIdx >= 0) {
                let info;
                try {
                    info = asRecord(JSON.parse(fullText.slice(jIdx + 'FC_ASSEMBLY_JSON'.length).split(NL)[0]));
                }
                catch (e) {
                    return { text: '✗ fc_assembly 回执解析失败：' + (e instanceof Error ? e.message : String(e)) };
                }
                const text = formatAssemblyInfo(info);
                if (info.solve !== undefined && info.solve !== null && Number(info.solve) !== 0)
                    return { text, ok: false, code: 'ASSEMBLY_SOLVE_FAILED', result: info };
                if (info.drive_mismatch === true)
                    return { text, ok: false, code: 'ASSEMBLY_DRIVE_FAILED', result: info };
                return { text, result: info };
            }
            const eIdx = fullText.indexOf('FC_ASSEMBLY_ERR');
            if (eIdx >= 0)
                return { text: '✗ ' + fullText.slice(eIdx + 'FC_ASSEMBLY_ERR'.length).split(NL)[0] };
            return { text: '✗ fc_assembly 没有产出回执（exec 可能报错）：' + String(res.error ?? fullText).slice(0, 600) };
        },
    });

    // ─────────────────────────── 34) fc_enclosure ───────────────────────────
    reg('fc-enclosure', {
        name: 'fc_enclosure',
        description:
            '【外壳生成 · 契约 op】板子尺寸 → 自动出盒 + 卡扣，一次调用，自带五关验收判据。' +
            '给 board 预设名（rpi4b / rpi5 / zero2w）或 board_w/h + mount_pitch_x/y + ports，生成 Base（外形 / 内腔 / 铜柱 + M2.5 底孔 / 接口开孔 / 底部散热槽）' +
            '+ Lid（圆角平板 / 卡扣臂或压合唇 / 散热槽）+ 卡扣窗口与 undercut 卡肩（snap 闭合时）。' +
            'v2.6.0 造型：每个接口按 PORT_SIZES 的真实高度独立开窗（孔底加 port_clearance），孔角圆角 + 外口倒角；' +
            '外竖边圆角，接缝 / 底边 / 顶边倒角；默认只保留 2 个卡扣（auto 选端口最少的对边）并在无卡扣边做指槽。' +
            'closure: snap（悬臂卡扣，45° lead-in 斜坡 + undercut 卡肩，抬盖测试证明锁得住）| press（压合定位唇）。' +
            '内建 z 带避让：接口开孔带与卡扣窗口带自动错开，零冲突；卡扣臂落墙中点。' +
            '验收判据（机读 criteria）：fit（板装得进）/ holes（实测孔距 == 孔距）/ snap（抬盖测试）/ audit（实体有效）/ mesh（水密）。' +
            '全过 → ok=true · code=ENCLOSURE_PASS；某关不过 → ENCLOSURE_FIT_FAILED / SNAP_NOT_ENGAGED / ENCLOSURE_AUDIT_FAILED / ENCLOSURE_MESH_FAILED。' +
            '写操作（新建 Base / Lid）。dry_run 预检回滚。' +
            'v2.7.0：host 层参数校验（数值有限为正 / ports 形状·边界·重叠 / snap 带冲突）→ INVALID_ARGS；' +
            'timeout 可选（秒，默认 300，上限 1800）。',
        parameters: {
            board: { type: 'string', description: '板子预设名（rpi4b / rpi5 / zero2w）；展开尺寸 / 孔距 / 接口 / cav_z（显式参数优先）' },
            board_w: { type: 'number', description: '板宽 mm' },
            board_h: { type: 'number', description: '板高 mm' },
            board_t: { type: 'number', description: '板厚 mm（默认 1.5）' },
            mount_pitch_x: { type: 'number', description: '安装孔 X 间距 mm（rpi4b/rpi5=58）' },
            mount_pitch_y: { type: 'number', description: '安装孔 Y 间距 mm（rpi4b/rpi5=49，zero2w=23）' },
            mount_inset: { type: 'number', description: '孔距板边 mm（默认 3.5）' },
            mount_dia: { type: 'number', description: '板孔径 mm（默认 2.75，M2.5）' },
            ports: { type: 'json', description: '接口布局 {"front":[["usbc",11.2],["hdmi",25.8]],"right":[["eth",10.2],["usb_stack",29.05]]}；位置 = 板局部坐标（front=y=0 长边，right=x=板宽 短边）；类型见 PORT_SIZES（usb_stack = 单个 USB-A 叠层，mini_hdmi = mini HDMI，micro_usb = micro USB）' },
            wall: { type: 'number', description: '壁厚 mm（默认 2.4）' },
            floor: { type: 'number', description: '底厚 mm（默认 2.4）' },
            clearance: { type: 'number', description: '板每边间隙 mm（默认 0.5）' },
            standoff_h: { type: 'number', description: '铜柱高 mm（默认 5）' },
            standoff_od: { type: 'number', description: '铜柱外径 mm（默认 6）' },
            pilot_dia: { type: 'number', description: 'M2.5 自攻底孔 mm（默认 2.2）' },
            cav_z: { type: 'number', description: '内腔高 mm（默认 16；rpi4b/rpi5 预设给 27，zero2w 预设给 16）' },
            closure: { type: 'string', description: 'snap | press（默认 snap）' },
            snap_gap: { type: 'number', description: '卡臂-壁间隙 mm（默认 0.8）' },
            snap_hook: { type: 'number', description: '卡钩外凸 mm（默认 2.0）' },
            snap_lip: { type: 'number', description: 'undercut 卡肩凸入 mm（默认 0.5）' },
            snap_lead_in: { type: 'number', description: 'lead-in 斜坡 mm（默认 1.0，45°）' },
            corner_radius: { type: 'number', description: '外壳外竖边圆角 R mm（默认 2.4；自动限制 ≤ wall，0 = 不圆角）' },
            seam_chamfer: { type: 'number', description: '接缝两侧倒角 mm（底盒顶边 + 顶盖底边，默认 0.5，45°）' },
            port_clearance: { type: 'number', description: '接口孔底额外余量 mm（默认 0.4；孔宽/顶边已由 PORT_SIZES 含名义余量）' },
            port_fillet: { type: 'number', description: '接口孔四角圆角 R mm（默认 0.8；0 = 直角）' },
            port_chamfer: { type: 'number', description: '接口外口 45° 倒角 mm（默认 0.4；0 = 不倒角）' },
            snap_sides: { type: 'string', description: '卡扣边：auto（默认，选端口最少的对边）或 front/back/left/right 逗号列表（如 left,right）' },
            finger_notch: { type: 'boolean', description: '是否在无卡扣边做指槽/撬口（默认 true）' },
            notch_width: { type: 'number', description: '指槽宽 mm（默认 8.0）' },
            notch_height: { type: 'number', description: '指槽高 mm（默认 1.2，跨接缝上下各一半）' },
            doc_name: { type: 'string', description: '文档名（默认活动文档）' },
            dry_run: { type: 'boolean', description: 'true = 预检：临时副本执行并回滚（不写入文档）' },
            timeout: { type: 'number', description: 'GUI 线程超时（秒），默认 300，上限 1800；大外壳调大' },
        },
        output: { schema: ANY_SCHEMA, render: renderOne },
        isConcurrencySafe: () => false,
        timeoutMs: T.do,
        async execute(args) {
            const closure = String(args.closure ?? 'snap').toLowerCase();
            if (!['snap', 'press'].includes(closure))
                return invalidArgs('不认识的 closure: ' + closure + '（snap | press）');
            const boardName = args.board ? String(args.board) : '';
            const preset = boardName ? BOARD_PRESETS[boardName.toLowerCase()] : null;
            if (boardName && !preset)
                return invalidArgs('不认识的 board 预设: ' + boardName + '（支持: ' + Object.keys(BOARD_PRESETS).join(', ') +
                    '；或直接给 board_w/h + mount_pitch_x/y）');
            const tm = resolveExecTimeout(args.timeout);
            if (tm.error)
                return invalidArgs(tm.error);
            const v = validateEnclosureArgs(args, preset);
            if (v.error)
                return invalidArgs(v.error);
            const py = enclosureScript({
                ...v.value,
                docName: args.doc_name ? String(args.doc_name) : null,
                dryRun: args.dry_run === true,
            });
            const r = await rpc('execute_code', [py, tm.seconds, false], tm.rpcMs);
            if (!r.ok)
                return { text: '✗ fc_enclosure 调用失败：' + String(r.error) + NL + '修法: ' + downHint };
            const res = asRecord(r.result);
            const still = stillRunningResult('fc_enclosure', res);
            if (still)
                return still;
            const fullText = String(res.message ?? '') + NL + String(res.output ?? '') + NL + String(res.error ?? '');
            const jIdx = fullText.indexOf('FC_ENCLOSURE_JSON');
            if (jIdx >= 0) {
                let info;
                try {
                    info = asRecord(JSON.parse(fullText.slice(jIdx + 'FC_ENCLOSURE_JSON'.length).split(NL)[0]));
                }
                catch (e) {
                    return { text: '✗ fc_enclosure 回执解析失败：' + (e instanceof Error ? e.message : String(e)) };
                }
                const text = formatEnclosure(info);
                const verdict = enclosureVerdict(info);
                return { text, ok: verdict.ok, code: verdict.code, result: info };
            }
            const eIdx = fullText.indexOf('FC_ENCLOSURE_ERR');
            if (eIdx >= 0)
                return { text: '✗ ' + fullText.slice(eIdx + 'FC_ENCLOSURE_ERR'.length).split(NL)[0] };
            return { text: '✗ fc_enclosure 没有产出回执（exec 可能报错）：' + String(res.error ?? fullText).slice(0, 600) };
        },
    });

    // ─────────────────────────── 35) fc_headless ───────────────────────────
    // v2.9.0：与 GUI 通道平行的第二条传输——spawn freecadcmd 独立进程跑一次性脚本。
    // 协议 / 探针结论见 lib/headless.js 文件头（gbk stdout / exit code 不可信 / glb·截图 GUI-only）。
    reg('fc-headless', {
        name: 'fc_headless',
        description:
            '【FreeCAD 无头通道】spawn 独立的 freecadcmd 进程跑 Python 脚本：无 GUI、无视口、不接管用户的 FreeCAD、不占 GUI 线程。' +
            '适合批处理（批量导出 / 批量体检 / 批量转换）、CI、无桌面会话场景。与 GUI 通道分开：截图 / 选择 / ShapeColor 等 GUI-only 能力无头不可用。' +
            'code 与 script 二选一：code = 内联 Python；script = .py 文件绝对路径（读入走同一 harness）。' +
            'doc = 可选 .FCStd 绝对路径（freecadcmd 先打开文档再跑脚本——适合改既有文件后存盘）。' +
            '脚本里要自己 import FreeCAD / Part 等；调 fc_hl_emit({...}) 返回结构化回执（不调则 stdout 尾部随回执带回）。' +
            '脚本异常折成 ok:false 带 traceback（freecadcmd 未捕获异常 exit code 仍是 0，失败检测只认结果标记）。' +
            '无头通道不经 addon，不受 access_policy 限制——写权限自己负责。独立进程可并行。',
        parameters: {
            code: { type: 'string', description: '内联执行的 Python 代码（与 script 二选一；print 输出随回执带回）' },
            script: { type: 'string', description: '要执行的 .py 文件绝对路径（与 code 二选一）' },
            doc: { type: 'string', description: '可选：先打开的 .FCStd 文档绝对路径（freecadcmd 文件参数，脚本里 App.getDocument 可用）' },
            timeout: { type: 'number', description: '无头进程超时（秒），默认 300，上限 1800' },
        },
        output: { schema: ANY_SCHEMA, render: renderOne },
        isConcurrencySafe: () => true,
        timeoutMs: T.headless,
        async execute(args) {
            const code = typeof args.code === 'string' ? args.code : '';
            const scriptPath = typeof args.script === 'string' ? args.script.trim() : '';
            const docPath = typeof args.doc === 'string' ? args.doc.trim() : '';
            const hasCode = code.trim().length > 0;
            if (!hasCode && !scriptPath)
                return invalidArgs('code 与 script 至少给一个（code = 内联 Python，script = .py 文件路径）');
            if (hasCode && scriptPath)
                return invalidArgs('code 与 script 互斥，只给一个');
            let userSource = code;
            if (scriptPath) {
                if (!existsSync(scriptPath))
                    return invalidArgs('script 不存在: ' + scriptPath);
                try {
                    userSource = readFileSync(scriptPath, 'utf8');
                }
                catch (e) {
                    return invalidArgs('script 读取失败（' + scriptPath + '）: ' + (e instanceof Error ? e.message : String(e)));
                }
            }
            if (docPath) {
                if (!existsSync(docPath))
                    return invalidArgs('doc 不存在: ' + docPath);
                if (!/\.fcstd$/i.test(docPath))
                    return invalidArgs('doc 必须是 .FCStd 文件: ' + docPath);
            }
            const tm = resolveExecTimeout(args.timeout);
            if (tm.error)
                return invalidArgs(tm.error);
            const exeHit = findFreeCADExe(freecadExeCfg);
            const r = asRecord(await runHeadless({
                userSource,
                cfgCmd: freecadCmdCfg,
                freecadExeHit: exeHit,
                doc: docPath || null,
                timeoutMs: tm.seconds * 1000,
            }));
            const meta = asRecord(r.meta);
            const metaLine = '无头: ' + String(meta.ms ?? '?') + 'ms' +
                (meta.exitCode === undefined || meta.exitCode === null ? '' : ' · exit ' + String(meta.exitCode)) +
                (meta.exe ? ' · ' + String(meta.exe) : '');
            if (r.ok !== true) {
                const kind = String(r.kind ?? 'internal');
                const lines = ['✗ fc_headless 失败（' + kind + '）: ' + String(r.error ?? '未知错误')];
                if (r.hint)
                    lines.push('修法: ' + String(r.hint));
                if (meta.stdoutTail)
                    lines.push('stdout 尾部: ' + String(meta.stdoutTail));
                if (meta.stderrTail)
                    lines.push('stderr 尾部: ' + String(meta.stderrTail));
                lines.push(metaLine);
                return { text: capText(lines.join(NL)), ok: false, code: headlessFailCode(kind) };
            }
            const res = asRecord(r.result);
            const scriptOk = res.ok !== false;
            const lines = [];
            lines.push((scriptOk ? '✓ ' : '✗ ') + 'fc_headless 完成 · ' + metaLine);
            lines.push(capText(JSON.stringify(res)));
            if (meta.stdoutTail)
                lines.push('stdout 尾部: ' + String(meta.stdoutTail));
            if (meta.stderrTail)
                lines.push('stderr 尾部: ' + String(meta.stderrTail));
            return {
                text: capText(lines.join(NL)),
                ok: scriptOk,
                code: scriptOk ? 'OK' : 'SCRIPT_FAILED',
                result: res,
            };
        },
    });

    // ─────────────────────────── 36) fc_techdraw_export ───────────────────────────
    // v2.10.0：恢复 v0.9.0 / v0.11.0 的 TechDraw 工程图能力（v2.0.0 曾随 DXF 一起移除）。
    // 只恢复 PDF/SVG 页面导出 + 尺寸标注，不恢复 DXF。
    reg('fc-techdraw-export', {
        name: 'fc_techdraw_export',
        description:
            '【TechDraw 工程图导出】把 3D 模型出一张 2D 工程图并导出 PDF/SVG，补上工程交付闭环' +
            '（step 给 CAM、PDF 给人看/签审）。建一页（默认 ISO A4 横版模板，带图框 + 标题栏）+ 投影视图，导出。' +
            '自动回填标题栏：图名（title 参数或对象/文档名）、日期、比例。views 给视图方向（逗号分隔）：' +
            'front/back/top/bottom/left/right/iso，默认 front；多视图按象限铺开（左上 front / 右上 top / 左下 right）。' +
            'scale 不给 = 自动；objects 不给 = 全部带 Shape 对象。' +
            '注意：会在文档里新增 Page/Template/View 对象（TechDraw 图纸本就存在于文档中）；本版 TechDrawGui 无 DXF。' +
            '`page` 给定时复导出已有页面（忽略 objects/views/scale/title/template）。' +
            '导出前建议先 fc_audit。需要 FreeCAD GUI 在线（TechDrawGui 导出）。',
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
            timeout: { type: 'number', description: 'GUI 线程超时（秒），默认 300，上限 1800；复杂零件调大' },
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
            const tm = resolveExecTimeout(args.timeout);
            if (tm.error)
                return invalidArgs(tm.error);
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
            const r = await rpc('execute_code', [py, tm.seconds, false], tm.rpcMs);
            if (!r.ok)
                return { text: '✗ techdraw 调用失败：' + String(r.error) + NL + '修法: ' + downHint };
            const res = asRecord(r.result);
            const still = stillRunningResult('fc_techdraw_export', res);
            if (still)
                return still;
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

    // ─────────────────────────── 37) fc_techdraw_dimension ───────────────────────────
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
            timeout: { type: 'number', description: 'GUI 线程超时（秒），默认 300，上限 1800；复杂零件调大' },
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
            const tm = resolveExecTimeout(args.timeout);
            if (tm.error)
                return invalidArgs(tm.error);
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
            const r = await rpc('execute_code', [py, tm.seconds, false], tm.rpcMs);
            if (!r.ok)
                return { text: '✗ 尺寸标注调用失败：' + String(r.error) + NL + '修法: ' + downHint };
            const res = asRecord(r.result);
            const still = stillRunningResult('fc_techdraw_dimension', res);
            if (still)
                return still;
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
    return specs;
}

// 测试接缝：让单测直接验证真实回执格式化 / 消毒门。
export const __internals = {
    VERSION, T, losslessSanitize, capText, renderOne, asRecord,
    resolveMeasureTimeout, resolveExecTimeout, invalidArgs, stillRunningResult, validateEnclosureArgs,
    formatExportResult, formatMeasureResult, formatSketchStatus, formatSpreadsheetStatus, formatPartDesignStatus,
    formatAssemblyInfo, formatEnclosure, enclosureVerdict, BOARD_PRESETS,
};
