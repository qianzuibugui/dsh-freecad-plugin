/**
 * dsh-freecad-plugin —— host 侧入口。
 *
 * 全部 fc_* 工具（名单以 lib/tool-specs.js 的 TOOL_ORDER 为准）。工具规格（名称 / 参数 / execute / 回执格式化）在 lib/tool-specs.js；
 * 本文件只负责：配置 schema 导出 + 随包 skill 注册 + defineTool / ctx.tools.register
 * （逐个隔离）+ daemon 看护定时器。这样 tests/host.mjs 可以无宿主依赖地验证工具面。
 */
import { defineTool } from '@deepseek-ai/dsh-tools';
import { registerBundledSkill } from './lib/skill.js';
import { createToolSpecs, VERSION, T } from './lib/tool-specs.js';
import { Config } from './lib/config.js';
import { pingDaemons, disposeDaemons } from './lib/rpc.js';

export const name = 'dsh-freecad-plugin';
export const inject = ['tools'];
// Config 从 lib/config.js 再导出；schemastery 在 peerDependencies 里声明为可选依赖。
export { VERSION, Config };

export function apply(ctx, config) {
    // 随包 skill 自动注册（可选能力；失败不影响工具面）。
    registerBundledSkill(ctx);

    // 单个工具 defineTool/register 失败只记日志，不连累其余工具（降级而非消失）。
    for (const { key, spec } of createToolSpecs(ctx, config)) {
        try {
            ctx.effect(() => ctx.tools.register(defineTool(spec)), 'dsh-freecad-plugin: ' + key);
        }
        catch (e) {
            console.error('[dsh-freecad] tool registration failed (' + key + '): ' +
                (e instanceof Error ? e.message : String(e)));
        }
    }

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

    // 插件卸载 / 热重载时退役全部 daemon，避免留下孤儿进程。
    ctx.effect(() => () => disposeDaemons(), 'dsh-freecad-plugin: daemon-dispose');
}

export const __internals = { VERSION, T };
