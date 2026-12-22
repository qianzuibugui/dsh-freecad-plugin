/**
 * dsh-freecad-plugin —— 工具回执的中文渲染（纯函数，v2.11.0 拆单体时从 tool-specs.js 抽出）。
 * 只把 Python 脚本回传的 JSON 折成 text；不做 IO、不依赖 ctx / config。
 */
import { NL } from './_constants.js';
import { asRecord, capText } from './_shared.js';

// execute_code 的返回体：{success, mutation_outcome, message | error, output?, task_id?}
// GUI 线程超时时 addon 返回 task_id + mutation_outcome="still_running"（gui_dispatch.py L560）：
// 任务仍在 GUI 线程跑、并没有失败——直接重发同样的代码会堆积任务卡死 GUI，
// 所以回执里显式给出 task_id 并指引先用 fc_health 确认空闲再决定重试。
export function formatExecResult(r) {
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
export function formatJob(job) {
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


// 同步 GUI 任务记录（addon task_history）：{task_id, state, operation?, started, finished?, mutation_outcome?, result?, result_truncated?, error?, caller_timed_out?}
export function formatTaskRecord(t) {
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
export function formatComment(c) {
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
export function commentErrorText(r, res) {
    const res0 = res ?? {};
    const msg = String(res0.error ?? (r && r.error) ?? '未知错误');
    const parts = ['✗ ' + msg];
    if ((msg + ' ' + String((r && r.error) ?? '')).includes('RESTRICTED_MODE'))
        parts.push('⚠ addon 处于受限模式（restricted_mode），空间注释方法被禁用——在 addon 设置里关闭受限模式后重试。');
    if (msg.includes('Finish the current document transaction'))
        parts.push('⚠ FreeCAD 26.3 已知问题：事务外 removeObject() 留下粘性 HasPendingTransaction，阻塞注释写入（本地 addon 已于 2026-12-20 补丁根治——删除包事务）。若用的是旧版 addon 或状态已产生：先 fc_reload_document 重开文档再重试。');
    return capText(parts.join(NL));
}

/** v2.11.0：空间注释失败 → 显式结果码（RESTRICTED_MODE / TRANSACTION_BLOCKED / COMMENT_FAILED）。 */
export function commentFailCode(r, res) {
    const res0 = res ?? {};
    const msg = String(res0.error ?? (r && r.error) ?? '');
    if (msg.includes('RESTRICTED_MODE'))
        return 'RESTRICTED_MODE';
    if (msg.includes('Finish the current document transaction'))
        return 'TRANSACTION_BLOCKED';
    return 'COMMENT_FAILED';
}


export function fmtSketchConstraint(c) {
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
export function fmtSketchGeometry(g) {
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
export function formatSketchStatus(info) {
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

/**
 * v2.11.0：fc_sketch 的 solve / DoF 状态 → 显式 (ok, code) 纯函数（与 formatSketchStatus 的判定一致）。
 * 全约束（solve 0 且 DoF 0 且 fully_constrained）→ OK；solve 0 但仍有自由度 → SKETCH_UNDERCONSTRAINED（ok=true，查询成功）；
 * solve -1..-5 → 对应 SKETCH_* 失败码；未知返回码 → SKETCH_SOLVE_ERROR。
 */
export function sketchVerdict(info) {
    const a = info && typeof info === 'object' ? info : {};
    const solve = Number(a.solve);
    if (solve === 0) {
        if (Number(a.dof) === 0 && a.fully_constrained === true)
            return { ok: true, code: 'OK' };
        return { ok: true, code: 'SKETCH_UNDERCONSTRAINED' };
    }
    if (solve === -4) return { ok: false, code: 'SKETCH_OVERCONSTRAINED' };
    if (solve === -3) return { ok: false, code: 'SKETCH_CONFLICT' };
    if (solve === -2) return { ok: false, code: 'SKETCH_REDUNDANT' };
    if (solve === -5) return { ok: false, code: 'SKETCH_MALFORMED' };
    return { ok: false, code: 'SKETCH_SOLVE_ERROR' };
}


// ── v0.15.0：fc_spreadsheet 回执折算 ───────────────────────────────────────
export function fmtSheetCell(c) {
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
export function formatSpreadsheetStatus(info) {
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
export function formatSpreadsheetBind(info) {
    const dry = info.dry_run ? NL + '  dry_run: true · 已回滚（未写入文档）' : '';
    if (info.unbound)
        return '✓ fc_spreadsheet unbind ' + String(info.object) + '.' + String(info.property) +
            (info.value !== undefined ? ' · value ' + String(info.value) : '') + dry;
    return '✓ fc_spreadsheet bind ' + String(info.object) + '.' + String(info.property) + ' ← ' + String(info.expression) +
        ' = ' + String(info.value ?? '?') + ' · state ' + (Array.isArray(info.state) ? info.state.join(',') : '?') + NL +
        '  expressions: ' + JSON.stringify(info.expressions ?? []) + dry;
}


// ── v0.16.0：fc_partdesign 回执折算 ────────────────────────────────────────
export function formatPartDesignStatus(info) {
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
    if (info.template)
        lines.push('  template ' + String(info.template) + ' · params ' + JSON.stringify(info.params ?? {}));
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


export function formatExportResult(info) {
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


export function formatMeasureResult(info) {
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


// ── v2.2.0：fc_assembly 回执折算 ─────────────────────────────────────────────
export const ASSEMBLY_SOLVE_MEANINGS = {
    0: '成功',
    '-1': '求解器错误',
    '-2': '冗余约束',
    '-3': '约束冲突',
    '-4': '过约束',
    '-5': '约束畸形',
    '-6': '没有固定件（先用 fc_rt_do 给一个零件加 GroundedJoint）',
};

export function formatAssemblyInfo(info) {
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


// fc_enclosure 回执格式化：五关判据逐行渲染（✓/✗ + 关键数字）。
export function formatEnclosure(info) {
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
