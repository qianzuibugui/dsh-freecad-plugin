/**
 * dsh-freecad-plugin —— 配置 schema（v2.12.0）。
 *
 * 所有可调字段都声明为 `.volatile()`：宿主 Settings 表单（plugins.row.config 设置页）
 * 只暴露 volatile 字段，编辑后原地更新、不重启插件。运行期由 lib/tools/_env.js 的
 * getter 每次调用现读 `cfg.<field>.get()`，所以改完立即对下一次工具调用生效。
 *
 * schemastery 的包名在 DSH 版本间有带 scope / 不带 scope 两种形态：动态 import 优先，
 * 失败再退回 createRequire。解析不到时 Config = undefined（插件仍可加载，只是没有 schema）。
 */
import { createRequire } from 'node:module';

const SM_NAMES = ['@deepseek-ai/schemastery', 'schemastery'];

function pickSchema(mod) {
    const candidate = mod && typeof mod === 'object' && 'default' in mod ? mod.default : mod;
    if (candidate && (typeof candidate === 'function' || typeof candidate === 'object') &&
        typeof candidate.object === 'function')
        return candidate;
    return undefined;
}

let z;
for (const id of SM_NAMES) {
    try {
        const mod = await import(/* webpackIgnore: true */ id);
        z = pickSchema(mod);
        if (z)
            break;
    }
    catch {
        /* 试下一个名字 */
    }
}
if (!z) {
    try {
        const req = createRequire(import.meta.url);
        for (const id of SM_NAMES) {
            try {
                z = pickSchema(req(id));
                if (z)
                    break;
            }
            catch {
                /* 试下一个名字 */
            }
        }
    }
    catch {
        /* createRequire 不可用：保持无 schema */
    }
}

/** 字段清单（设置页 / 文档 / 测试共用；顺序即表单顺序）。 */
export const CONFIG_FIELDS = Object.freeze([
    { key: 'freecadExe', type: 'string', default: '', label: 'FreeCAD.exe 路径', hint: '可选：FreeCAD.exe 绝对路径；留空自动扫描安装目录' },
    { key: 'freecadCmdExe', type: 'string', default: '', label: 'freecadcmd.exe 路径', hint: '可选：无头通道用的 freecadcmd.exe；留空自动探测' },
    { key: 'python', type: 'string', default: '', label: 'Python 路径', hint: '可选：运行 RPC daemon 的 Python；留空自动探测' },
    { key: 'exportsDir', type: 'string', default: '', label: '导出目录', hint: '可选：导出 / 交付包默认输出目录；留空由工具参数或当前目录决定' },
    { key: 'rpcHost', type: 'string', default: '127.0.0.1', label: 'RPC 主机', hint: 'FreeCADMCP addon 监听地址，默认 127.0.0.1' },
    { key: 'rpcPort', type: 'number', default: 9875, label: 'RPC 端口', hint: 'FreeCADMCP addon XML-RPC 端口，默认 9875' },
]);

/** 配置 schema（schemastery 不可用时为 undefined）。 */
export const Config = z
    ? z.object({
        freecadExe: z.string().default('').description('FreeCAD.exe 绝对路径；留空自动扫描安装目录').volatile(),
        freecadCmdExe: z.string().default('').description('freecadcmd.exe 绝对路径（无头通道）；留空自动探测').volatile(),
        python: z.string().default('').description('运行 RPC daemon 的 Python；留空自动探测').volatile(),
        exportsDir: z.string().default('').description('导出 / 交付包默认输出目录；留空由工具参数或当前目录决定').volatile(),
        rpcHost: z.string().default('127.0.0.1').description('FreeCADMCP addon 监听地址').volatile(),
        rpcPort: z.natural().min(1).max(65535).default(9875).description('FreeCADMCP addon XML-RPC 端口').volatile(),
    })
    : undefined;

/**
 * 读取一个配置字段的值：兼容 volatile 引用（.get()）与普通值（测试 / 旧宿主直接传对象）。
 * @param value 原始值或 volatile 引用
 * @param fallback 值为 undefined / null 时的回退
 */
export function readConfigValue(value, fallback) {
    let current = value;
    if (current !== null && typeof current === 'object' && typeof current.get === 'function')
        current = current.get();
    return current === undefined || current === null ? fallback : current;
}
