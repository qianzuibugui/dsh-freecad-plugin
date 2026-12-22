/**
 * dsh-freecad-plugin —— Python 脚本生成器统一入口（v2.11.0 起按 family 拆到 lib/scripts/*.js）。
 *
 * 这里只做 re-export，保持 `import { xxxScript } from '../lib/scripts.js'` 的旧调用方不变。
 * 新代码可直接 import 对应 family 文件。
 */
export { auditScript, meshAuditScript, meshRepairScript } from './scripts/audit.js';
export { measureScript } from './scripts/measure.js';
export { exportScript, techDrawScript, techDrawDimensionScript } from './scripts/export.js';
export { snapshotScript, restoreScript, reloadSafetyScript, femProbeScript, activate3DViewScript } from './scripts/doc.js';
export { sketchConstraintSpec, sketchScript } from './scripts/sketch.js';
export { spreadsheetScript } from './scripts/spreadsheet.js';
export { partDesignScript } from './scripts/partdesign.js';
export { assemblyScript } from './scripts/assembly.js';
export { enclosureScript } from './scripts/enclosure.js';
export { camScript } from './scripts/cam.js';
