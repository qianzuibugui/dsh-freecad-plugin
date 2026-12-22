/**
 * 单元测试 runner（薄壳）：纯函数层断言按主题拆在 tests/unit/ 下，本文件只负责
 * 按序加载模块、排空异步队列、汇总退出。断言本体与命名一条未动（共 217 条）。
 *
 * 覆盖 lib/scripts.js 的脚本生成器 + lib/skill.js 的 frontmatter 解析器等纯函数层
 * （无需 FreeCAD / 无需 RPC，Electron-as-node 直接跑）。
 *
 * 跑法（本机无 node on PATH，用 DSH 的 Electron 当 node）：
 *   $env:ELECTRON_RUN_AS_NODE=1
 *   & 'C:\Users\wy\AppData\Local\Programs\DeepSeek Harness\DeepSeek Harness.exe' tests\unit.mjs
 * 或：node tests\unit.mjs [--filter=子串]（过滤由 tests/_harness.mjs 提供）
 *
 * 任何断言失败 exit 1。与 e2e.mjs 互补：e2e 验通道+脚本在真实 FreeCAD 的行为，
 * 这里验脚本生成的字符串正确性（pyLit / 格式分支 / 精度注入 / 标记行）。
 */
import { drainAsync, summarize } from './_harness.mjs';

// 阶段一：同步断言随 import 即跑；异步断言（ta）入队，阶段一全部加载完后统一排空
// （保持原 unit.mjs「ta 收集后在 clean:out 之前统一 await」的时序）。
const phase1 = [
    'scripts-gen',         // lib/scripts.js 全部 *Script() 生成脚本 + py_compile 语法门
    'skill',               // lib/skill.js frontmatter 解析
    'sanitize',            // lib/sanitize.js 出口门 + guardToolExecute（异步）
    'launch',              // lib/launch.js 支撑层（含异步 probePort）
    'envelope',            // lib/envelope.js 统一回执信封（含异步 guard）
    'assembly-enclosure',  // assemblyScript / enclosureScript 生成脚本
    'enclosure-args',      // validateEnclosureArgs + FEM 探测 TTL（含异步）
    'rpc-watchdog',        // lib/rpc.js daemon 看护（异步）
    'headless',            // lib/headless.js 无头通道（异步）
];
for (const m of phase1)
    await import('./unit/' + m + '.mjs');

await drainAsync();

// 阶段二：其余纯同步断言（原 unit.mjs 异步队列排空之后的部分）。
const phase2 = [
    'clean-out',           // scripts/clean-out.mjs planCleanOut / cleanOut
    'deliver-integrity',   // lib/deliver-integrity.js sha256 / md5 / verifyManifest
    'cam',                 // v2.15.0 fc_cam 参数校验 + camScript
    'setup-doctor',        // v3.0.0 diagnoseSetup 纯逻辑
    'misc',                // 头注计数不变量 / parseExecMarker / downHint / fcPrelude
];
for (const m of phase2)
    await import('./unit/' + m + '.mjs');

summarize({ label: 'UNIT', doneMarker: 'UNIT_DONE' });