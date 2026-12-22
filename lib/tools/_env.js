/**
 * dsh-freecad-plugin —— 工具执行环境（v2.11.0）：把 config / 注入接缝 / rpc / headless / 共享状态收进一个 env。
 * 工具族模块只通过 env 取依赖（ctx / rpc / runHeadless / downHint / lastSeeHashes…），便于单测注入。
 */
import { rpcCall, findPython } from '../rpc.js';
import { headlessRun } from '../headless.js';
import { createFemProbeCache } from './_fem-probe.js';

export function createEnv(ctx, config) {
    const cfg = config && typeof config === 'object' ? config : {};
    const host = String(cfg.rpcHost || '127.0.0.1');
    const port = Number(cfg.rpcPort) > 0 ? Number(cfg.rpcPort) : 9875;
    const pythonCfg = String(cfg.python || '');
    const exportsDirCfg = String(cfg.exportsDir || '');
    const freecadExeCfg = String(cfg.freecadExe || '');
    const freecadCmdCfg = String(cfg.freecadCmdExe || '');
    // 测试接缝：cfg.rpcImpl 可注入假的 RPC（host 测试验证 timeout 透传 / still_running 回执，不依赖 FreeCAD）。
    const rpcImpl = typeof cfg.rpcImpl === 'function' ? cfg.rpcImpl : null;
    const rpc = (method, args, timeoutMs) =>
        rpcImpl
            ? rpcImpl(method, args, timeoutMs)
            : rpcCall(method, args, { host, port, python: pythonCfg || undefined, timeoutMs });
    // 测试接缝：cfg.headlessImpl 可注入假的无头运行（host 测试验证回执格式化 / 参数校验，不真跑 freecadcmd）。
    const headlessImpl = typeof cfg.headlessImpl === 'function' ? cfg.headlessImpl : null;
    const runHeadless = (o) => (headlessImpl ? headlessImpl(o) : headlessRun(o));
    const downHint =
        '确认 FreeCAD 正在运行、且 FreeCADMCP addon 的 RPC 在 ' + host + ':' + String(port) +
        ' 监听。没运行就启动 FreeCAD（addon 已配置 auto_start_rpc 会自动起服务）；' +
        '先用 fc_health 看具体诊断。';
    // fc_rt_see 帧去重：按 doc/view/focus 分别记住上一次截图的 hash（同画面不重复附附件；force=true 强制）
    const lastSeeHashes = new Map();
    // v2.11.0：FEM 工具链探测结果 TTL 缓存（默认 5 分钟；cfg.femProbeTtlMs / cfg.femProbeNow 仅测试接缝用）。
    const femProbeTtlMs = Number(cfg.femProbeTtlMs) > 0 ? Number(cfg.femProbeTtlMs) : undefined;
    const femProbeNow = typeof cfg.femProbeNow === 'function' ? cfg.femProbeNow : undefined;
    const femProbeCache = createFemProbeCache(femProbeTtlMs, femProbeNow);
    return { ctx, cfg, host, port, pythonCfg, exportsDirCfg, freecadExeCfg, freecadCmdCfg, rpcImpl, rpc, headlessImpl, runHeadless, downHint, lastSeeHashes, femProbeCache };
}
