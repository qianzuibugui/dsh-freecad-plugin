/**
 * dsh-freecad-plugin —— 工具规格层入口。
 *
 * 全部 fc_* 工具已按 family 拆到 lib/tools/*.js（数量以下方 TOOL_ORDER 为准）；本文件只做组装：
 *   createToolSpecs(ctx, config) → createEnv → 各 family register(reg, env) → 按 TOOL_ORDER 排序。
 * 不 import @deepseek-ai/dsh-tools：index.js 负责 defineTool / ctx.tools.register，
 * tests/host.mjs 可以直接 import createToolSpecs 做无宿主依赖的工具面测试。
 * VERSION / T / 回执格式化 / 助手仍从这里 re-export，旧 import 路径不变。
 */
import { VERSION, T } from './tools/_constants.js';
import { losslessSanitize, guardToolExecute, capText } from './sanitize.js';
import { createEnv } from './tools/_env.js';
import { registerHealth } from './tools/health.js';
import { registerScene } from './tools/scene.js';
import { registerObjects } from './tools/objects.js';
import { registerComments } from './tools/comments.js';
import { registerAudit } from './tools/audit.js';
import { registerExport } from './tools/export.js';
import { registerSketch } from './tools/sketch.js';
import { registerSpreadsheet } from './tools/spreadsheet.js';
import { registerPartdesign } from './tools/partdesign.js';
import { registerAssembly } from './tools/assembly.js';
import { registerFem } from './tools/fem.js';
import { registerEnclosure } from './tools/enclosure.js';
import { registerCam } from './tools/cam.js';
import { registerHeadless } from './tools/headless.js';
import { registerDeliver } from './tools/deliver.js';
import { registerDeliverVerify } from './tools/deliver-verify.js';
import { asRecord, renderOne, invalidArgs, stillRunningResult, resolveExecTimeout, resolveMeasureTimeout, BOARD_PRESETS, enclosureVerdict } from './tools/_shared.js';
import { formatExportResult, formatMeasureResult, formatSketchStatus, sketchVerdict, commentFailCode, formatSpreadsheetStatus, formatPartDesignStatus, formatAssemblyInfo, formatEnclosure } from './tools/_format.js';
import { validateEnclosureArgs } from './enclosure-args.js';

export { VERSION, T };
export { BOARD_PRESETS, enclosureVerdict, invalidArgs, stillRunningResult, resolveExecTimeout, resolveMeasureTimeout, renderOne, asRecord };
export { formatExportResult, formatMeasureResult, formatSketchStatus, formatSpreadsheetStatus, formatPartDesignStatus, formatAssemblyInfo, formatEnclosure };

/** 工具注册顺序（manifest / 文档生成与测试共用；createToolSpecs 按它排序）。 */
export const TOOL_ORDER = Object.freeze([
    'fc-health',
    'fc-scene-info',
    'fc-rt-do',
    'fc-rt-see',
    'fc-audit',
    'fc-export',
    'fc-deliver',
    'fc-deliver-verify',
    'fc-rt-do-async',
    'fc-rt-job',
    'fc-obj-create',
    'fc-obj-edit',
    'fc-obj-delete',
    'fc-obj-get',
    'fc-selection',
    'fc-task-status',
    'fc-snapshot',
    'fc-restore',
    'fc-fem-run',
    'fc-parts-list',
    'fc-part-insert',
    'fc-reload-document',
    'fc-comment-create',
    'fc-comment-list',
    'fc-comment-update',
    'fc-comment-delete',
    'fc-comment-confirm',
    'fc-audit-mesh',
    'fc-mesh-repair',
    'fc-sketch',
    'fc-spreadsheet',
    'fc-partdesign',
    'fc-measure',
    'fc-launch',
    'fc-assembly',
    'fc-enclosure',
    'fc-cam',
    'fc-headless',
    'fc-techdraw-export',
    'fc-techdraw-dimension',
]);

export function createToolSpecs(ctx, config) {
    const env = createEnv(ctx, config);
    const specs = [];
    // v2.12.0：fc_deliver 等编排工具按名字调用既有工具的原始 execute（与直接调用完全同一条路径）。
    const toolExec = new Map();
    env.toolExec = toolExec;
    const reg = (key, spec) => {
        toolExec.set(spec.name, spec.execute);
        specs.push({ key, spec: { ...spec, execute: guardToolExecute(key, spec.execute) } });
    };
    // fc_health 的能力矩阵要列出「当前已注册的全部工具名」——注册完成后再读 specs。
    env.toolNames = () => specs.map((s) => s.spec.name);
    registerHealth(reg, env);
    registerScene(reg, env);
    registerObjects(reg, env);
    registerComments(reg, env);
    registerAudit(reg, env);
    registerExport(reg, env);
    registerSketch(reg, env);
    registerSpreadsheet(reg, env);
    registerPartdesign(reg, env);
    registerAssembly(reg, env);
    registerFem(reg, env);
    registerEnclosure(reg, env);
    registerCam(reg, env);
    registerHeadless(reg, env);
    // 编排工具最后注册：此时 fc_audit / fc_audit_mesh / fc_export 已进入 toolExec。
    registerDeliver(reg, env);
    registerDeliverVerify(reg, env);
    const rank = new Map(TOOL_ORDER.map((k, i) => [k, i]));
    return specs.sort((a, b) => (rank.get(a.key) ?? 999) - (rank.get(b.key) ?? 999));
}

// 测试接缝：让单测直接验证真实回执格式化 / 消毒门。
export const __internals = {
    VERSION, T, losslessSanitize, capText, renderOne, asRecord,
    resolveMeasureTimeout, resolveExecTimeout, invalidArgs, stillRunningResult, validateEnclosureArgs,
    formatExportResult, formatMeasureResult, formatSketchStatus, formatSpreadsheetStatus, formatPartDesignStatus,
    formatAssemblyInfo, formatEnclosure, enclosureVerdict, BOARD_PRESETS, sketchVerdict, commentFailCode,
};
