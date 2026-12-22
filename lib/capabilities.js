/**
 * dsh-freecad-plugin —— fc_health 能力矩阵（v2.10.0）。
 *
 * 目标（对齐 dsh-proteus-bridge 的「能力矩阵 + 显式不支持」）：
 *   - 不只报「RPC 通不通」，而是把每类能力的状态明确列出来：
 *     ok / degraded / unavailable / unknown。
 *   - 缺失时给 detail + fix，而不是让工具跑到一半才失败。
 *   - 每个已注册工具也有一个状态（依赖 FEM / 零件库 / 视口 / 启动器的工具单独标）。
 *
 * 纯函数、零依赖：不探测、不 IO；探测由 fc_health 做完后把事实传进来。
 * 这样 tests/unit.mjs 可以直接构造各种环境事实来断言矩阵逻辑。
 */

export const CAPABILITY_STATES = Object.freeze(['ok', 'degraded', 'unavailable', 'unknown']);
export const EXPORT_FORMATS = Object.freeze(['glb', 'step', 'stl', '3mf', 'iges', 'brep']);

// v2.11.0 P2：改名 ADDON_WRITE_TOOLS——这里列走 addon RPC 的写工具 + host 侧编排的 fc_deliver（同样受 restricted 阻断）；
// fc_headless 不经 addon、不受 access_policy 限制，因此有意不在集合里（manifest 的 WRITE_TOOLS 25 项含它）。
export const ADDON_WRITE_TOOLS = new Set([
    'fc_rt_do', 'fc_rt_do_async', 'fc_obj_create', 'fc_obj_edit', 'fc_obj_delete',
    'fc_export', 'fc_snapshot', 'fc_restore', 'fc_fem_run', 'fc_part_insert',
    'fc_reload_document', 'fc_comment_create', 'fc_comment_update', 'fc_comment_delete',
    'fc_comment_confirm', 'fc_mesh_repair', 'fc_sketch', 'fc_spreadsheet', 'fc_partdesign',
    'fc_assembly', 'fc_enclosure', 'fc_techdraw_export', 'fc_techdraw_dimension', 'fc_deliver',
    'fc_cam',
]);

function asRecord(x) {
    return x !== null && typeof x === 'object' && !Array.isArray(x) ? x : {};
}

function cap(state, detail, fix) {
    return {
        state,
        detail: String(detail ?? ''),
        ...(fix ? { fix: String(fix) } : {}),
    };
}

function hasPath(v) {
    return typeof v === 'string' && v.trim().length > 0;
}

function femCapability(fem) {
    const f = asRecord(fem);
    if (f.probed !== true) {
        return cap('unknown', f.error ? 'FEM 工具链探测失败：' + String(f.error) : 'FEM 工具链未探测',
            '先确认 FreeCAD GUI 空闲；或检查 FreeCAD 自带 bin 目录下的 ccx / gmsh。');
    }
    const ccx = hasPath(f.ccx);
    const gmsh = hasPath(f.gmsh);
    if (ccx && gmsh)
        return cap('ok', 'ccx=' + String(f.ccx) + ' · gmsh=' + String(f.gmsh));
    if (ccx || gmsh) {
        return cap('degraded',
            'ccx=' + (hasPath(f.ccx) ? String(f.ccx) : '未找到') +
            ' · gmsh=' + (hasPath(f.gmsh) ? String(f.gmsh) : '未找到'),
            '补装 FreeCAD 自带 CalculiX / Gmsh 二进制，或检查 PATH；缺一个都会影响 fc_fem_run。');
    }
    return cap('unavailable', 'ccx / gmsh 都未找到',
        '确认安装的是带 FEM 的 FreeCAD（bin 下有 ccx.exe / gmsh.exe）；也可用 config.freecadExe 所在目录定位。');
}

function partsCapability(parts) {
    const p = asRecord(parts);
    if (p.ok !== true) {
        return cap('unavailable', '零件库不可用' + (p.error ? '：' + String(p.error) : ''),
            '确认 FreeCAD 零件库插件已安装；fc_parts_list 可先单独验证。');
    }
    const count = Number(p.count ?? 0);
    if (count > 0)
        return cap('ok', '已装，' + String(count) + ' 个 .FCStd 零件');
    return cap('degraded', '已装但空（无 .FCStd）',
        '在 FreeCAD 零件库插件里下载零件，或把 .FCStd 放入零件库目录；fc_parts_list 会列出可用项。');
}

function launchCapability(launch) {
    const l = asRecord(launch);
    if (l.exe && l.addonDir)
        return cap('ok', 'FreeCAD.exe=' + String(l.exe.path) + ' · addon=' + String(l.addonDir) +
            (l.addonLegacy ? '（旧根目录 fallback，FreeCAD 可能不扫描它）' : ''));
    if (l.exe)
        return cap('degraded', 'FreeCAD.exe 可用，但未检测到 FreeCADMCP addon',
            '把 addon 装入 %APPDATA%\\FreeCAD\\v26-3\\Mod\\FreeCADMCP，并设 auto_start_rpc=true；否则拉起后 RPC 可能不就绪。');
    if (l.addonDir)
        return cap('unavailable', 'addon 已装入，但未检测到 FreeCAD.exe',
            '设 config.freecadExe 指向 FreeCAD.exe 绝对路径，或手动启动 FreeCAD。');
    return cap('unavailable', '未检测到 FreeCAD.exe / addon',
        '设 config.freecadExe 指向 FreeCAD.exe；并确认 FreeCADMCP addon 已装入版本化 Mod 目录。');
}

// v2.9.0：无头通道（freecadcmd）——只探测 exe 是否存在（fc_health 不 spawn 进程）。
// 找到 = ok（批处理 / CI 可用）；没找到 = unavailable（GUI 通道不受影响）。
function headlessCapability(headless) {
    const h = asRecord(headless);
    if (h.found === true && hasPath(h.path))
        return cap('ok', 'freecadcmd=' + String(h.path) + '（' + String(h.source ?? '?') + '）· 批处理 / CI 无头可用');
    return cap('unavailable', String(h.error ?? 'freecadcmd.exe 未找到'),
        '设 config.freecadCmdExe 指向 FreeCAD bin 目录下的 freecadcmd.exe（通常与 freecadExe 同目录），或确认 FreeCAD 已安装。GUI 通道不依赖它。');
}

/**
 * 从探测事实构建能力矩阵。
 *
 * @param {object} facts
 * @param {boolean} facts.rpcOk
 * @param {string} [facts.rpcError]
 * @param {object} [facts.status] get_rpc_status 的 result
 * @param {object} [facts.fem] {probed, ccx, gmsh, error?}
 * @param {object} [facts.parts] {ok, count, error?}
 * @param {object} [facts.launch] {exe?, addonDir?}
 * @param {object} [facts.headless] v2.9.0 {found, path?, source?, error?}
 * @param {string[]} [facts.toolNames] 已注册工具名
 */
export function buildCapabilityMatrix(facts) {
    const f = asRecord(facts);
    const rpcOk = f.rpcOk === true;
    const s = asRecord(f.status);
    const gd = asRecord(s.gui_dispatch);
    const scripts = asRecord(s.script_execution);
    const access = asRecord(s.access_policy);
    const toolNames = Array.isArray(f.toolNames) ? f.toolNames.filter((n) => typeof n === 'string') : [];
    const accessMode = String(access.mode ?? 'unknown');
    const restricted = accessMode === 'restricted';
    // v2.11.0：restricted 下「能力行」与「工具行」必须同一口径——写类能力（export / fem / parts 插入）
    // 统一标 degraded，不能再出现 matrix.export=ok 而同一份文本里 fc_export 工具行是 degraded 的自相矛盾。
    const restrictedFix = '在 addon 设置里调整 restricted_mode / project_roots，或先确认当前文档在允许范围内。';
    const degradeForRestricted = (c, what) => {
        if (!restricted || c.state !== 'ok')
            return c;
        return cap('degraded', c.detail + ' · access_policy=restricted：' + what + '可能被拒绝', restrictedFix);
    };

    const matrix = {};
    matrix.rpc = rpcOk
        ? cap('ok', 'addon RPC 可达')
        : cap('unavailable', 'addon RPC 不可达' + (f.rpcError ? '：' + String(f.rpcError) : ''),
            '确认 FreeCAD 正在运行、addon 已加载且 auto_start_rpc=true；可用 fc_launch 诊断 / 显式拉起 GUI。');

    if (!rpcOk) {
        matrix.gui_dispatch = cap('unavailable', 'RPC 不可达，无法读取 GUI dispatch 状态');
        matrix.sync_exec = cap('unavailable', 'RPC 不可达，无法执行同步脚本');
        matrix.async_jobs = cap('unavailable', 'RPC 不可达，无法查询异步任务');
    }
    else {
        const gdState = String(gd.state ?? 'unknown');
        if (gd.ready === true || gdState === 'healthy')
            matrix.gui_dispatch = cap('ok', 'state=' + gdState + ' · queue=' + String(gd.queued_tasks ?? '?'));
        else if (gdState === 'busy' || gdState === 'stuck')
            matrix.gui_dispatch = cap('degraded', 'state=' + gdState + ' · queue=' + String(gd.queued_tasks ?? '?'),
                '等当前 GUI 任务结束 / 用 fc_health 看 quiescent；不要盲目重发写操作。');
        else
            matrix.gui_dispatch = cap('unknown', 'state=' + gdState + '（未识别）');

        const scriptState = String(scripts.state ?? 'unknown');
        if (scriptState === 'idle')
            matrix.sync_exec = cap('ok', '脚本命名空间空闲（exclusive）');
        else if (scriptState === 'busy')
            matrix.sync_exec = cap('degraded', '脚本命名空间忙（exclusive）',
                '等当前同步执行结束；重活改走 fc_rt_do_async / fc_rt_job，并避免重复提交。');
        else
            matrix.sync_exec = cap('unknown', 'script_execution.state=' + scriptState);

        const running = Array.isArray(s.async_jobs_running) ? s.async_jobs_running.length : null;
        matrix.async_jobs = running === null
            ? cap('unknown', '状态里没有 async_jobs_running')
            : cap('ok', String(running) + ' 个后台任务运行中');
    }

    matrix.viewport = rpcOk
        ? cap('unknown', '未探测：fc_rt_see 需要可见 3D 视口（最小化 / 非 3D 子窗口会取不到图）',
            '先 fc_rt_see 试一次；空回执时用 fc_rt_do 切回 3D 视图，或确认 FreeCAD 窗口可见。')
        : cap('unavailable', 'RPC 不可达，无法截图');

    matrix.fem = degradeForRestricted(femCapability(f.fem), '求解写结果');
    matrix.parts = degradeForRestricted(partsCapability(f.parts), '插入零件');
    matrix.launch = launchCapability(f.launch);
    matrix.headless = headlessCapability(f.headless);
    matrix.export = rpcOk
        ? (restricted
            ? cap('degraded', EXPORT_FORMATS.join(' / ') + '（导出后默认回读校验）· access_policy=restricted：导出写文件可能被拒绝', restrictedFix)
            : cap('ok', EXPORT_FORMATS.join(' / ') + '（导出后默认回读校验）'))
        : cap('unavailable', 'RPC 不可达，无法导出');

    matrix.access = accessMode === 'trusted'
        ? cap('ok', 'access_policy=trusted')
        : accessMode === 'restricted'
            ? cap('degraded', 'access_policy=restricted（写操作可能被拒绝）',
                '在 addon 设置里调整 restricted_mode / project_roots，或先确认当前文档在允许范围内。')
            : cap('unknown', 'access_policy=' + accessMode);

    const tools = toolNames.map((name) => {
        if (name === 'fc_health')
            return { name, state: 'ok', detail: '诊断工具（本次调用已运行）' };
        // fc_launch 是本地诊断 / 显式拉起工具：RPC 不可达正是它的使用场景，
        // 不能落进下面的 !rpcOk → unavailable 通用分支。
        if (name === 'fc_launch')
            return { name, state: matrix.launch.state, detail: matrix.launch.detail };
        // v2.9.0：fc_headless 走 freecadcmd 独立进程，不经 addon RPC——RPC 挂了它照样能用，
        // 状态只看 headless 探测；也不受 access_policy 限制（不进 ADDON_WRITE_TOOLS 的 restricted 降级分支）。
        if (name === 'fc_headless')
            return { name, state: matrix.headless.state, detail: matrix.headless.detail };
        if (!rpcOk)
            return { name, state: 'unavailable', detail: 'RPC 不可达' };
        // restricted 下所有写工具统一降级——包括 fc_enclosure / fc_export / fc_fem_run /
        // fc_part_insert 这些有专属分支的工具，不能因为分支提前返回而显示 ok。
        if (ADDON_WRITE_TOOLS.has(name) && accessMode === 'restricted')
            return { name, state: 'degraded', detail: 'access_policy=restricted：写操作可能被拒绝' };
        if (name === 'fc_rt_see')
            return { name, state: 'unknown', detail: '需要可见 3D 视口，未探测' };
        if (name === 'fc_fem_run')
            return { name, state: matrix.fem.state, detail: matrix.fem.detail };
        if (name === 'fc_parts_list')
            return { name, state: matrix.parts.state === 'unavailable' ? 'unavailable' : 'ok',
                detail: matrix.parts.state === 'unavailable' ? matrix.parts.detail : '零件库可查询（空也正常）' };
        if (name === 'fc_part_insert')
            return { name, state: matrix.parts.state, detail: matrix.parts.detail };
        if (name === 'fc_export')
            return { name, state: matrix.export.state, detail: matrix.export.detail };
        if (name === 'fc_deliver')
            return { name, state: matrix.export.state, detail: '交付包编排（audit + mesh + step/stl 导出 + manifest）· ' + matrix.export.detail };
        return { name, state: 'ok', detail: 'RPC 可用' };
    });

    const counts = { registered: tools.length, ok: 0, degraded: 0, unavailable: 0, unknown: 0 };
    for (const t of tools)
        counts[t.state] = (counts[t.state] ?? 0) + 1;

    return { ...matrix, tools, summary: counts };
}

const ICON = { ok: '✓', degraded: '⚠', unavailable: '✗', unknown: '?' };

/** 把能力矩阵折成给模型看的紧凑文本。 */
export function formatCapabilityMatrix(matrix) {
    const m = asRecord(matrix);
    if (!m.rpc) return '能力矩阵: 不可用';
    const line = (label, c) => {
        const cc = asRecord(c);
        const state = String(cc.state ?? 'unknown');
        return '  ' + (ICON[state] ?? '?') + ' ' + label + ': ' + state + ' · ' + String(cc.detail ?? '') +
            (cc.fix ? ' · 修法: ' + String(cc.fix) : '');
    };
    const lines = [
        '能力矩阵:',
        line('rpc', m.rpc),
        line('gui_dispatch', m.gui_dispatch),
        line('sync_exec', m.sync_exec),
        line('async_jobs', m.async_jobs),
        line('viewport', m.viewport),
        line('fem', m.fem),
        line('parts', m.parts),
        line('launch', m.launch),
        line('headless', m.headless),
        line('export', m.export),
        line('access', m.access),
    ];
    const s = asRecord(m.summary);
    const tools = Array.isArray(m.tools) ? m.tools : [];
    const bad = tools.filter((t) => t && t.state !== 'ok');
    lines.push('  tools: ' + String(s.registered ?? tools.length) + ' 已注册 · ok ' + String(s.ok ?? '?') +
        ' · degraded ' + String(s.degraded ?? '?') + ' · unavailable ' + String(s.unavailable ?? '?') +
        ' · unknown ' + String(s.unknown ?? '?'));
    if (bad.length)
        lines.push('  需注意: ' + bad.map((t) => String(t.name) + '(' + String(t.state) + ')').join(', '));
    return lines.join('\n');
}
