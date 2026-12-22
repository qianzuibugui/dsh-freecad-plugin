/**
 * dsh-freecad-plugin —— 工具族：fc_health / fc_launch。
 *
 * v2.11.0 拆单体：从 lib/tool-specs.js 抽出；createToolSpecs 只负责组装。
 */
import { NL, T, HOST_MAX, DO_RPC_TIMEOUT, EXPORT_RPC_TIMEOUT, FEM_RPC_TIMEOUT, SEE_RPC_TIMEOUT, RELOAD_RPC_TIMEOUT, MEASURE_DEFAULT_TIMEOUT_S } from './_constants.js';
import { asRecord, invalidArgs, stillRunningResult, toAttachment, parseProps, parseJsonList, resolveExecTimeout, resolveMeasureTimeout, BOARD_PRESETS, enclosureVerdict, pick, capText, ANY_SCHEMA, renderOne } from './_shared.js';
import { formatExecResult, formatJob, formatTaskRecord, formatComment, commentErrorText, fmtSketchConstraint, fmtSketchGeometry, formatSketchStatus, fmtSheetCell, formatSpreadsheetStatus, formatSpreadsheetBind, formatPartDesignStatus, formatExportResult, formatMeasureResult, formatAssemblyInfo, formatEnclosure } from './_format.js';
import { ok, fail } from '../receipt.js';
import { rpcFailCode } from '../envelope.js';
import { findPython, channelStatus } from '../rpc.js';
import { probePort, findFreeCADExe, detectAddonDir, isLegacyAddonDir, formatLaunchReport, spawnFreeCAD, waitForAddonReady } from '../launch.js';
import { probeFreecadCmd } from '../headless.js';
import { buildCapabilityMatrix, formatCapabilityMatrix } from '../capabilities.js';
import { probeFemToolchain } from './_fem-probe.js';

export function registerHealth(reg, env) {
    // v2.12.0：配置字段是 volatile getter——这里只取稳定的函数，host/port/路径等在 execute 里现读 env.*。
    const { ctx, cfg, rpc, runHeadless, headlessImpl, rpcImpl, downHint, lastSeeHashes } = env;

    // ─────────────────────────── 1) fc_health ───────────────────────────
    reg('fc-health', {
        name: 'fc_health',
        description: "【FreeCAD 健康检查】一次调用回答 RPC 通不通、addon/协议版本、GUI dispatch、daemon、FEM 工具链、零件库、Python 路径，并输出能力矩阵（rpc/gui_dispatch/sync_exec/async_jobs/viewport/fem/parts/launch/headless/export/access + 每工具状态，缺失给 detail+fix）。所有 fc_* 工具报错先跑它定位。",
        parameters: {},
        output: { schema: ANY_SCHEMA, render: renderOne },
        isConcurrencySafe: () => true,
        timeoutMs: T.health,
        async execute() {
            const py = env.pythonCfg || findPython();
            const toolNames = env.toolNames();
            const addonDirProbe = detectAddonDir();
            const launchProbe = { exe: findFreeCADExe(env.freecadExeCfg), addonDir: addonDirProbe,
                addonLegacy: isLegacyAddonDir(addonDirProbe) };
            // v2.9.0：无头通道探测（只 existsSync 不 spawn——诊断不等 ~2s 的进程拉起）。
            const headlessProbe = probeFreecadCmd({ configured: env.freecadCmdCfg, freecadExeHit: launchProbe.exe });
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
                return fail('RPC_UNREACHABLE',
                    '✗ FreeCAD RPC 不可达（' + env.host + ':' + String(env.port) + '）— ' + String(ping.error) + NL +
                    'Python: ' + py + NL +
                    '修法: ' + downHint() + NL +
                    formatCapabilityMatrix(capabilities),
                    { capabilities });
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

            // FEM 工具链（v2.11.0 降本：TTL 缓存 + GUI 忙跳过 execute_code；探测不占 GUI 线程）
            const { fem, line: femLine } = await probeFemToolchain({ rpc, status: s, cache: env.femProbeCache });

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
            return ok('OK',
                '✓ FreeCAD RPC 可达（' + env.host + ':' + String(env.port) + '）' + NL +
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
                { capabilities });
        },
    });

    // ─────────────────────────── 32) fc_launch ───────────────────────────
    reg('fc-launch', {
        name: 'fc_launch',
        description: "【FreeCAD 启动诊断 / 拉起】默认（launch 不传 / false）只诊断、绝不 spawn：探 host:port + ping addon，报告 FreeCAD.exe / addon 安装情况。launch=true 才 detached 拉起并等就绪（wait 秒，默认 60，上限 150）。进程不受插件管理；拉起会抢前台焦点。",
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
            const host = env.host;
            const port = env.port;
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
                    return ok('LAUNCH_READY', formatLaunchReport({ state: 'ready', host, port, addonVersion, protocol }));
                }
                return fail('LAUNCH_PORT_SILENT', formatLaunchReport({ state: 'port_open_addon_silent', host, port, pingError: ping.error }));
            }
            // 2) 端口没开 → 诊断 FreeCAD.exe / addon 安装情况。
            const exe = findFreeCADExe(env.freecadExeCfg);
            const addonDir = detectAddonDir();
            if (!wantLaunch) {
                return fail('LAUNCH_NOT_RUNNING', formatLaunchReport({ state: 'not_running', host, port, exe, addonDir }));
            }
            // 3) 显式拉起：exe 找不到就不盲目 spawn。
            if (!exe) {
                return fail('LAUNCH_EXE_NOT_FOUND', formatLaunchReport({ state: 'exe_not_found', host, port, addonDir }));
            }
            const pid = spawnFreeCAD(exe.path);
            if (pid === null) {
                return fail('LAUNCH_SPAWN_FAILED', formatLaunchReport({ state: 'spawn_failed', host, port, exe }));
            }
            const res = await waitForAddonReady(host, port, waitSec * 1000, () => rpc('ping', [], 5000));
            if (res.state === 'ready') {
                return ok('LAUNCHED_READY', formatLaunchReport({ state: 'launched_ready', host, port, exe, pid, waitSec }));
            }
            if (res.state === 'port_open_addon_silent') {
                return fail('LAUNCH_PORT_SILENT', formatLaunchReport({ state: 'launched_port_silent', host, port, exe, pid, waitSec }));
            }
            return fail('LAUNCH_TIMEOUT', formatLaunchReport({ state: 'launched_no_port', host, port, exe, pid, waitSec }));
        },
    });
}
