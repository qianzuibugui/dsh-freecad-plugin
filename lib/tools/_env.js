/**
 * dsh-freecad-plugin —— 工具执行环境（v2.12.0）：把 config / 注入接缝 / rpc / headless / 共享状态收进一个 env。
 * 工具族模块只通过 env 取依赖（ctx / rpc / runHeadless / downHint / lastSeeHashes…），便于单测注入。
 *
 * v2.12.0：配置字段在 schema 里是 `.volatile()`（设置页可编辑、原地生效）。env 的
 * host / port / pythonCfg / exportsDirCfg / freecadExeCfg / freecadCmdCfg / downHint
 * 都是 getter：每次访问现读 `cfg.<field>.get()`，所以设置页保存后下一次工具调用就用新值。
 * 工具族模块必须用 `env.host` 这类访问（不能解构后缓存），rpc / runHeadless 闭包同理。
 */
import { rpcCall, findPython } from '../rpc.js';
import { headlessRun } from '../headless.js';
import { readConfigValue } from '../config.js';
import { createFemProbeCache } from './_fem-probe.js';

export function createEnv(ctx, config) {
    const cfg = config && typeof config === 'object' ? config : {};
    const read = (key, fallback) => readConfigValue(cfg[key], fallback);
    // 测试接缝：cfg.rpcImpl 可注入假的 RPC（host 测试验证 timeout 透传 / still_running 回执，不依赖 FreeCAD）。
    const rpcImpl = typeof cfg.rpcImpl === 'function' ? cfg.rpcImpl : null;
    // 测试接缝：cfg.headlessImpl 可注入假的无头运行（host 测试验证回执格式化 / 参数校验，不真跑 freecadcmd）。
    const headlessImpl = typeof cfg.headlessImpl === 'function' ? cfg.headlessImpl : null;
    // fc_rt_see 帧去重：按 doc/view/focus 分别记住上一次截图的 hash（同画面不重复附附件；force=true 强制）
    const lastSeeHashes = new Map();
    // v2.11.0：FEM 工具链探测结果 TTL 缓存（默认 5 分钟；cfg.femProbeTtlMs / cfg.femProbeNow 仅测试接缝用）。
    const femProbeTtlMs = Number(cfg.femProbeTtlMs) > 0 ? Number(cfg.femProbeTtlMs) : undefined;
    const femProbeNow = typeof cfg.femProbeNow === 'function' ? cfg.femProbeNow : undefined;
    const femProbeCache = createFemProbeCache(femProbeTtlMs, femProbeNow);

    const env = { ctx, cfg, rpcImpl, headlessImpl, lastSeeHashes, femProbeCache };
    const getter = (name, readFn) => Object.defineProperty(env, name, {
        enumerable: true,
        get: readFn,
    });
    getter('host', () => String(read('rpcHost', '') || '127.0.0.1'));
    getter('port', () => {
        const n = Number(read('rpcPort', 0));
        return Number.isFinite(n) && n > 0 ? n : 9875;
    });
    getter('pythonCfg', () => String(read('python', '') || ''));
    getter('exportsDirCfg', () => String(read('exportsDir', '') || ''));
    getter('freecadExeCfg', () => String(read('freecadExe', '') || ''));
    getter('freecadCmdCfg', () => String(read('freecadCmdExe', '') || ''));
    // v3.0.1 修复：downHint 曾是「返回字符串的 getter」，但 30+ 处调用点都是 downHint() 函数形式——
    // RPC 失败路径（用户最需要修法提示时）会抛 TypeError 被折成 TOOL_INTERNAL_ERROR。
    // 改为返回函数：调用点不变，且 env.host / env.port 在调用时现读（设置页改端口后提示同步）。
    getter('downHint', () => () =>
        '确认 FreeCAD 正在运行、且 FreeCADMCP addon 的 RPC 在 ' + env.host + ':' + String(env.port) +
        ' 监听。没运行就启动 FreeCAD（addon 已配置 auto_start_rpc 会自动起服务）；' +
        '先用 fc_health 看具体诊断。');
    env.rpc = (method, args, timeoutMs) =>
        rpcImpl
            ? rpcImpl(method, args, timeoutMs)
            : rpcCall(method, args, { host: env.host, port: env.port, python: env.pythonCfg || undefined, timeoutMs });
    env.runHeadless = (o) => (headlessImpl ? headlessImpl(o) : headlessRun(o));
    return env;
}
