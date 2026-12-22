/**
 * dsh-freecad-plugin —— fc_launch 支撑层。
 *
 * 回答「FreeCAD 到底开没开、addon RPC 通不通」，并支持**显式**拉起 FreeCAD GUI：
 *   - probePort：TCP 探 host:port（addon RPC 是否有人监听）；不抛异常。
 *   - freecadExeCandidates / findFreeCADExe：config.freecadExe 覆盖优先，
 *     然后扫 Program Files / Program Files (x86) / %LOCALAPPDATA%\Programs 下
 *     FreeCAD* 目录的 bin\FreeCAD.exe（当前用户安装常在 LocalAppData）。
 *   - detectAddonDir：best-effort 探测 FreeCADMCP addon 是否装入（版本化 Mod 目录）。
 *   - spawnFreeCAD：detached spawn FreeCAD.exe（unref）。**不拥有进程**——插件卸载
 *     不会 kill 用户的 FreeCAD（那是用户正在用的 GUI，kill 掉反而恼人）。
 *   - waitForAddonReady：拉起后轮询端口 + ping addon，区分三种结局。
 *   - formatLaunchReport：纯回执格式化（无副作用，单测可直接断言每个分支）。
 *
 * 设计取舍（对应「插件为什么不能自动开 FreeCAD」的分析）：
 *   默认只诊断、绝不 spawn；spawn 必须显式 launch=true。而且 spawn 成功 ≠ 端口会开——
 *   addon 没装 / auto_start_rpc 没开时端口永远不开，所以拉起后仍要校验 addon 就绪，
 *   并把「进程在但 addon 不应答」单独折成一种结局（比裸超时更好排查）。
 */
import { spawn } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import net from 'node:net';
import path from 'node:path';

const NL = String.fromCharCode(10);

/** TCP 探活：timeoutMs 内能连上 = true。任何异常都折成 false，不抛。 */
export function probePort(host, port, timeoutMs = 1500) {
    return new Promise((resolve) => {
        let settled = false;
        const sock = new net.Socket();
        const finish = (ok) => {
            if (settled)
                return;
            settled = true;
            try {
                sock.destroy();
            }
            catch {
                /* 已断 */
            }
            resolve(ok);
        };
        const killer = setTimeout(() => finish(false), timeoutMs);
        sock.once('connect', () => {
            clearTimeout(killer);
            finish(true);
        });
        sock.once('error', () => {
            clearTimeout(killer);
            finish(false);
        });
        sock.once('timeout', () => {
            clearTimeout(killer);
            finish(false);
        });
        try {
            sock.setTimeout(timeoutMs);
            sock.connect(port, host);
        }
        catch {
            clearTimeout(killer);
            finish(false);
        }
    });
}

/** FreeCAD.exe 候选路径：config 覆盖优先，然后 Program Files / (x86) 下 FreeCAD* 目录。 */
export function freecadExeCandidates(cfgExe) {
    const list = [];
    if (cfgExe)
        list.push(String(cfgExe));
    const bases = [];
    const pf = process.env['ProgramFiles'];
    const pf86 = process.env['ProgramFiles(x86)'];
    const local = process.env['LOCALAPPDATA'];
    if (pf)
        bases.push(pf);
    if (pf86 && pf86 !== pf)
        bases.push(pf86);
    // Windows 的「仅当前用户」安装（以及 winget 的 user scope）落在
    // %LOCALAPPDATA%\Programs\FreeCAD*，不在 Program Files 下——必须一起扫。
    if (local)
        bases.push(path.join(local, 'Programs'));
    for (const base of bases) {
        let names = [];
        try {
            names = readdirSync(base);
        }
        catch {
            names = [];
        }
        for (const name of names) {
            if (/^freecad/i.test(name))
                list.push(path.join(base, name, 'bin', 'FreeCAD.exe'));
        }
    }
    return list;
}

/** 找到第一个存在的 FreeCAD.exe；返回 {path, source} 或 null。 */
export function findFreeCADExe(cfgExe) {
    for (const p of freecadExeCandidates(cfgExe)) {
        try {
            if (p && existsSync(p)) {
                const source = cfgExe && p === String(cfgExe) ? 'config.freecadExe' : '安装目录扫描';
                return { path: p, source };
            }
        }
        catch {
            /* 下一个候选 */
        }
    }
    return null;
}

/**
 * addon 目录候选：**版本化配置目录优先**（FreeCAD 26 起只扫描 vXX-Y/Mod），
 * 根目录 Mod 只是 legacy fallback（老版本 / 手工放的副本）。
 */
export function addonDirCandidates(appdata = process.env.APPDATA) {
    if (!appdata)
        return [];
    const root = path.join(appdata, 'FreeCAD');
    const versioned = [];
    try {
        for (const name of readdirSync(root)) {
            // 版本化配置目录形如 v26-3。
            if (/^v?\d/i.test(name))
                versioned.push(path.join(root, name, 'Mod', 'FreeCADMCP'));
        }
    }
    catch {
        /* 目录不存在 */
    }
    // 按数字版本号降序（最新优先）。字典序会把 v9 排在 v26 前（'9' > '2'），双版本共存时选错目录。
    const versionKey = (p) => {
        const m = /v?(\d+)(?:-(\d+))?/i.exec(path.basename(path.dirname(path.dirname(p))));
        return m ? [Number(m[1]), Number(m[2] ?? 0)] : [0, 0];
    };
    versioned.sort((a, b) => {
        const ka = versionKey(a);
        const kb = versionKey(b);
        return kb[0] - ka[0] || kb[1] - ka[1];
    });
    return [...versioned, path.join(root, 'Mod', 'FreeCADMCP')];
}

/** best-effort 探测 FreeCADMCP addon 是否装入；返回目录路径或 null。 */
export function detectAddonDir(appdata = process.env.APPDATA) {
    for (const c of addonDirCandidates(appdata)) {
        try {
            if (existsSync(c))
                return c;
        }
        catch {
            /* 下一个候选 */
        }
    }
    return null;
}

/**
 * 该路径是否只是 legacy 根目录副本（%APPDATA%\FreeCAD\Mod\FreeCADMCP）。
 * FreeCAD 26 的版本化配置不会扫描它——命中它时要显式提醒，别让健康检查谎报「已装」。
 */
export function isLegacyAddonDir(dir) {
    if (typeof dir !== 'string' || !dir)
        return false;
    return path.basename(path.dirname(path.dirname(path.normalize(dir)))).toLowerCase() === 'freecad';
}

/** detached 拉起 FreeCAD.exe；返回 PID 或 null（spawn 失败）。unref：不拥有进程。 */
export function spawnFreeCAD(exePath) {
    try {
        const child = spawn(exePath, [], {
            detached: true,
            stdio: 'ignore',
            windowsHide: true,
            cwd: path.dirname(exePath),
        });
        child.unref();
        return typeof child.pid === 'number' ? child.pid : null;
    }
    catch {
        return null;
    }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * 拉起后等待 addon RPC 就绪：先探端口，端口开了再 ping。返回 {state, portOpen}：
 *   ready                 = 端口开 + ping 成功
 *   port_open_addon_silent = 端口开但 ping 始终失败（addon 没起 / 端口被别的进程占）
 *   no_port               = 超时内端口始终没开（启动失败 / 极慢 / addon 没起 RPC）
 */
export async function waitForAddonReady(host, port, timeoutMs, pingFn, pollMs = 1500) {
    const deadline = Date.now() + Math.max(0, Number(timeoutMs) || 0);
    let portOpen = false;
    do {
        portOpen = await probePort(host, port, 1000);
        if (portOpen) {
            let ping = null;
            try {
                ping = await pingFn();
            }
            catch {
                ping = null;
            }
            if (ping && ping.ok === true)
                return { state: 'ready', portOpen: true };
        }
        if (Date.now() >= deadline)
            break;
        await sleep(pollMs);
    } while (Date.now() < deadline);
    return { state: portOpen ? 'port_open_addon_silent' : 'no_port', portOpen };
}

function exeLine(r) {
    if (r.exe)
        return 'FreeCAD.exe: ' + String(r.exe.path) + '（' + String(r.exe.source) + '）';
    return 'FreeCAD.exe: 未检测到（扫过 config.freecadExe、Program Files 与 %LOCALAPPDATA%\\Programs）。';
}
function addonLine(r) {
    if (r.addonDir)
        return 'FreeCADMCP addon: 已装入 ' + String(r.addonDir) +
            (isLegacyAddonDir(r.addonDir) ? '（旧根目录 fallback：FreeCAD 可能不扫描它，建议装到版本化 Mod 目录）' : '');
    return 'FreeCADMCP addon: 未在 %APPDATA%\\FreeCAD\\*\\Mod\\ 检测到（best-effort）。';
}

/** 纯回执格式化：把诊断 / 拉起结果折成可读文本。无副作用，单测直接断言。 */
export function formatLaunchReport(r) {
    const host = String(r.host ?? '127.0.0.1');
    const port = String(r.port ?? 9875);
    const addr = host + ':' + port;
    const state = String(r.state ?? '');
    const lines = [];
    if (state === 'ready') {
        lines.push('✓ FreeCAD 已在运行且 addon RPC 就绪（' + addr + '）');
        if (r.addonVersion !== undefined && r.addonVersion !== null)
            lines.push('addon: ' + String(r.addonVersion) + ' · protocol: ' + String(r.protocol ?? '?'));
        lines.push('无需启动。直接用 fc_health / fc_scene_info 开始工作。');
    }
    else if (state === 'port_open_addon_silent') {
        lines.push('⚠ ' + addr + ' 有进程监听，但 addon RPC 不应答' +
            (r.pingError ? '（' + String(r.pingError).slice(0, 120) + '）' : '') + '。');
        lines.push('可能：addon 未加载 / auto_start_rpc 未开 / RPC 正在启动 / 端口被别的进程占用。');
        lines.push('修法：在 FreeCAD 里确认 FreeCADMCP addon 已启用且 auto_start_rpc=true，稍后再试 fc_health。');
    }
    else if (state === 'not_running') {
        lines.push('✗ FreeCAD 未运行（' + addr + ' 无监听）。');
        lines.push(exeLine(r));
        lines.push(addonLine(r));
        lines.push('→ 要我现在拉起吗？传 launch=true（可配 wait 秒数，默认 60）；或手动启动 FreeCAD 后再试。');
        if (!r.exe)
            lines.push('提示：未检测到 FreeCAD.exe——可设 config.freecadExe 指向它（Microsoft Store 版可能扫不到）。');
    }
    else if (state === 'exe_not_found') {
        lines.push('✗ 无法启动：未检测到 FreeCAD.exe。');
        lines.push(addonLine(r));
        lines.push('→ 设 config.freecadExe 指向 FreeCAD.exe 绝对路径，或手动启动 FreeCAD。');
    }
    else if (state === 'spawn_failed') {
        lines.push('✗ 拉起失败：spawn FreeCAD.exe 出错（' + String(r.exe ? r.exe.path : '') + '）。');
        lines.push('→ 手动启动 FreeCAD，或检查 config.freecadExe 路径是否有效。');
    }
    else if (state === 'launched_ready') {
        lines.push('✓ FreeCAD 已启动，addon RPC 就绪（' + addr + '）· PID ' + String(r.pid ?? '?') +
            ' · 在 ' + String(r.waitSec ?? '?') + 's 内就绪');
        lines.push('exe: ' + String(r.exe ? r.exe.path : '?') + '（' + String(r.exe ? r.exe.source : '?') + '）');
        lines.push('注意：该进程不受插件管理，插件卸载后继续运行；要停掉请关 FreeCAD 窗口或 taskkill /PID ' + String(r.pid ?? '?') + '。');
    }
    else if (state === 'launched_port_silent') {
        lines.push('⚠ FreeCAD 进程已拉起（PID ' + String(r.pid ?? '?') + '）但 addon RPC 在 ' +
            String(r.waitSec ?? '?') + 's 内未就绪（端口已开、ping 不应答）。');
        lines.push('可能：addon 未装 / auto_start_rpc 未开 / 启动慢。再等一会用 fc_health 看；进程不受插件管理。');
    }
    else if (state === 'launched_no_port') {
        lines.push('✗ FreeCAD 进程已拉起（PID ' + String(r.pid ?? '?') + '）但 ' + addr + ' 在 ' +
            String(r.waitSec ?? '?') + 's 内未监听。');
        lines.push('可能：启动失败 / 极慢 / addon 没起 RPC。看 FreeCAD 窗口与控制台；进程不受插件管理。');
    }
    else {
        lines.push('fc_launch: ' + (state || 'unknown') + ' · ' + addr);
    }
    return lines.join(NL);
}
