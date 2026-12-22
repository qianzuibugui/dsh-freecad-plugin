/**
 * 单元测试：纯函数层（无需 FreeCAD / 无需 RPC，Electron-as-node 直接跑）。
 * 覆盖 lib/scripts.js 的 5 个脚本生成器 + lib/skill.js 的 frontmatter 解析器。
 *
 * 跑法（本机无 node on PATH，用 DSH 的 Electron 当 node）：
 *   $env:ELECTRON_RUN_AS_NODE=1
 *   & 'C:\Users\wy\AppData\Local\Programs\DeepSeek Harness\DeepSeek Harness.exe' tests\unit.mjs
 *
 * 任何断言失败 exit 1。与 e2e.mjs 互补：e2e 验通道+脚本在真实 FreeCAD 的行为，
 * 这里验脚本生成的字符串正确性（pyLit / 格式分支 / 精度注入 / 标记行）。
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync, mkdtempSync, rmSync, mkdirSync, readdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { auditScript, exportScript, snapshotScript, restoreScript, reloadSafetyScript, femProbeScript, activate3DViewScript, techDrawScript, techDrawDimensionScript, meshAuditScript, meshRepairScript, sketchScript, sketchConstraintSpec, spreadsheetScript, partDesignScript, measureScript, assemblyScript, enclosureScript } from '../lib/scripts.js';
import { parseSkillFrontmatter, readBundledSkill } from '../lib/skill.js';
import { losslessSanitize, guardToolExecute, capText } from '../lib/sanitize.js';
import { findPython, pingDaemons, createUtf8Stream, __test as rpcTest } from '../lib/rpc.js';
import { probePort, freecadExeCandidates, findFreeCADExe, formatLaunchReport, addonDirCandidates, detectAddonDir, isLegacyAddonDir } from '../lib/launch.js';
import { applyEnvelope, classifyReceipt, rpcFailCode, CODES, isKnownCode } from '../lib/envelope.js';
import { ok, fail } from '../lib/receipt.js';
import { createToolSpecs, __internals } from '../lib/tool-specs.js';
import { validateEnclosureArgs } from '../lib/enclosure-args.js';
import { buildCapabilityMatrix, formatCapabilityMatrix, EXPORT_FORMATS, ADDON_WRITE_TOOLS } from '../lib/capabilities.js';
import { WRITE_TOOLS as MANIFEST_WRITE_TOOLS } from '../lib/manifest.js';
import { HEADLESS_MARKER, parseHeadlessMarker, buildHeadlessScript, freecadCmdCandidates, findFreecadCmd, __resetFreecadCmdCache, probeFreecadCmd, headlessRun, headlessFailCode } from '../lib/headless.js';
import { diagnoseSetup, SETUP_MIN_NODE_MAJOR } from '../lib/setup-doctor.js';
import { probeFemToolchain, createFemProbeCache, FEM_PROBE_TTL_MS } from '../lib/tools/_fem-probe.js';
import { verifyManifest, sha256File, md5File } from '../lib/deliver-integrity.js';
import { validateCamArgs, CAM_FEED_DEFAULTS } from '../lib/cam-args.js';
import { camScript } from '../lib/scripts/cam.js';
import { planCleanOut, cleanOut } from '../scripts/clean-out.mjs';
import net from 'node:net';

const here = path.dirname(fileURLToPath(import.meta.url));
let passed = 0;
const failures = [];
const t = (name, fn) => {
    try {
        fn();
        passed++;
        console.error('✓ ' + name);
    }
    catch (e) {
        failures.push(name + ': ' + (e && e.message ? e.message : String(e)));
        console.error('✗ ' + name);
    }
};

// ── scripts.js: auditScript ──
t('audit: FC_AUDIT_JSON 标记', () => assert.ok(auditScript().includes('FC_AUDIT_JSON')));
t('audit: 遍历文档与对象', () => {
    const s = auditScript();
    assert.ok(s.includes('FreeCAD.listDocuments()'));
    assert.ok(s.includes('doc.Objects'));
});
t('audit: 无实体时体积为 None', () => assert.ok(auditScript().includes('if e["solids"] else None')));
t('audit: 忽略草图/基准/Origin 辅助对象 + isNull 容错', () => {
    const s = auditScript();
    assert.ok(s.includes('HELPER_TYPES'));
    assert.ok(s.includes('Sketcher::SketchObject'));
    assert.ok(s.includes('except Exception:'));
});
t('audit: docName 限定文档（v2.12.0）', () => {
    const s = auditScript({ docName: 'FlangeDoc' });
    assert.ok(s.includes('docname = "FlangeDoc"'));
    assert.ok(s.includes('if docname and doc.Name != docname:'));
    assert.ok(auditScript().includes('docname = None'));
});

// ── scripts.js: exportScript ──
t('export: step 分支走 Part.export + .stp', () => {
    const s = exportScript({ fmt: 'step' });
    assert.ok(s.includes('Part.export(objs, out)'));
    assert.ok(s.includes('ext = "stp" if fmt == "step" else fmt'));
});
t('export: glb 分支走 ImportGui', () =>
    assert.ok(exportScript({ fmt: 'glb' }).includes('ImportGui.export(objs, out)')));
t('export: stl 分支用 ld/ad 网格化', () => {
    const s = exportScript({ fmt: 'stl' });
    assert.ok(s.includes('MeshPart.meshFromShape'));
    assert.ok(s.includes('LinearDeflection=ld'));
    assert.ok(s.includes('AngularDeflection=ad'));
});
t('export: 3mf 分支走 Mesh.export', () =>
    assert.ok(exportScript({ fmt: '3mf' }).includes('Mesh.export(objs, out)')));
t('export: 默认精度 0.1 / 0.5', () => {
    const s = exportScript({ fmt: 'stl' });
    assert.ok(s.includes('ld = 0.1'));
    assert.ok(s.includes('ad = 0.5'));
});
t('export: 自定义精度注入', () => {
    const s = exportScript({ fmt: 'stl', linearDeflection: 0.05, angularDeflection: 0.2 });
    assert.ok(s.includes('ld = 0.05'));
    assert.ok(s.includes('ad = 0.2'));
});
t('export: 非法精度落默认', () => {
    const s = exportScript({ fmt: 'stl', linearDeflection: 'garbage', angularDeflection: -1 });
    assert.ok(s.includes('ld = 0.1'));
    assert.ok(s.includes('ad = 0.5'));
});
t('export: null docName → None', () =>
    assert.ok(exportScript({ docName: null }).includes('docname = None')));
t('export: 字符串 docName 带引号', () =>
    assert.ok(exportScript({ docName: 'flange' }).includes('docname = "flange"')));
t('export: outPath 透传', () =>
    assert.ok(exportScript({ outPath: '/tmp/x.glb' }).includes('out = "/tmp/x.glb"')));
t('export: objNames 为 JSON 数组', () =>
    assert.ok(exportScript({ objNames: ['A', 'B'] }).includes('names = ["A","B"]')));
t('export: JSON + ERR 标记齐全', () => {
    const s = exportScript({});
    assert.ok(s.includes('FC_EXPORT_JSON'));
    assert.ok(s.includes('FC_EXPORT_ERR'));
});

// ── scripts.js: snapshotScript / restoreScript ──
t('snapshot: 标记 + saveCopy + docname None', () => {
    const s = snapshotScript({});
    assert.ok(s.includes('FC_SNAPSHOT_JSON'));
    assert.ok(s.includes('FC_SNAPSHOT_ERR'));
    assert.ok(s.includes('saveCopy'));
    assert.ok(s.includes('docname = None'));
});
t('restore: 标记 + open(snap) + snapPath 透传', () => {
    const s = restoreScript({ snapPath: '/tmp/s.FCStd' });
    assert.ok(s.includes('FC_RESTORE_JSON'));
    assert.ok(s.includes('FC_RESTORE_ERR'));
    assert.ok(s.includes('FreeCAD.open(snap)'));
    assert.ok(s.includes('snap = "/tmp/s.FCStd"'));
});
t('restore: force 参数透传（默认 False）', () => {
    assert.ok(restoreScript({ snapPath: '/tmp/s.FCStd' }).includes('force = False'));
    assert.ok(restoreScript({ snapPath: '/tmp/s.FCStd', force: true }).includes('force = True'));
});
t('restore: 安全快照失败默认中止的守卫存在', () => {
    const s = restoreScript({ snapPath: '/tmp/s.FCStd' });
    assert.ok(s.includes('target is not None and safety is None and not force'));
    assert.ok(s.includes('已中止恢复'));
});
t('reloadSafety: 标记 + saveCopy + 未存盘拒绝', () => {
    const s = reloadSafetyScript({ docName: 'Doc' });
    assert.ok(s.includes('FC_RELOADSAFE_JSON'));
    assert.ok(s.includes('FC_RELOADSAFE_ERR'));
    assert.ok(s.includes('saveCopy'));
    assert.ok(s.includes('文档未存盘'));
});

// ── scripts.js: femProbeScript ──
t('femProbe: 标记 + ccx/gmsh/home 探测', () => {
    const s = femProbeScript();
    assert.ok(s.includes('FC_FEM_PROBE'));
    assert.ok(s.includes('getHomePath'));
    assert.ok(s.includes('shutil.which'));
    assert.ok(s.includes('"ccx"'));
    assert.ok(s.includes('"gmsh"'));
});

// ── scripts.js: activate3DViewScript 切回 3D ──
t('activate3D: 标记 + activateView("Gui::View3DInventor") 调用', () => {
    const s = activate3DViewScript();
    assert.ok(s.includes('FC_ACTIVATE3D_JSON'));
    assert.ok(s.includes('FC_ACTIVATE3D_ERR'));
    assert.ok(s.includes('FreeCADGui.activateView("Gui::View3DInventor", False)'));
});

// ── scripts.js: TechDraw 工程图（v2.10.0 恢复自 v0.11.0）──
t('techdraw: 标记 + 建页/视图/导出调用 + 切回 3D（成功 + 失败两路）', () => {
    const s = techDrawScript({});
    assert.ok(s.includes('FC_TECHDRAW_JSON'));
    assert.ok(s.includes('FC_TECHDRAW_ERR'));
    assert.ok(s.includes('TechDraw::DrawPage'));
    assert.ok(s.includes('TechDraw::DrawSVGTemplate'));
    assert.ok(s.includes('TechDraw::DrawViewPart'));
    assert.ok(s.includes('TechDrawGui.exportPageAsPdf(page, out)'));
    assert.ok(s.includes('TechDrawGui.exportPageAsSvg(page, out)'));
    assert.ok(s.includes('vp.doubleClicked()'));
    assert.ok(s.includes('FreeCADGui.updateGui()'));
    assert.ok(s.includes('FreeCADGui.activateView("Gui::View3DInventor", False)'));
    // 成功路径在 print FC_TECHDRAW_JSON 之前、失败路径在末尾 print FC_TECHDRAW_ERR 之前各有一处。
    const jIdx = s.lastIndexOf('FC_TECHDRAW_JSON');
    const eIdx = s.lastIndexOf('FC_TECHDRAW_ERR');
    assert.ok(s.lastIndexOf('activateView', jIdx) > s.indexOf('exportPageAsSvg'));
    assert.ok(s.lastIndexOf('activateView', eIdx) > jIdx);
});
t('techdraw: pageName → 已有页面模式 + views/scale/title/template/outPath 透传', () => {
    const p = techDrawScript({ pageName: 'Page_1' });
    assert.ok(p.includes('page_name = "Page_1"'));
    assert.ok(p.includes('if page_name:'));
    assert.ok(p.includes('doc.getObject(page_name)'));
    assert.ok(p.includes('made = [o.Name for o in page.Views'));
    const s = techDrawScript({
        docName: 'flange', objNames: ['Flange'], views: ['front', 'top'], scale: 0.5,
        fmt: 'svg', outPath: '/tmp/a.svg', baseDir: '/tmp/exports', templateName: 'ISO/A4_Landscape_TD.svg',
        title: '法兰盘',
    });
    assert.ok(s.includes('docname = "flange"'));
    assert.ok(s.includes('names = ["Flange"]'));
    assert.ok(s.includes('views = ["front","top"]'));
    assert.ok(s.includes('scale = 0.5'));
    assert.ok(s.includes('fmt = "svg"'));
    assert.ok(s.includes('out = "/tmp/a.svg"'));
    assert.ok(s.includes('base_dir = "/tmp/exports"'));
    assert.ok(s.includes('template_name = "ISO/A4_Landscape_TD.svg"'));
    assert.ok(s.includes('title = "法兰盘"'));
});
t('dim: 标记 + dtype + refs 透传 + 自动定位锚点', () => {
    const s = techDrawDimensionScript({ type: 'DistanceX', refs: ['Vertex0', 'Vertex2'] });
    assert.ok(s.includes('FC_DIM_JSON'));
    assert.ok(s.includes('FC_DIM_ERR'));
    assert.ok(s.includes('dtype = "DistanceX"'));
    assert.ok(s.includes('refs = ["Vertex0","Vertex2"]'));
    assert.ok(s.includes('dim.References2D = [(view, r) for r in refs]'));
    assert.ok(s.includes('dim.getLinearPoints()'));
    assert.ok(s.includes('float(getattr(view.X, "Value", view.X))'));
    assert.ok(s.includes('offset = 12'));
});
t('dim: x/y 透传 + 缺省 None', () => {
    const s = techDrawDimensionScript({ x: 100, y: 50 });
    assert.ok(s.includes('dim_x = 100'));
    assert.ok(s.includes('dim_y = 50'));
    const s2 = techDrawDimensionScript({});
    assert.ok(s2.includes('dim_x = None'));
    assert.ok(s2.includes('dim_y = None'));
});
t('dim: FormatSpec / MeasureType / label / offset 透传', () => {
    const s = techDrawDimensionScript({ fmt: '%.1w', measureType: 'True', label: 'DimA', offset: 5 });
    assert.ok(s.includes('fmt_spec = "%.1w"'));
    assert.ok(s.includes('measure_type = "True"'));
    assert.ok(s.includes('label = "DimA"'));
    assert.ok(s.includes('offset = 5'));
});

// ── scripts.js: meshAuditScript / meshRepairScript ──
t('mesh audit: 标记 + 检查项齐全', () => {
    const s = meshAuditScript({});
    assert.ok(s.includes('FC_MESHAUDIT_JSON'));
    assert.ok(s.includes('FC_MESHAUDIT_ERR'));
    assert.ok(s.includes('isSolid()'));
    assert.ok(s.includes('hasNonManifolds()'));
    assert.ok(s.includes('hasSelfIntersections()'));
});
t('mesh audit: object / stl path / 精度透传', () => {
    const s = meshAuditScript({ objName: 'Box' });
    assert.ok(s.includes('obj_name = "Box"'));
    assert.ok(s.includes('stl_path = None'));
    assert.ok(meshAuditScript({ stlPath: '/tmp/x.stl' }).includes('stl_path = "/tmp/x.stl"'));
    const s2 = meshAuditScript({ ld: 0.05, ad: 0.2 });
    assert.ok(s2.includes('ld = 0.05'));
    assert.ok(s2.includes('ad = 0.2'));
});
t('mesh repair: 标记 + 修复步骤 + 默认新名', () => {
    const s = meshRepairScript({ objName: 'Bad' });
    assert.ok(s.includes('FC_MESHREPAIR_JSON'));
    assert.ok(s.includes('FC_MESHREPAIR_ERR'));
    assert.ok(s.includes('removeDuplicatedPoints'));
    assert.ok(s.includes('harmonizeNormals'));
    assert.ok(s.includes('fillupHoles'));
    assert.ok(s.includes('new_name = None'));
    assert.ok(s.includes('obj_name = "Bad"'));
});
t('mesh repair: newName / stlOut / holeLength 透传', () => {
    const s = meshRepairScript({ objName: 'Bad', newName: 'Good', stlOutPath: '/tmp/x.stl', holeLength: 50 });
    assert.ok(s.includes('new_name = "Good"'));
    assert.ok(s.includes('stl_out = "/tmp/x.stl"'));
    assert.ok(s.includes('hole_length = 50'));
});

// ── scripts.js: sketchScript / sketchConstraintSpec（v0.14.0）──
t('sketch: FC_SKETCH_JSON / ERR 标记 + 默认 action status', () => {
    const s = sketchScript({});
    assert.ok(s.includes('FC_SKETCH_JSON'));
    assert.ok(s.includes('FC_SKETCH_ERR'));
    assert.ok(s.includes('action = "status"'));
    assert.ok(s.includes('sk_name = None'));
});
t('sketch: create / add 的 action 与 sketch 名透传', () => {
    const s = sketchScript({ action: 'create', sketchName: 'Rect' });
    assert.ok(s.includes('action = "create"'));
    assert.ok(s.includes('sk_name = "Rect"'));
    assert.ok(sketchScript({ action: 'add' }).includes('action = "add"'));
});
t('sketch: geometry / constraints JSON 经 json.loads 透传', () => {
    const s = sketchScript({
        action: 'add',
        geometry: [{ type: 'rect', at: [0, 0], width: 20, height: 30 }],
        constraints: [{ type: 'Horizontal', args: [0] }],
    });
    assert.ok(s.includes('geom_spec = json.loads('));
    assert.ok(s.includes('cons_spec = json.loads('));
    assert.ok(s.includes('\\"type\\":\\"rect\\"'));
    assert.ok(s.includes('\\"type\\":\\"Horizontal\\"'));
});
t('sketch: set_datum / delete_constraint 的 index / value 透传', () => {
    const s = sketchScript({ action: 'set_datum', index: 9, value: 30 });
    assert.ok(s.includes('cindex = 9'));
    assert.ok(s.includes('cvalue = 30'));
    const s2 = sketchScript({ action: 'set_datum', index: 'width', value: '30 mm' });
    assert.ok(s2.includes('cindex = "width"'));
    assert.ok(s2.includes('cvalue = "30 mm"'));
    assert.ok(sketchScript({ action: 'delete_constraint', index: 10 }).includes('cindex = 10'));
});
t('sketch: 几何类型分派齐全 + 面积走 Part.Face(wire)', () => {
    const s = sketchScript({});
    for (const k of ['"line"', '"rect"', '"circle"', '"arc"', '"point"', '"polyline"'])
        assert.ok(s.includes(k), k);
    assert.ok(s.includes('Part.LineSegment'));
    assert.ok(s.includes('Part.ArcOfCircle'));
    assert.ok(s.includes('Part.Face(w).Area'));
});
t('sketch: DoF / FullyConstrained / 冲突冗余索引 / solve 码字段', () => {
    const s = sketchScript({});
    for (const k of ['"dof"', 'fully_constrained', 'conflicting', 'redundant', 'partially_redundant', 'malformed', 'sk.solve()'])
        assert.ok(s.includes(k), k);
});
t('sketch: set_datum 用 FreeCAD.Units.Quantity（不依赖全局 App）', () => {
    const s = sketchScript({ action: 'set_datum', index: 0, value: '30 mm' });
    assert.ok(s.includes('FreeCAD.Units.Quantity'));
    assert.equal(s.includes('App.Units.Quantity'), false);
});
t('sketch constraint: args 原样透传', () => {
    assert.deepEqual(sketchConstraintSpec({ type: 'Coincident', args: [0, 2, 1, 1] }), { type: 'Coincident', args: [0, 2, 1, 1] });
});
t('sketch constraint: Coincident 命名 a/b → args', () => {
    assert.deepEqual(sketchConstraintSpec({ type: 'Coincident', a: [0, 2], b: [1, 1] }), { type: 'Coincident', args: [0, 2, 1, 1] });
});
t('sketch constraint: Horizontal / Vertical 命名 geo → args', () => {
    assert.deepEqual(sketchConstraintSpec({ type: 'Horizontal', geo: 0 }), { type: 'Horizontal', args: [0] });
    assert.deepEqual(sketchConstraintSpec({ type: 'Vertical', geo: 3 }), { type: 'Vertical', args: [3] });
});
t('sketch constraint: DistanceX / DistanceY 命名 geo,pos,value → args', () => {
    assert.deepEqual(sketchConstraintSpec({ type: 'DistanceX', geo: 0, pos: 2, value: 20 }), { type: 'DistanceX', args: [0, 2, 20] });
    assert.deepEqual(sketchConstraintSpec({ type: 'DistanceY', geo: 1, pos: 2, value: 30 }), { type: 'DistanceY', args: [1, 2, 30] });
});
t('sketch constraint: Radius / Equal / PointOnObject', () => {
    assert.deepEqual(sketchConstraintSpec({ type: 'Radius', geo: 4, value: 5 }), { type: 'Radius', args: [4, 5] });
    assert.deepEqual(sketchConstraintSpec({ type: 'Equal', geo: 0, geo2: 2 }), { type: 'Equal', args: [0, 2] });
    assert.deepEqual(sketchConstraintSpec({ type: 'PointOnObject', geo: 0, pos: 1, geo2: -1 }), { type: 'PointOnObject', args: [0, 1, -1] });
});
t('sketch constraint: name 保留（renameConstraint 用）', () => {
    assert.deepEqual(sketchConstraintSpec({ type: 'DistanceY', geo: 1, pos: 2, value: 30, name: 'height' }),
        { type: 'DistanceY', args: [1, 2, 30], name: 'height' });
    assert.deepEqual(sketchConstraintSpec({ type: 'Horizontal', geo: 0, name: 'h0' }),
        { type: 'Horizontal', args: [0], name: 'h0' });
    assert.deepEqual(sketchConstraintSpec({ type: 'Coincident', args: [0, 1, 1, 1], name: 'c' }),
        { type: 'Coincident', args: [0, 1, 1, 1], name: 'c' });
});
t('sketch constraint: 缺 type / 不认识的写法 → 可读 Error', () => {
    assert.throws(() => sketchConstraintSpec({}), /type/);
    assert.throws(() => sketchConstraintSpec({ type: 'Frobnicate' }), /args/);
    assert.throws(() => sketchConstraintSpec(null), /对象/);
});

// ── scripts.js: spreadsheetScript（v0.15.0）──
t('spreadsheet: FC_SPREADSHEET_JSON / ERR 标记 + 默认 action status', () => {
    const s = spreadsheetScript({});
    assert.ok(s.includes('FC_SPREADSHEET_JSON'));
    assert.ok(s.includes('FC_SPREADSHEET_ERR'));
    assert.ok(s.includes('action = "status"'));
    assert.ok(s.includes('sheet_name = None'));
});
t('spreadsheet: create / sheet 名透传', () => {
    const s = spreadsheetScript({ action: 'create', sheetName: 'Params' });
    assert.ok(s.includes('action = "create"'));
    assert.ok(s.includes('sheet_name = "Params"'));
    assert.ok(s.includes('Spreadsheet::Sheet'));
});
t('spreadsheet: set cells JSON 透传（含 alias 和公式）', () => {
    const s = spreadsheetScript({
        action: 'set',
        sheetName: 'Params',
        cells: [{ cell: 'A1', value: '20', alias: 'width' }, { cell: 'B1', value: '=width*2' }],
    });
    assert.ok(s.includes('cells_spec = json.loads('));
    assert.ok(s.includes('\\"cell\\":\\"A1\\"'));
    assert.ok(s.includes('\\"alias\\":\\"width\\"'));
    assert.ok(s.includes('=width*2'));
    assert.ok(s.includes('sh.set('));
    assert.ok(s.includes('sh.setAlias('));
});
t('spreadsheet: bind object / property / expression 透传 + alias 回退', () => {
    const s = spreadsheetScript({ action: 'bind', sheetName: 'Params', object: 'Box', property: 'Length', expression: 'Params.width' });
    assert.ok(s.includes('action = "bind"'));
    assert.ok(s.includes('obj_name = "Box"'));
    assert.ok(s.includes('prop_name = "Length"'));
    assert.ok(s.includes('expression = "Params.width"'));
    assert.ok(s.includes('o.setExpression(prop_name, str(ex))'));
    const s2 = spreadsheetScript({ action: 'bind', sheetName: 'Params', object: 'Box', property: 'Length', alias: 'width' });
    assert.ok(s2.includes('expression = None'));
    assert.ok(s2.includes('alias_name = "width"'));
    assert.ok(s2.includes('ex = sh.Name + "." + alias_name'));
});
t('spreadsheet: unbind → clearExpression', () => {
    const s = spreadsheetScript({ action: 'unbind', object: 'Box', property: 'Length' });
    assert.ok(s.includes('action = "unbind"'));
    assert.ok(s.includes('o.clearExpression(prop_name)'));
});
t('spreadsheet: 回执字段（contents/value/alias/used_range/state/errors/expressions）', () => {
    const s = spreadsheetScript({});
    for (const k of ['getUsedCells()', 'getContents(cell)', 'sh.get(cell)', 'getAlias(cell)', 'getUsedRange()', 'sh.State', '"errors"', '"expressions"', 'ExpressionEngine'])
        assert.ok(s.includes(k), k);
});

// ── scripts.js: partDesignScript（v0.16.0）──
t('partdesign: FC_PARTDESIGN_JSON / ERR 标记 + 默认 action status', () => {
    const s = partDesignScript({});
    assert.ok(s.includes('FC_PARTDESIGN_JSON'));
    assert.ok(s.includes('FC_PARTDESIGN_ERR'));
    assert.ok(s.includes('action = "status"'));
    assert.ok(s.includes('body_name = None'));
    assert.ok(s.includes('PartDesign::Body'));
});
t('partdesign: create_body 的 body 名透传', () => {
    const s = partDesignScript({ action: 'create_body', bodyName: 'Flange' });
    assert.ok(s.includes('action = "create_body"'));
    assert.ok(s.includes('body_name = "Flange"'));
});
t('partdesign: add_feature 的 feature / profile / length 透传', () => {
    const s = partDesignScript({ action: 'add_feature', feature: 'pad', profile: 'Sketch', length: 10 });
    assert.ok(s.includes('action = "add_feature"'));
    assert.ok(s.includes('feature = "pad"'));
    assert.ok(s.includes('profile_name = "Sketch"'));
    assert.ok(s.includes('length = 10'));
    assert.ok(s.includes('PartDesign::Pad'));
});
t('partdesign: pocket type / reversed / midplane 透传', () => {
    const s = partDesignScript({ action: 'add_feature', feature: 'pocket', profile: 'Sketch', type: 'ThroughAll', reversed: true, midplane: true });
    assert.ok(s.includes('feat_type = "ThroughAll"'));
    assert.ok(s.includes('reversed = True'));
    assert.ok(s.includes('midplane = True'));
    assert.ok(s.includes('PartDesign::Pocket'));
});
t('partdesign: fillet radius / base 透传', () => {
    const s = partDesignScript({ action: 'add_feature', feature: 'fillet', radius: 2, base: ['Pocket', ['Edge1']] });
    assert.ok(s.includes('radius = 2'));
    assert.ok(s.includes('base_spec = json.loads('));
    assert.ok(s.includes('PartDesign::Fillet'));
    assert.ok(s.includes('UseAllEdges'));
});
t('partdesign: chamfer size / angle 透传', () => {
    const s = partDesignScript({ action: 'add_feature', feature: 'chamfer', size: 1.5, angle: 45 });
    assert.ok(s.includes('size = 1.5'));
    assert.ok(s.includes('angle = 45'));
    assert.ok(s.includes('PartDesign::Chamfer'));
});
t('partdesign: pattern originals / spacing / occurrences / direction 透传', () => {
    const s = partDesignScript({ action: 'add_feature', feature: 'pattern', originals: ['Pocket'], spacing: 10, occurrences: 3, direction: 'X_Axis' });
    assert.ok(s.includes('originals_spec = json.loads('));
    assert.ok(s.includes('spacing = 10'));
    assert.ok(s.includes('occurrences = 3'));
    assert.ok(s.includes('direction_name = "X_Axis"'));
    assert.ok(s.includes('PartDesign::LinearPattern'));
});
t('partdesign: pattern 用 Mode=Spacing + Spacings（相邻间距语义）', () => {
    const s = partDesignScript({ action: 'add_feature', feature: 'pattern', originals: ['Pocket'], spacing: 20, occurrences: 3 });
    assert.ok(s.includes('f.Mode = "Spacing"'));
    assert.ok(s.includes('f.Spacings = [float(spacing)] * (occ - 1)'));
    assert.equal(s.includes('f.Length = float(spacing)'), false);
});
t('partdesign: 重名从 Pad001 开始（unique name 不跳号）', () => {
    const s = partDesignScript({ action: 'add_feature', feature: 'pad', profile: 'Sk', length: 1 });
    assert.ok(s.includes('    i = 0'));
});
t('partdesign: 事务回滚（openTransaction / abortTransaction）', () => {
    const s = partDesignScript({ action: 'add_feature', feature: 'pad', profile: 'Sketch', length: 10 });
    assert.ok(s.includes('doc.openTransaction('));
    assert.ok(s.includes('doc.abortTransaction()'));
});
t('partdesign: 回执字段（valid / solids / volume / area / bbox / tip / group）', () => {
    const s = partDesignScript({});
    for (const k of ['"valid"', '"solids"', '"volume"', '"area"', '"bbox"', '"tip"', '"group"', 'sh.isValid()', 'sh.Volume', 'body.Tip'])
        assert.ok(s.includes(k), k);
});
t('partdesign: pattern_kind 默认 linear（v2.8.0）', () => {
    const s = partDesignScript({});
    assert.ok(s.includes('pattern_kind = "linear"'));
});
t('partdesign: pattern_kind=polar 透传 + PolarPattern / Axis / Angle / Extent（v2.8.0）', () => {
    const s = partDesignScript({ action: 'add_feature', feature: 'pattern', patternKind: 'polar', originals: ['Pocket'], angle: 360, occurrences: 4 });
    assert.ok(s.includes('pattern_kind = "polar"'));
    assert.ok(s.includes('PartDesign::PolarPattern'));
    assert.ok(s.includes('f.Axis = (axis_obj, [""])'));
    assert.ok(s.includes('f.Mode = "Extent"'));
    assert.ok(s.includes('f.Angle = ang'));
    assert.ok(s.includes('f.Occurrences = occ'));
    // polar 分支的默认轴是 Z_Axis（linear 分支才是 X_Axis）
    assert.ok(s.includes('o.Role == "Z_Axis"'));
    // angle 范围校验在 Python 端（host 层也拦一份）
    assert.ok(s.includes('0.0 < ang <= 360.0'));
});
t('partdesign template: flange 参数透传 + 模板函数 / 事务（v2.12.0）', () => {
    const s = partDesignScript({
        action: 'template', template: 'flange',
        templateParams: { outer_dia: 100, inner_dia: 20, thickness: 12, bolt_count: 6, bolt_circle_dia: 75, bolt_dia: 6 },
    });
    assert.ok(s.includes('action = "template"'));
    assert.ok(s.includes('template = "flange"'));
    assert.ok(s.includes('\\"outer_dia\\":100'));
    assert.ok(s.includes('def _pd_tpl_flange(doc):'));
    assert.ok(s.includes('PartDesign::AdditiveCylinder'));
    assert.ok(s.includes('PartDesign::SubtractiveCylinder'));
    assert.ok(s.includes('PartDesign::PolarPattern'));
    assert.ok(s.includes('out["template"] = "flange"'));
    assert.ok(s.includes('out["params"]'));
    assert.ok(s.includes('doc.openTransaction("fc_partdesign:template:" + template)'));
    assert.ok(s.includes('doc.abortTransaction()'));
});
t('partdesign template: bracket 参数透传 + 底板 / 立壁 / 安装孔（v2.12.0）', () => {
    const s = partDesignScript({
        action: 'template', template: 'bracket',
        templateParams: { length: 70, width: 45, height: 50, thickness: 5, hole_count: 3, hole_dia: 7 },
    });
    assert.ok(s.includes('template = "bracket"'));
    assert.ok(s.includes('\\"length\\":70'));
    assert.ok(s.includes('def _pd_tpl_bracket(doc):'));
    assert.ok(s.includes('PartDesign::AdditiveBox'));
    assert.ok(s.includes('"BracketBase"'));
    assert.ok(s.includes('"BracketWall"'));
    assert.ok(s.includes('"BracketHole"'));
    assert.ok(s.includes('out["template"] = "bracket"'));
});
t('partdesign template: 默认值（flange 80/10；bracket 60/40/40/6/6/2）与校验分支', () => {
    const f = partDesignScript({ action: 'template', template: 'flange' });
    for (const k of ['_pd_tpl_num("outer_dia", 80.0)', '_pd_tpl_num("thickness", 10.0)', '_pd_tpl_int("bolt_count", 0)'])
        assert.ok(f.includes(k), 'flange ' + k);
    const b = partDesignScript({ action: 'template', template: 'bracket' });
    for (const k of ['_pd_tpl_num("length", 60.0)', '_pd_tpl_num("width", 40.0)', '_pd_tpl_num("height", 40.0)', '_pd_tpl_num("thickness", 6.0)', '_pd_tpl_int("hole_count", 2)'])
        assert.ok(b.includes(k), 'bracket ' + k);
    assert.ok(f.includes('bolt_count 上限 64'));
    assert.ok(f.includes('bolt_circle_dia + bolt_dia < outer_dia'));
    assert.ok(b.includes('height 必须 > thickness'));
    assert.ok(b.includes('hole_count 上限 8'));
});
t('partdesign template: plate 参数透传 + 四角孔 / 中心孔 / 事务（v2.14.0）', () => {
    const s = partDesignScript({
        action: 'template', template: 'plate',
        templateParams: { length: 90, width: 50, thickness: 8, hole_dia: 5, hole_inset: 10, center_bore_dia: 12 },
    });
    assert.ok(s.includes('template = "plate"'));
    assert.ok(s.includes('\\"length\\":90'));
    assert.ok(s.includes('def _pd_tpl_plate(doc):'));
    assert.ok(s.includes('PartDesign::AdditiveBox'));
    assert.ok(s.includes('"PlateBase"'));
    assert.ok(s.includes('"PlateHole"'));
    assert.ok(s.includes('"PlateCenterBore"'));
    assert.ok(s.includes('out["template"] = "plate"'));
    assert.ok(s.includes('doc.openTransaction("fc_partdesign:template:" + template)'));
    assert.ok(s.includes('doc.abortTransaction()'));
});
t('partdesign template: standoff 参数透传 + 实心 / 通孔分支（v2.14.0）', () => {
    const s = partDesignScript({
        action: 'template', template: 'standoff',
        templateParams: { outer_dia: 12, inner_dia: 5, height: 15 },
    });
    assert.ok(s.includes('template = "standoff"'));
    assert.ok(s.includes('\\"outer_dia\\":12'));
    assert.ok(s.includes('def _pd_tpl_standoff(doc):'));
    assert.ok(s.includes('PartDesign::AdditiveCylinder'));
    assert.ok(s.includes('"StandoffBody"'));
    assert.ok(s.includes('"StandoffBore"'));
    assert.ok(s.includes('out["template"] = "standoff"'));
});
t('partdesign template: plate / standoff 默认值与校验分支（v2.14.0）', () => {
    const p = partDesignScript({ action: 'template', template: 'plate' });
    for (const k of ['_pd_tpl_num("length", 80.0)', '_pd_tpl_num("width", 60.0)', '_pd_tpl_num("thickness", 6.0)', '_pd_tpl_num("hole_dia", 6.0)', '_pd_tpl_num("hole_inset", 8.0)'])
        assert.ok(p.includes(k), 'plate ' + k);
    assert.ok(p.includes('2 × hole_inset > hole_dia'));
    assert.ok(p.includes('center_bore_dia 须 < min(length, width)'));
    const so = partDesignScript({ action: 'template', template: 'standoff' });
    for (const k of ['_pd_tpl_num("outer_dia", 10.0)', '_pd_tpl_num("height", 12.0)'])
        assert.ok(so.includes(k), 'standoff ' + k);
    assert.ok(so.includes('0 ≤ inner_dia < outer_dia'));
});
t('partdesign: formatPartDesignStatus 显示 template / params（v2.12.0）', () => {
    const text = __internals.formatPartDesignStatus({
        body: 'Flange', valid: true, solids: 1, volume: 41186.28, area: 7000, bbox: [80, 80, 10],
        faces: 20, tip: 'FlangeBoltPattern', group: ['FlangeDisk'], template: 'flange',
        params: { outer_dia: 80, thickness: 10, bolt_count: 4 }, created: true,
    });
    assert.ok(text.includes('template flange'));
    assert.ok(text.includes('"outer_dia":80'));
});
t('export: iges / brep 走 Part.export + Part.read 回读（v2.8.0）', () => {
    for (const fmt of ['iges', 'brep']) {
        const s = exportScript({ fmt });
        assert.ok(s.includes('fmt in ("step", "iges", "brep")'), fmt + ': 导出/回读分支');
        assert.ok(s.includes('Part.export(objs, out)'), fmt + ': Part.export');
        assert.ok(s.includes('Part.read(out)'), fmt + ': Part.read 回读');
    }
    // IGES 曲面制：structure_ok 豁免 solids（同 glb）；BREP 严格体积（同 step）
    const ig = exportScript({ fmt: 'iges' });
    assert.ok(ig.includes('fmt in ("glb", "iges")'));
    assert.ok(ig.includes('fmt not in ("glb", "iges")'));
    const br = exportScript({ fmt: 'brep' });
    assert.ok(br.includes('fmt in ("step", "brep")'));
});

// ── 生成脚本语法门：全部 *Script() 产物交给 python -m py_compile ──
t('py_compile: 全部生成脚本语法通过', () => {
    const py = findPython();
    const tmp = mkdtempSync(path.join(os.tmpdir(), 'fc-pycompile-'));
    try {
        const scripts = {
            audit: auditScript(),
            exportStep: exportScript({ fmt: 'step' }),
            exportStl: exportScript({ fmt: 'stl', linearDeflection: 0.05, angularDeflection: 0.3 }),
            exportGlb: exportScript({ fmt: 'glb' }),
            export3mf: exportScript({ fmt: '3mf' }),
            exportIges: exportScript({ fmt: 'iges' }),
            exportBrep: exportScript({ fmt: 'brep' }),
            snapshot: snapshotScript({ docName: 'Doc', label: 'x' }),
            restore: restoreScript({ snapPath: '/tmp/x.FCStd', docName: 'Doc' }),
            femProbe: femProbeScript(),
            activate3D: activate3DViewScript(),
            meshAudit: meshAuditScript({ docName: 'Doc', objName: 'Box' }),
            meshRepair: meshRepairScript({ objName: 'Box', newName: 'BoxFixed' }),
            sketch: sketchScript({
                action: 'add', sketchName: 'Sk',
                geometry: [{ type: 'rect', at: [0, 0], width: 10, height: 10 }],
                constraints: [{ type: 'Horizontal', args: [0] }],
            }),
            spreadsheet: spreadsheetScript({
                action: 'set', sheetName: 'Params',
                cells: [{ cell: 'A1', value: '20', alias: 'width' }],
            }),
            partDesign: partDesignScript({ action: 'add_feature', feature: 'pad', profile: 'Sk', length: 10 }),
            partDesignPolar: partDesignScript({ action: 'add_feature', feature: 'pattern', patternKind: 'polar', originals: ['Pocket'], angle: 360, occurrences: 4 }),
            measure: measureScript({ action: 'distance', a: 'Box.Face1', b: 'Box.Face2' }),
            assembly: assemblyScript({
                action: 'add_joint', jointName: 'J1', jointType: 'Revolute', part1: 'Base', part2: 'Crank',
                point1: [10, 8, 4], point2: [0, 6, -4], ref1: 'Face6', ref2: 'Face1',
            }),
            assemblyDry: assemblyScript({ action: 'add_joint', jointName: 'J1', jointType: 'Fixed', part1: 'A', part2: 'B', dryRun: true }),
            enclosure: enclosureScript({ boardW: 85, boardH: 56, pitchX: 58, pitchY: 49, ports: { front: [["usbc", 11.5]], left: [["eth", 42]] } }),
            enclosureDry: enclosureScript({ boardW: 85, boardH: 56, pitchX: 58, pitchY: 49, dryRun: true }),
            sketchDry: sketchScript({ action: 'add', sketchName: 'Sk', dryRun: true }),
            spreadsheetDry: spreadsheetScript({ action: 'set', sheetName: 'Params', cells: [{ cell: 'A1', value: '1' }], dryRun: true }),
            partDesignDry: partDesignScript({ action: 'add_feature', feature: 'pad', profile: 'Sk', length: 10, dryRun: true }),
        };
        for (const [name, code] of Object.entries(scripts)) {
            const f = path.join(tmp, name + '.py');
            writeFileSync(f, code, 'utf8');
            const r = spawnSync(py, ['-m', 'py_compile', f], { encoding: 'utf8' });
            assert.equal(r.status, 0, name + ': ' + String(r.stderr || r.stdout).slice(0, 300));
        }
    }
    finally {
        rmSync(tmp, { recursive: true, force: true });
    }
});

// ── skill.js: parseSkillFrontmatter ──
t('skill: 解析 name/description/body', () => {
    const { meta, body } = parseSkillFrontmatter('---\nname: foo-bar\ndescription: hello\n---\nBODY');
    assert.equal(meta.name, 'foo-bar');
    assert.equal(meta.description, 'hello');
    assert.equal(body, 'BODY');
});
t('skill: 去引号', () => {
    const { meta } = parseSkillFrontmatter('---\nname: "foo"\n---\nx');
    assert.equal(meta.name, 'foo');
});
t('skill: 缩进续行合并', () => {
    const { meta } = parseSkillFrontmatter('---\ndesc: line1\n  line2\n---\nx');
    assert.equal(meta.desc, 'line1 line2');
});
t('skill: 无 frontmatter → 空 meta', () => {
    const { meta, body } = parseSkillFrontmatter('just text');
    assert.deepEqual(meta, {});
    assert.equal(body, 'just text');
});
t('skill: 真实 SKILL.md frontmatter 合法', () => {
    const raw = readFileSync(path.join(here, '..', 'skills', 'freecad-modeling', 'SKILL.md'), 'utf8');
    const { meta } = parseSkillFrontmatter(raw);
    assert.equal(meta.name, 'freecad-modeling');
    assert.ok(meta.description && meta.description.length > 0);
});
t('skill: readBundledSkill 每次读盘——改文件后立刻读到新内容（不缓存旧正文）', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'fc-skill-'));
    const file = path.join(dir, 'SKILL.md');
    try {
        writeFileSync(file, '---\nname: fresh-skill\ndescription: v1\n---\nBODY v1');
        const a = readBundledSkill(file);
        assert.equal(a.description, 'v1');
        assert.equal(a.content, 'BODY v1');
        writeFileSync(file, '---\nname: fresh-skill\ndescription: v2\n---\nBODY v2');
        const b = readBundledSkill(file);
        assert.equal(b.description, 'v2', '改文件后应读到新 description');
        assert.equal(b.content, 'BODY v2', '改文件后应读到新正文');
        assert.equal(readBundledSkill(path.join(dir, 'missing.md')), null, '缺失文件 → null');
    }
    finally {
        rmSync(dir, { recursive: true, force: true });
    }
});

// ── sanitize.js: losslessSanitize 出口门（同步）──
t('sanitize: NaN→null + fix 记录', () => {
    const { value, fixes } = losslessSanitize({ text: 'x', m: NaN });
    assert.equal(value.m, null);
    assert.ok(fixes.some((f) => f.includes('NaN')));
});
t('sanitize: undefined→null', () => {
    const { value } = losslessSanitize({ a: undefined });
    assert.equal(value.a, null);
});
t('sanitize: -0→0', () => {
    const { value, fixes } = losslessSanitize({ z: -0 });
    assert.equal(Object.is(value.z, -0), false);
    assert.equal(value.z, 0);
    assert.ok(fixes.some((f) => f.includes('-0')));
});
t('sanitize: ±Infinity→null', () => {
    const { value } = losslessSanitize({ i: Infinity, j: -Infinity });
    assert.equal(value.i, null);
    assert.equal(value.j, null);
});
t('sanitize: 良构回执原样透传 + 无 fix', () => {
    const receipt = { text: '✓ done', image: { attachmentId: 'a1', mediaType: 'image/png', bytes: 123, width: 10, height: 20 } };
    const { value, fixes } = losslessSanitize(receipt);
    assert.equal(value.text, '✓ done');
    assert.deepEqual(value.image, receipt.image);
    assert.equal(fixes.length, 0);
});
t('sanitize: 嵌套 + 数组消毒', () => {
    const { value, fixes } = losslessSanitize({ box: { w: NaN }, list: [1, Infinity, 3] });
    assert.equal(value.box.w, null);
    assert.equal(value.list[1], null);
    assert.equal(value.list[0], 1);
    assert.ok(fixes.length >= 2);
});
t('sanitize: bigint→string, function→null', () => {
    const { value } = losslessSanitize({ b: 10n, f: () => {} });
    assert.equal(value.b, '10');
    assert.equal(value.f, null);
});
t('sanitize: 循环引用→null 不死循环', () => {
    const o = { name: 'x' };
    o.self = o;
    const { value } = losslessSanitize(o);
    assert.equal(value.name, 'x');
    assert.equal(value.self, null);
});
t('sanitize: 共享引用不是循环（DAG 正常复制）', () => {
    const shared = [1, 2];
    const { value, fixes } = losslessSanitize({ x: shared, y: shared });
    assert.deepEqual(value.x, [1, 2]);
    assert.deepEqual(value.y, [1, 2]);
    assert.equal(fixes.length, 0);
});
t('sanitize: capText 截断并幂等', () => {
    const once = capText('x'.repeat(20000));
    assert.ok(once.length < 20000);
    assert.ok(once.includes('回执已截断'));
    assert.equal(capText(once), once);
});

// ── sanitize.js: guardToolExecute 包装（异步，收集后统一 await）──
const asyncQueue = [];
const ta = (name, fn) => asyncQueue.push([name, fn]);
ta('guard: 良构回执原样透传（不附注）', async () => {
    const origWarn = console.warn;
    let warned = false;
    console.warn = () => { warned = true; };
    try {
        const receipt = { text: '✓ ok', image: { attachmentId: 'a', mediaType: 'image/png', bytes: 5, width: 1, height: 1 } };
        const wrapped = guardToolExecute('fc-ok', async () => receipt);
        const value = await wrapped({}, {});
        assert.equal(value.text, '✓ ok');
        assert.deepEqual(value.image, receipt.image);
        assert.equal(warned, false);
    }
    finally {
        console.warn = origWarn;
    }
});
ta('guard: 消毒并附注到 text', async () => {
    const origWarn = console.warn, origErr = console.error;
    let warned = '';
    console.warn = (s) => { warned = String(s); };
    console.error = () => {};
    try {
        const wrapped = guardToolExecute('fc-test', async () => ({ text: 'hello', m: NaN }));
        const value = await wrapped({}, {});
        assert.ok(value.text.startsWith('hello'));
        assert.ok(value.text.includes('回执已消毒'));
        assert.equal(value.m, null);
        assert.ok(warned.includes('fc-test'));
    }
    finally {
        console.warn = origWarn;
        console.error = origErr;
    }
});
ta('guard: 异常折成可读回执', async () => {
    const origErr = console.error;
    console.error = () => {};
    try {
        const wrapped = guardToolExecute('fc-boom', async () => { throw new Error('kaboom'); });
        const value = await wrapped({}, {});
        assert.ok(value.text.includes('✗'));
        assert.ok(value.text.includes('kaboom'));
        assert.ok(value.text.includes('fc_health'));
    }
    finally {
        console.error = origErr;
    }
});
ta('guard: 长回执统一截断（所有工具出口）', async () => {
    const wrapped = guardToolExecute('fc-long', async () => ({ text: 'x'.repeat(20000) }));
    const value = await wrapped({}, {});
    assert.ok(value.text.length < 20000);
    assert.ok(value.text.includes('回执已截断'));
});

// ── launch.js: fc_launch 支撑层（纯函数 + 本地探端口）──
t('launch: freecadExeCandidates config 覆盖排第一且为数组', () => {
    const list = freecadExeCandidates('D:\\somewhere\\FreeCAD.exe');
    assert.ok(Array.isArray(list));
    assert.equal(list[0], 'D:\\somewhere\\FreeCAD.exe');
});
t('launch: findFreeCADExe 命中 config 路径（source=config.freecadExe）', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'fc-launch-'));
    try {
        const hit = findFreeCADExe(dir);
        assert.ok(hit, '应命中存在的 config 路径');
        assert.equal(hit.path, dir);
        assert.equal(hit.source, 'config.freecadExe');
    }
    finally {
        rmSync(dir, { recursive: true, force: true });
    }
});
t('launch: formatLaunchReport ready（诊断已就绪，无需启动）', () => {
    const s = formatLaunchReport({ state: 'ready', host: '127.0.0.1', port: 9875, addonVersion: '0.1.34', protocol: 7 });
    assert.ok(s.includes('已在运行'));
    assert.ok(s.includes('无需启动'));
    assert.ok(s.includes('0.1.34'));
});
t('launch: formatLaunchReport not_running（launch=true 指引 + exe 缺失提示）', () => {
    const s = formatLaunchReport({ state: 'not_running', host: '127.0.0.1', port: 9875, exe: null, addonDir: null });
    assert.ok(s.includes('未运行'));
    assert.ok(s.includes('launch=true'));
    assert.ok(s.includes('config.freecadExe'));
});
t('launch: formatLaunchReport launched_ready（PID + 不受插件管理提示）', () => {
    const s = formatLaunchReport({ state: 'launched_ready', host: '127.0.0.1', port: 9875, exe: { path: 'C:\\FreeCAD\\bin\\FreeCAD.exe', source: 'Program Files 扫描' }, pid: 4242, waitSec: 60 });
    assert.ok(s.includes('已启动'));
    assert.ok(s.includes('4242'));
    assert.ok(s.includes('不受插件管理'));
});
t('launch: formatLaunchReport 失败分支（exe_not_found / addon 不应答 / 端口没开）', () => {
    const a = formatLaunchReport({ state: 'exe_not_found', host: '127.0.0.1', port: 9875, addonDir: null });
    assert.ok(a.includes('未检测到 FreeCAD.exe'));
    const b = formatLaunchReport({ state: 'port_open_addon_silent', host: '127.0.0.1', port: 9875, pingError: 'refused' });
    assert.ok(b.includes('不应答'));
    const c = formatLaunchReport({ state: 'launched_no_port', host: '127.0.0.1', port: 9875, pid: 7, waitSec: 30 });
    assert.ok(c.includes('未监听'));
});
ta('launch: probePort 对监听端口 true、对关闭端口 false', async () => {
    const srv = net.createServer();
    await new Promise((r) => srv.listen(0, '127.0.0.1', r));
    const port = srv.address().port;
    assert.equal(await probePort('127.0.0.1', port, 1000), true);
    await new Promise((r) => srv.close(r));
    assert.equal(await probePort('127.0.0.1', port, 500), false);
});

// ── envelope.js: 统一回执信封（v2.1.0）──
t('envelope: 基本分类（成功 / INVALID_ARGS / RPC_*）', () => {
    assert.deepEqual(classifyReceipt('fc-export', '✓ 导出完成 [step]\npath: x.step'), { ok: true, code: 'OK' });
    assert.deepEqual(classifyReceipt('fc-export', '✗ format 只支持 glb / step / stl / 3mf（收到 dxf）'), { ok: false, code: 'INVALID_ARGS' });
    assert.deepEqual(classifyReceipt('fc-export', '✗ path 后缀与 format=step 不一致: x.glb'), { ok: false, code: 'INVALID_ARGS' });
    assert.deepEqual(classifyReceipt('fc-obj-create', '✗ doc_name / name / type 都必填。'), { ok: false, code: 'INVALID_ARGS' });
    assert.deepEqual(classifyReceipt('fc-rt-do', '✗ code 为空，没执行任何东西。'), { ok: false, code: 'INVALID_ARGS' });
    assert.deepEqual(classifyReceipt('fc-health', '✗ FreeCAD RPC 不可达（127.0.0.1:9875）— refused'), { ok: false, code: 'RPC_UNREACHABLE' });
    assert.deepEqual(classifyReceipt('fc-rt-do', '✗ execute_code 调用失败：boom'), { ok: false, code: 'RPC_FAILED' });
    assert.deepEqual(classifyReceipt('fc-rt-do', '✗ RuntimeError: bad shape'), { ok: false, code: 'EXEC_FAILED' });
});
t('envelope: 质检结论 AUDIT_* / MESH_*（调用成功 + 结论码）', () => {
    assert.deepEqual(classifyReceipt('fc-audit', '…\n总体: PASS（全部为有效实体）'), { ok: true, code: 'AUDIT_PASS' });
    assert.deepEqual(classifyReceipt('fc-audit', '…\n总体: WARN（1 个非实体对象）'), { ok: true, code: 'AUDIT_WARN' });
    assert.deepEqual(classifyReceipt('fc-audit', '…\n总体: FAIL（1 个对象无效）'), { ok: false, code: 'AUDIT_FAIL' });
    assert.deepEqual(classifyReceipt('fc-audit-mesh', '✓ 网格体检 PASS（1/1 个 PASS）'), { ok: true, code: 'MESH_PASS' });
    assert.deepEqual(classifyReceipt('fc-audit-mesh', '⚠ 网格体检 FAIL（0/1 个 PASS）'), { ok: false, code: 'MESH_FAIL' });
});
t('envelope: SKETCH_* / LAUNCH_* 各状态', () => {
    assert.equal(classifyReceipt('fc-sketch', '⚠ fc_sketch Sketch · 欠约束（DoF 4）· solve 0').code, 'SKETCH_UNDERCONSTRAINED');
    assert.equal(classifyReceipt('fc-sketch', '✗ fc_sketch Sketch · 过约束（solve -4）· DoF 0').code, 'SKETCH_OVERCONSTRAINED');
    assert.equal(classifyReceipt('fc-sketch', '✗ fc_sketch Sketch · 冲突约束（solve -3）· DoF 0').code, 'SKETCH_CONFLICT');
    assert.equal(classifyReceipt('fc-sketch', '✗ fc_sketch Sketch · 冗余约束（solve -2）· DoF 0').code, 'SKETCH_REDUNDANT');
    assert.equal(classifyReceipt('fc-sketch', '✗ fc_sketch Sketch · 畸形约束（solve -5）· DoF 0').code, 'SKETCH_MALFORMED');
    assert.equal(classifyReceipt('fc-sketch', '✗ fc_sketch Sketch · 求解错误（solve -1）· DoF 0').code, 'SKETCH_SOLVE_ERROR');
    assert.equal(classifyReceipt('fc-launch', '✓ FreeCAD 已在运行且 addon RPC 就绪（127.0.0.1:9875）').code, 'LAUNCH_READY');
    assert.equal(classifyReceipt('fc-launch', '✓ FreeCAD 已启动，addon RPC 就绪（127.0.0.1:9875）· PID 7').code, 'LAUNCHED_READY');
    assert.equal(classifyReceipt('fc-launch', '✗ FreeCAD 未运行（127.0.0.1:9875 无监听）。').code, 'LAUNCH_NOT_RUNNING');
    assert.equal(classifyReceipt('fc-launch', '⚠ 127.0.0.1:9875 有进程监听，但 addon RPC 不应答。').code, 'LAUNCH_PORT_SILENT');
    assert.equal(classifyReceipt('fc-launch', '✗ 无法启动：未检测到 FreeCAD.exe。').code, 'LAUNCH_EXE_NOT_FOUND');
    assert.equal(classifyReceipt('fc-launch', '✗ 拉起失败：spawn FreeCAD.exe 出错（x）。').code, 'LAUNCH_SPAWN_FAILED');
    assert.equal(classifyReceipt('fc-launch', '✗ FreeCAD 进程已拉起（PID 7）但 127.0.0.1:9875 在 60s 内未监听。').code, 'LAUNCH_TIMEOUT');
});
t('envelope: 空状态 / NO_RECEIPT / 解析失败 / 领域失败 / 事务阻塞', () => {
    assert.deepEqual(classifyReceipt('fc-scene-info', '没有打开的 FreeCAD 文档。先 fc_rt_do ...'), { ok: true, code: 'NO_DOCUMENTS' });
    assert.deepEqual(classifyReceipt('fc-audit', '没有带 Shape 的对象可体检（文档是空的？）。'), { ok: true, code: 'NO_SHAPES' });
    assert.deepEqual(classifyReceipt('fc-audit-mesh', '没有可体检的网格（文档里没有带 Shape / Mesh 的对象？）'), { ok: true, code: 'NO_MESH' });
    assert.deepEqual(classifyReceipt('fc-parts-list', '零件库：未安装或为空（x 下无 .FCStd）。'), { ok: true, code: 'NO_PARTS' });
    assert.deepEqual(classifyReceipt('fc-rt-job', '没有异步任务（无运行中，也无最近历史）。'), { ok: true, code: 'NO_JOBS' });
    assert.deepEqual(classifyReceipt('fc-task-status', '没有最近任务历史（FreeCAD 退出即清空）。'), { ok: true, code: 'NO_TASKS' });
    assert.equal(classifyReceipt('fc-export', '✗ export 没有产出回执（exec 可能报错）：x').code, 'NO_RECEIPT');
    assert.equal(classifyReceipt('fc-export', '✗ export 回执解析失败：bad').code, 'RECEIPT_PARSE_FAILED');
    assert.equal(classifyReceipt('fc-export', '✗ 文档不存在').code, 'EXPORT_FAILED');
    assert.equal(classifyReceipt('fc-fem-run', '✗ 求解失败: no ccx').code, 'FEM_FAILED');
    assert.equal(classifyReceipt('fc-obj-create', '✗ 创建失败: bad type\nmutation: rolled_back').code, 'OBJECT_FAILED');
    assert.equal(classifyReceipt('fc-spreadsheet', '⚠ fc_spreadsheet Sheet · cells 1 · range A1..A1 · state ok').code, 'SPREADSHEET_FAILED');
    assert.equal(classifyReceipt('fc-partdesign', '✗ fc_partdesign Body · valid false · solids 0 · volume -').code, 'SHAPE_INVALID');
    assert.equal(classifyReceipt('fc-comment-create', '✗ 未知注释错误').code, 'COMMENT_FAILED');
    assert.equal(classifyReceipt('fc-comment-create', '✗ RESTRICTED_MODE: blocked').code, 'RESTRICTED_MODE');
    assert.equal(classifyReceipt('fc-comment-update', '✗ Finish the current document transaction before changing comments').code, 'TRANSACTION_BLOCKED');
    assert.equal(classifyReceipt('fc-rt-do', '✗ timeout · mutation: still_running · task_id: 12').code, 'TIMEOUT_STILL_RUNNING');
});
t('envelope: 分类结果都在 CODES 目录里且 ok 一致', () => {
    const samples = [
        ['fc-export', '✓ 导出完成 [step]'],
        ['fc-export', '✗ format 只支持 glb / step / stl / 3mf（收到 dxf）'],
        ['fc-health', '✗ FreeCAD RPC 不可达（127.0.0.1:9875）— refused'],
        ['fc-audit', '…\n总体: WARN（1 个非实体对象）'],
        ['fc-audit-mesh', '⚠ 网格体检 FAIL（0/1 个 PASS）'],
        ['fc-sketch', '⚠ fc_sketch Sketch · 欠约束（DoF 4）· solve 0'],
        ['fc-launch', '✓ FreeCAD 已在运行且 addon RPC 就绪（127.0.0.1:9875）'],
        ['fc-scene-info', '没有打开的 FreeCAD 文档。'],
        ['fc-rt-do', '✗ timeout · mutation: still_running · task_id: 12'],
        ['fc-export', '✗ export 没有产出回执（exec 可能报错）：x'],
        ['fc-comment-update', '✗ Finish the current document transaction before changing comments'],
    ];
    for (const [key, text] of samples) {
        const c = classifyReceipt(key, text);
        assert.ok(isKnownCode(c.code), 'unknown code ' + c.code);
        assert.equal(CODES[c.code].ok, c.ok, c.code + ' ok 与目录不一致');
    }
    assert.equal(isKnownCode('NOT_A_CODE'), false);
});
t('envelope: lib/tools 与 tool-specs 里所有字面量结果码都在 CODES 码表里（含 ok()/fail() 显式声明）', () => {
    const toolsDir = path.join(here, '..', 'lib', 'tools');
    const sources = readdirSync(toolsDir).filter((f) => f.endsWith('.js')).map((f) => readFileSync(path.join(toolsDir, f), 'utf8'));
    sources.push(readFileSync(path.join(here, '..', 'lib', 'tool-specs.js'), 'utf8'));
    const found = new Set();
    for (const src of sources) {
        for (const m of src.matchAll(/(?:ok|fail)\('([A-Z][A-Z0-9_]*)'/g))
            found.add(m[1]);
        for (const line of src.split(/\r?\n/)) {
            if (!/\bcode\s*:/.test(line))
                continue;
            for (const m of line.matchAll(/'([A-Z][A-Z0-9_]*)'/g))
                found.add(m[1]);
        }
    }
    assert.ok(found.size > 0, '没有从 lib/tools 抓到任何字面量 code');
    for (const c of found)
        assert.ok(isKnownCode(c), 'lib/tools 的字面量 code 不在 CODES 码表: ' + c);
    for (const c of ['SCRIPT_FAILED', 'AUDIT_PASS', 'EXPORT_VERIFY_FAILED', 'TIMEOUT_STILL_RUNNING', 'NO_SELECTION'])
        assert.ok(found.has(c), '应抓到显式码 ' + c);
});
t('envelope v2.11.0: 16 个工具族模块不再用裸 { text } 返回（全部经 ok()/fail() 显式声明 ok/code）', () => {
    const toolsDir = path.join(here, '..', 'lib', 'tools');
    const family = readdirSync(toolsDir).filter((f) => f.endsWith('.js') && !f.startsWith('_'));
    assert.equal(family.length, 16, '工具族模块数=' + family.length);
    for (const f of family) {
        const src = readFileSync(path.join(toolsDir, f), 'utf8');
        assert.equal(/return\s*\{\s*text\s*:/.test(src), false, f + ' 仍有裸 { text } 返回');
        assert.ok(/\b(ok|fail)\(/.test(src), f + ' 应使用 ok()/fail()');
    }
});
t('receipt v2.11.0: ok()/fail() 显式构造信封并校验码表语义', () => {
    assert.deepEqual(ok('AUDIT_WARN', 'text'), { text: 'text', ok: true, code: 'AUDIT_WARN' });
    assert.deepEqual(fail('INVALID_ARGS', 'bad', { details: { x: 1 } }), { text: 'bad', ok: false, code: 'INVALID_ARGS', details: { x: 1 } });
    assert.throws(() => ok('NOT_A_CODE', 'x'), /未知结果码/);
    assert.throws(() => ok('INVALID_ARGS', 'x'), /语义/);
    assert.throws(() => fail('AUDIT_PASS', 'x'), /语义/);
});
t('envelope v2.11.0: applyEnvelope 尊重显式 code（不再靠文本正则猜）；显式 details 优先', () => {
    // 文本里带「为空」也必须是显式声明的成功码
    const okv = applyEnvelope('fc-export', { text: '说明：参数为空也可以', ok: true, code: 'OK' });
    assert.equal(okv.ok, true);
    assert.equal(okv.code, 'OK');
    const fv = applyEnvelope('fc-export', { text: '✗ 某些未知失败', ok: false, code: 'EXPORT_FAILED', details: { reason: 'x' } });
    assert.equal(fv.code, 'EXPORT_FAILED');
    assert.equal(fv.error.code, 'EXPORT_FAILED');
    assert.equal(fv.error.details.reason, 'x');
    assert.equal('details' in fv, false, 'details 应并入 error.details 而非留在顶层');
    // rpcFailCode: connection → RPC_UNREACHABLE，其余 → RPC_FAILED
    assert.equal(rpcFailCode({ ok: false, kind: 'connection', error: 'x' }), 'RPC_UNREACHABLE');
    assert.equal(rpcFailCode({ ok: false, kind: 'timeout', error: 'x' }), 'RPC_FAILED');
    assert.equal(rpcFailCode({ ok: false, kind: 'fault', error: 'x' }), 'RPC_FAILED');
});
t('envelope v2.11.0: sketchVerdict 覆盖 solve 0 / -1..-5 / 未知；commentFailCode 覆盖三类失败', () => {
    assert.deepEqual(__internals.sketchVerdict({ solve: 0, dof: 0, fully_constrained: true }), { ok: true, code: 'OK' });
    assert.deepEqual(__internals.sketchVerdict({ solve: 0, dof: 3, fully_constrained: false }), { ok: true, code: 'SKETCH_UNDERCONSTRAINED' });
    assert.equal(__internals.sketchVerdict({ solve: -4, dof: 0 }).code, 'SKETCH_OVERCONSTRAINED');
    assert.equal(__internals.sketchVerdict({ solve: -3, dof: 0 }).code, 'SKETCH_CONFLICT');
    assert.equal(__internals.sketchVerdict({ solve: -2, dof: 0 }).code, 'SKETCH_REDUNDANT');
    assert.equal(__internals.sketchVerdict({ solve: -5, dof: 0 }).code, 'SKETCH_MALFORMED');
    assert.equal(__internals.sketchVerdict({ solve: -1, dof: 0 }).code, 'SKETCH_SOLVE_ERROR');
    assert.equal(__internals.sketchVerdict({ solve: 9, dof: 0 }).ok, false);
    assert.equal(__internals.commentFailCode({}, { error: 'RESTRICTED_MODE: blocked' }), 'RESTRICTED_MODE');
    assert.equal(__internals.commentFailCode({}, { error: 'Finish the current document transaction' }), 'TRANSACTION_BLOCKED');
    assert.equal(__internals.commentFailCode({}, { error: 'boom' }), 'COMMENT_FAILED');
});
t('envelope: fc_headless 的 kind → HEADLESS_* 全在码表里（未知 kind 折成 HEADLESS_INTERNAL）', () => {
    for (const kind of ['channel', 'timeout', 'no_result', 'spawn', 'internal'])
        assert.ok(isKnownCode(headlessFailCode(kind)), kind + ' → ' + headlessFailCode(kind));
    assert.equal(headlessFailCode('channel'), 'HEADLESS_CHANNEL');
    assert.equal(headlessFailCode('no_result'), 'HEADLESS_NO_RESULT');
    assert.equal(headlessFailCode('some_future_kind'), 'HEADLESS_INTERNAL');
});
t('envelope: applyEnvelope 不改 text / 保留 image / 失败带 error / 不改入参', () => {
    const v = { text: '✗ format 只支持 glb / step / stl / 3mf（收到 dxf）', image: { attachmentId: 'a' } };
    const out = applyEnvelope('fc-export', v);
    assert.equal(out.ok, false);
    assert.equal(out.code, 'INVALID_ARGS');
    assert.equal(out.error.code, 'INVALID_ARGS');
    assert.ok(out.error.message.includes('format 只支持'));
    assert.equal(out.text, v.text);
    assert.deepEqual(out.image, v.image);
    assert.equal(v.ok, undefined, '不得修改入参');
});
t('envelope: applyEnvelope 成功回执无 error / code=OK', () => {
    const out = applyEnvelope('fc-export', { text: '✓ 导出完成 [step]' });
    assert.equal(out.ok, true);
    assert.equal(out.code, 'OK');
    assert.equal('error' in out, false);
});
t('envelope: applyEnvelope details 抠 task_id / solve / dof / mutation', () => {
    const a = applyEnvelope('fc-rt-do', { text: '✗ timeout · mutation: still_running · task_id: 42' });
    assert.equal(a.error.code, 'TIMEOUT_STILL_RUNNING');
    assert.equal(a.error.details.task_id, '42');
    assert.equal(a.error.details.mutation_outcome, 'still_running');
    const b = applyEnvelope('fc-sketch', { text: '✗ fc_sketch S · 过约束（solve -4）· DoF 0' });
    assert.equal(b.error.details.solve, -4);
    assert.equal(b.error.details.dof, 0);
});
t('envelope: applyEnvelope 非回执值原样返回 / override 优先', () => {
    assert.equal(applyEnvelope('fc-x', null), null);
    assert.deepEqual(applyEnvelope('fc-x', [1, 2]), [1, 2]);
    assert.deepEqual(applyEnvelope('fc-x', { noText: true }), { noText: true });
    const forced = applyEnvelope('fc-export', { text: '✗ whatever' }, { ok: false, code: 'TOOL_INTERNAL_ERROR' });
    assert.equal(forced.code, 'TOOL_INTERNAL_ERROR');
    assert.equal(forced.error.code, 'TOOL_INTERNAL_ERROR');
});
ta('guard: 回执套上统一信封（ok / code / error）', async () => {
    const wrapped = guardToolExecute('fc-export', async () => ({ text: '✗ format 只支持 glb / step / stl / 3mf（收到 dxf）' }));
    const v = await wrapped({}, {});
    assert.equal(v.ok, false);
    assert.equal(v.code, 'INVALID_ARGS');
    assert.equal(v.error.code, 'INVALID_ARGS');
    assert.ok(v.text.includes('format 只支持'));
});
ta('guard: 抛异常 → ok=false / code=TOOL_INTERNAL_ERROR', async () => {
    const origErr = console.error;
    console.error = () => {};
    try {
        const wrapped = guardToolExecute('fc-boom', async () => { throw new Error('kaboom'); });
        const v = await wrapped({}, {});
        assert.equal(v.ok, false);
        assert.equal(v.code, 'TOOL_INTERNAL_ERROR');
        assert.equal(v.error.code, 'TOOL_INTERNAL_ERROR');
        assert.ok(v.text.includes('kaboom'));
    }
    finally {
        console.error = origErr;
    }
});
t('renderOne: 模型可见文本追加 envelope 行（成功 / 失败），image 块保留', () => {
    const spec = createToolSpecs({ get: () => undefined }, {}).find((s) => s.spec.name === 'fc_export').spec;
    const failBlocks = spec.output.render({}, { text: '✗ format 只支持 x', ok: false, code: 'INVALID_ARGS', error: { code: 'INVALID_ARGS', message: 'x' } });
    assert.equal(failBlocks[0].type, 'text');
    assert.ok(failBlocks[0].text.includes('format 只支持 x'));
    assert.ok(failBlocks[0].text.includes('envelope: ok=false · code=INVALID_ARGS'));
    const okBlocks = spec.output.render({}, { text: '✓ 导出完成', ok: true, code: 'OK' });
    assert.ok(okBlocks[0].text.includes('envelope: ok=true · code=OK'));
    const imgBlocks = spec.output.render({}, { text: '✓ 图', ok: true, code: 'OK', image: { attachmentId: 'a', mediaType: 'image/png' } });
    assert.equal(imgBlocks.length, 2);
    assert.equal(imgBlocks[1].type, 'image');
});

t('export: 默认回读校验 + verify=false 可跳过', () => {
    const s = exportScript({ fmt: 'step' });
    assert.ok(s.includes('verify = True'));
    assert.ok(s.includes('_rb_verify(out, source)'));
    assert.ok(s.includes('Part.read(out)'));
    assert.ok(s.includes('Mesh.Mesh(out)'));
    assert.ok(s.includes('Import.insert(out, vd.Name)'));
    assert.ok(s.includes('volume_delta'));
    assert.ok(s.includes('bbox_delta'));
    assert.equal(s.includes('verify = False'), false);
    assert.ok(exportScript({ fmt: 'step', verify: false }).includes('verify = False'));
});
t('dry_run: 三个建模写工具都注入 dry_run + 克隆回滚', () => {
    const cases = [
        ['sketch', sketchScript({ action: 'add', sketchName: 'Sk', dryRun: true }), 'fc_sketch_dry_'],
        ['spreadsheet', spreadsheetScript({ action: 'set', sheetName: 'S', cells: [{ cell: 'A1', value: '1' }], dryRun: true }), 'fc_spreadsheet_dry_'],
        ['partdesign', partDesignScript({ action: 'add_feature', feature: 'pad', profile: 'Sk', length: 1, dryRun: true }), 'fc_partdesign_dry_'],
        ['assembly', assemblyScript({ action: 'add_joint', jointName: 'J', jointType: 'Fixed', part1: 'A', part2: 'B', dryRun: true }), 'fc_assembly_dry_'],
    ];
    for (const [name, s, marker] of cases) {
        assert.ok(s.includes('dry_run = True'), name);
        assert.ok(s.includes('saveCopy(_'), name + ' saveCopy');
        assert.ok(s.includes('FreeCAD.open(_'), name + ' open');
        assert.ok(s.includes('FreeCAD.closeDocument(_'), name + ' close');
        assert.ok(s.includes('FreeCAD.setActiveDocument('), name + ' restore active');
        assert.ok(s.includes(marker), name + ' temp marker');
        assert.ok(s.includes('dry_run"] = True'), name + ' result flag');
    }
    assert.ok(sketchScript({}).includes('dry_run = False'));
    assert.ok(spreadsheetScript({}).includes('dry_run = False'));
    assert.ok(partDesignScript({}).includes('dry_run = False'));
});
t('measure: 四种 action + 引用解析 + 标记', () => {
    const s = measureScript({ action: 'distance', a: 'Box.Face1', b: 'Box.Face2', docName: 'D' });
    assert.ok(s.includes('FC_MEASURE_JSON'));
    assert.ok(s.includes('FC_MEASURE_ERR'));
    assert.ok(s.includes('distToShape'));
    assert.ok(s.includes('tangentAt') && s.includes('normalAt'));
    assert.ok(s.includes('_ms_diam_edge') && s.includes('_ms_diam_face'));
    assert.ok(s.includes('common(shb)'));
    assert.ok(s.includes('tolerance'));
    assert.ok(s.includes('a_spec = "Box.Face1"'));
    assert.ok(s.includes('b_spec = "Box.Face2"'));
    assert.ok(measureScript({ action: 'interference', objects: ['A', 'B'], tolerance: 0.01 }).includes('object_specs = ["A","B"]'));
    assert.ok(measureScript({ action: 'interference', tolerance: 0.01 }).includes('tolerance = 0.01'));
});
t('measure: timeout 预算——默认 300s、显式放宽、上限 1800s、非法值拦截', () => {
    assert.equal(__internals.T.measure, 1830000);
    const d = __internals.resolveMeasureTimeout(undefined);
    assert.equal(d.seconds, 300);
    assert.equal(d.rpcMs, 315000);
    const m = __internals.resolveMeasureTimeout(600);
    assert.equal(m.seconds, 600);
    assert.equal(m.rpcMs, 615000);
    const hi = __internals.resolveMeasureTimeout(99999);
    assert.equal(hi.seconds, 1800);
    assert.equal(hi.rpcMs, 1815000);
    assert.ok(__internals.resolveMeasureTimeout(0).error.includes('timeout'));
    assert.ok(__internals.resolveMeasureTimeout('abc').error.includes('timeout'));
});
// ── scripts.js: assemblyScript（v2.2.0 原生装配）──
t('assembly: FC_ASSEMBLY_JSON / ERR 标记 + 默认 action status', () => {
    const s = assemblyScript({});
    assert.ok(s.includes('FC_ASSEMBLY_JSON'));
    assert.ok(s.includes('FC_ASSEMBLY_ERR'));
    assert.ok(s.includes('action = "status"'));
    assert.ok(s.includes('import JointObject'));
});
t('assembly: action / doc / assembly / joint / part 参数透传', () => {
    const s = assemblyScript({
        action: 'add_joint', docName: 'D', assemblyName: 'Asm', jointsName: 'JG',
        jointName: 'J1', jointType: 'Revolute', part1: 'Base', part2: 'Crank',
        point1: [10, 8, 4], point2: [0, 6, -4], axis1: [0, 0, 1], xaxis1: [1, 0, 0],
        ref1: 'Face6', ref2: 'Face1', value: 30,
    });
    for (const k of ['docname = "D"', 'assembly_name = "Asm"', 'joints_name = "JG"', 'joint_name = "J1"',
        'joint_type = "Revolute"', 'part1_name = "Base"', 'part2_name = "Crank"',
        'point1_spec = json.loads("[10,8,4]")', 'point2_spec = json.loads("[0,6,-4]")',
        'axis1_spec = json.loads("[0,0,1]")', 'xaxis1_spec = json.loads("[1,0,0]")',
        'ref1_spec = json.loads("\\"Face6\\"")', 'ref2_spec = json.loads("\\"Face1\\"")', 'value = 30'])
        assert.ok(s.includes(k), k);
});
t('assembly: JointObject 索引 + Detach + 显式 JCS + 默认 Face1 + 类型白名单', () => {
    const s = assemblyScript({ action: 'add_joint', jointName: 'J', jointType: 'Fixed', part1: 'A', part2: 'B' });
    assert.ok(s.includes('JointObject.Joint(j, JointObject.JointTypes.index(jt))'));
    assert.ok(s.includes('j.Detach1 = True') && s.includes('j.Detach2 = True'));
    assert.ok(s.includes('j.Placement1 = plc1') && s.includes('j.Placement2 = plc2'));
    assert.ok(s.includes('j.Reference1 = (p1, subs1)') && s.includes('j.Reference2 = (p2, subs2)'));
    assert.ok(s.includes('return ["Face1"]'));
    assert.ok(s.includes('JOINT_TYPE_NAMES = ["Fixed", "Revolute", "Cylindrical", "Slider", "Ball", "Distance",'));
    assert.ok(s.includes('j.Distance = float(value)') && s.includes('j.Angle = float(value)'));
    assert.ok(s.includes('obj.Shape.getElement(s)'));
});
t('assembly: 引用补全为 (element, vertex) 两截 —— 消除重开文档时的 invalid-reference 警告', () => {
    const s = assemblyScript({ action: 'add_joint', jointName: 'J', jointType: 'Revolute', part1: 'A', part2: 'B' });
    // 迁移脚本期望 ref[1][0] / ref[1][1] 两个子元素；只给 1 个会 IndexError
    assert.ok(s.includes('def _asm_ref_pair(obj, subs, local_point, what):'));
    assert.ok(s.includes('def _asm_nearest_vertex_name(obj, local_point):'));
    // 局部 JCS 点 → 全局（obj.Shape 顶点含 Placement），否则最近顶点算错
    assert.ok(s.includes('gp = obj.Placement.multVec(local_point)'));
    assert.ok(s.includes('"Vertex" + str(i + 1)'));
    // 分支：>=2 子元素取前两个；Vertex 元素 vtx=elt；face 元素补最近顶点
    assert.ok(s.includes('if len(subs) >= 2:'));
    assert.ok(s.includes('return [subs[0], subs[1]]'));
    assert.ok(s.includes('if elt.startswith("Vertex"):'));
    assert.ok(s.includes('return [elt, elt]'));
    assert.ok(s.includes('vn = _asm_nearest_vertex_name(obj, local_point)'));
    // add_joint 用 plc.Base（局部 JCS 点）驱动补全，且先算 plc 再算 subs
    assert.ok(s.includes('_asm_ref_pair(p1, _asm_ref_list(ref1_spec, p1, "ref1"), plc1.Base, "ref1")'));
    assert.ok(s.includes('_asm_ref_pair(p2, _asm_ref_list(ref2_spec, p2, "ref2"), plc2.Base, "ref2")'));
    const iPc = s.indexOf('plc1 = _asm_jcs(');
    const iSub = s.indexOf('subs1 = _asm_ref_pair(');
    assert.ok(iPc > -1 && iSub > iPc, 'plc 必须先于 subs 计算（subs 依赖 plc.Base）');
});
t('assembly: drive 保存基态（动态属性）+ Fixed + 绕/沿 JCS 自身 Z 驱动 + 目标位形', () => {
    const s = assemblyScript({ action: 'drive', jointName: 'J1', value: 60 });
    for (const k of ['FCAsmBaseType', 'FCAsmDriveSide', 'FCAsmBasePlacement', 'FCAsmDriveValue',
        'j.JointType = "Fixed"', 'App.Rotation(App.Vector(0, 0, 1), sgn * v)',
        'App.Placement(App.Vector(0, 0, sgn * v), App.Rotation())',
        'moving.Placement = g_other.multiply(newplc.inverse())',
        'j.addProperty(pt, pn, "FC Assembly", "fc_assembly drive state")',
        'asm.isPartGrounded(j.Reference1[0])', '_asm_value'])
        assert.ok(s.includes(k), k);
});
t('assembly: drive 角度回绕 —— Revolute yaw 按模 360 比较（195° 读回 −165° 不算失败）', () => {
    const s = assemblyScript({ action: 'drive', jointName: 'J1', value: 195 });
    assert.ok(s.includes('def _asm_err(got, v, bt):'));
    assert.ok(s.includes('return ((got - v + 180.0) % 360.0) - 180.0'));
    assert.ok(s.includes('if rc == 0 and abs(_asm_err(got, v, bt)) > 1e-3:'));
    assert.ok(s.includes('"achieved": round(v + err, 4)'));
    assert.ok(s.includes('if abs(err) > 1e-3:'));
    assert.ok(s.includes('return got - v'));
});
t('assembly v2.6.1: Revolute 转角按关节 JCS 局部 Z 量（四元数），components 带 quaternion / axis_angle', () => {
    const s = assemblyScript({ action: 'drive', jointName: 'J1', value: 60 });
    assert.ok(s.includes('q = rel.Q'), '应读相对旋转的四元数');
    assert.ok(s.includes('2.0 * math.atan2(q[2], q[3])'), '应按局部 Z 的四元数分量算有符号转角');
    assert.equal(s.includes('rel.getYawPitchRoll()[0]'), false, '不应再用世界 yaw 量转角');
    assert.ok(s.includes('info["quaternion"]'));
    assert.ok(s.includes('info["axis_angle"]'));
    assert.ok(s.includes('"angle_deg"'));
    assert.ok(s.includes('info["yaw"]'), 'yaw 保留兼容');
});
t('assembly: heal 重开后 ViewObject.Proxy 损坏 + 无 ground 提示 + solve 码', () => {
    const s = assemblyScript({ action: 'solve' });
    assert.ok(s.includes('redrawJointPlacements'));
    assert.ok(s.includes('vo.Proxy = None'));
    assert.ok(s.includes('"solve": int(asm.solve())'));
});
t('assembly: 各 action 分支齐全（create/add_part/ground/add_joint/solve/drive/release/suppress/delete/explode/resume）', () => {
    const s = assemblyScript({});
    for (const a of ['create', 'add_part', 'ground', 'add_joint', 'solve', 'drive', 'release', 'suppress', 'delete', 'explode', 'resume'])
        assert.ok(s.includes('action == "' + a + '"'), a);
    assert.ok(s.includes('asm.addObject(obj)'));
    assert.ok(s.includes('asm.newObject("App::Link", nm)'));
    assert.ok(s.includes('JointObject.GroundedJoint(g, obj)'));
    assert.ok(s.includes('j.Suppressed = True'));
    assert.ok(s.includes('doc.removeObject(nm)'));
    assert.ok(s.includes('fc_assembly_dry_'));
});
t('assembly v2.6.1: mutating action 统一包事务；solve≠0 / drive_mismatch → abort + rolled_back', () => {
    const s = assemblyScript({ action: 'add_joint', jointName: 'J', jointType: 'Revolute', part1: 'A', part2: 'B' });
    assert.ok(s.includes('def _asm_dispatch(doc):'));
    assert.ok(s.includes('doc.openTransaction("fc_assembly:" + action)'));
    assert.ok(s.includes('doc.commitTransaction()'));
    assert.ok(s.includes('doc.abortTransaction()'));
    assert.ok(s.includes('out.get("solve")'));
    assert.ok(s.includes('out.get("drive_mismatch") is True'));
    assert.ok(s.includes('out["rolled_back"] = True'));
    assert.equal(s.includes('doc.openTransaction("fc_assembly:delete")'), false, 'delete 不再自己开事务（外层统一）');
});
t('partdesign v2.6.1: create_body 也包事务（和 add_feature 对齐）', () => {
    const s = partDesignScript({ action: 'create_body', bodyName: 'Body' });
    assert.ok(s.includes('doc.openTransaction("fc_partdesign:create_body")'));
    assert.ok(s.includes('doc.commitTransaction()'));
    assert.ok(s.includes('doc.abortTransaction()'));
});
t('assembly: formatter —— solve 码 / 组件 / 关节 / 无 ground 警告 / dry_run', () => {
    const ok = __internals.formatAssemblyInfo({
        action: 'solve', doc: 'D', assembly: 'Asm', solve: 0,
        components: [{ name: 'Base', type: 'Part::Box', grounded: true, pos: [0, 0, 0], yaw: 0, volume: 16000 },
            { name: 'Crank', type: 'Part::Feature', grounded: false, connected: true, pos: [45.3, 38.1, 10], yaw: 30, volume: 7392.7 }],
        joints: [{ name: 'J1', type: 'Revolute', suppressed: false, driven: false, ref1: 'Base.Face6', ref2: 'Crank.Face1' }],
    });
    assert.ok(ok.startsWith('✓ fc_assembly solve'));
    assert.ok(ok.includes('solve: 0 · 成功'));
    assert.ok(ok.includes('components (2)'));
    assert.ok(ok.includes('Base · Part::Box [grounded]'));
    assert.ok(ok.includes('yaw=30°'));
    assert.ok(ok.includes('J1 · Revolute · Base.Face6 ↔ Crank.Face1'));
    const bad = __internals.formatAssemblyInfo({ action: 'solve', doc: 'D', assembly: 'Asm', solve: -3, components: [{ name: 'B', type: 'Part::Box', grounded: false }] });
    assert.ok(bad.startsWith('⚠ fc_assembly solve'));
    assert.ok(bad.includes('约束冲突'));
    assert.ok(bad.includes('没有 grounded 零件'));
    const drive = __internals.formatAssemblyInfo({ action: 'drive', doc: 'D', assembly: 'Asm', solve: 0, joint: 'J1', base_type: 'Revolute', value: 60, achieved: 60, side: '2', nudged: true });
    assert.ok(drive.includes('achieved=60'));
    assert.ok(drive.includes('nudged'));
    const mm = __internals.formatAssemblyInfo({ action: 'drive', doc: 'D', assembly: 'Asm', solve: 0, joint: 'J4', base_type: 'Slider', value: 10, achieved: 10, side: '1' });
    assert.ok(mm.includes('value=10 mm'));
    const dry = __internals.formatAssemblyInfo({ action: 'add_part', doc: 'D', assembly: 'Asm', part: 'Crank', source: 'Crank', linked: false, dry_run: true });
    assert.ok(dry.includes('dry_run: true'));
    assert.ok(dry.includes('part: Crank ← Crank'));
});
t('assembly: envelope 新码 ASSEMBLY_* + classifyReceipt', () => {
    for (const c of ['ASSEMBLY_FAILED', 'ASSEMBLY_SOLVE_FAILED', 'ASSEMBLY_DRIVE_FAILED'])
        assert.ok(isKnownCode(c), c);
    assert.deepEqual(classifyReceipt('fc-assembly', '✗ 文档不存在: x'), { ok: false, code: 'ASSEMBLY_FAILED' });
    assert.deepEqual(classifyReceipt('fc-assembly', '✗ 不认识的 action: x'), { ok: false, code: 'INVALID_ARGS' });
});
// ── scripts.js: enclosureScript（v2.3.0 外壳生成契约 op）──
t('enclosure: FC_ENCLOSURE_JSON / ERR 标记 + 默认 closure snap', () => {
    const s = enclosureScript({ boardW: 85, boardH: 56, pitchX: 58, pitchY: 49 });
    assert.ok(s.includes('FC_ENCLOSURE_JSON'));
    assert.ok(s.includes('FC_ENCLOSURE_ERR'));
    assert.ok(s.includes('closure = "snap"'));
    assert.ok(s.includes('class _EncFail(Exception):'));
});
t('enclosure: board / 孔距 / ports / 结构参数透传', () => {
    const s = enclosureScript({
        boardW: 85, boardH: 56, boardT: 1.5, pitchX: 58, pitchY: 49, inset: 3.5, mountDia: 2.75,
        ports: { front: [["usbc", 11.5]], left: [["eth", 42]] },
        wall: 2.4, cavZ: 16, docName: 'D',
    });
    for (const k of ['board_w = 85', 'board_h = 56', 'mount_pitch_x = 58', 'mount_pitch_y = 49',
        'ports_spec = json.loads(', 'wall = 2.4', 'cav_z = 16', 'docname = "D"'])
        assert.ok(s.includes(k), k);
});
t('enclosure: z 带避让 —— 接口带与卡扣窗口带错开（窗口在接口带上方，放不下时报错建议加大 cav_z）', () => {
    const s = enclosureScript({ boardW: 85, boardH: 56, pitchX: 58, pitchY: 49 });
    assert.ok(s.includes('def _enc_port_openings():'));
    assert.ok(s.includes('def _enc_port_band():'));
    assert.ok(s.includes('def _enc_snap_band():'));
    assert.ok(s.includes('if z0 <= pz1:'));
    assert.ok(s.includes('内腔太矮'));
    assert.ok(s.includes('z0 = bt - port_clearance'));
    assert.ok(s.includes('z1 = bt + h'));
    assert.ok(s.includes('return min(o["z0"] for o in ops), max(o["z1"] for o in ops)'));
});
t('enclosure: 悬臂钩带 45° lead-in 斜坡（截面拉伸真几何）+ undercut 卡肩 lip 熔接实壁', () => {
    const s = enclosureScript({ boardW: 85, boardH: 56, pitchX: 58, pitchY: 49 });
    assert.ok(s.includes('def _enc_ramped_hook(axis, sign, face, along, width, hookP, hz0, hz1, ch):'));
    assert.ok(s.includes('Part.Face(wire).extrude(extr)'));
    assert.ok(s.includes('base = base.cut(wins).fuse(lips)'));
    assert.ok(s.includes('snap_lead_in'));
});
t('enclosure: 五关验收判据 —— fit / holes（实测孔距）/ snap（抬盖测试）/ audit / mesh', () => {
    const s = enclosureScript({ boardW: 85, boardH: 56, pitchX: 58, pitchY: 49 });
    assert.ok(s.includes('def _enc_criteria(base, lid, info):'));
    assert.ok(s.includes('def _enc_measure_holes(base):'));
    assert.ok(s.includes('def _enc_snap_retention(base, lid):'));
    assert.ok(s.includes('base.common(up)') && s.includes('ov.Volume'));
    assert.ok(s.includes('MeshPart.meshFromShape'));
    assert.ok(s.includes('crit["fit"]') && s.includes('crit["holes"]') && s.includes('crit["snap"]'));
    assert.ok(s.includes('crit["audit"]') && s.includes('crit["mesh"]'));
});
t('enclosure: dry_run 临时副本回滚 + fc_enclosure_dry_ 标记', () => {
    const s = enclosureScript({ boardW: 85, boardH: 56, pitchX: 58, pitchY: 49, dryRun: true });
    assert.ok(s.includes('fc_enclosure_dry_'));
    assert.ok(s.includes('saveCopy(_enc_tmp)'));
    assert.ok(s.includes('["reverted"] = True'));
});
t('enclosure: formatter —— 五关判据逐行 / dry_run', () => {
    const ok = __internals.formatEnclosure({
        doc: 'D', closure: 'snap', all_pass: true,
        base: { volume: 22598.7, faces: 111, solids: 1 },
        lid: { volume: 11940.3, faces: 82, solids: 1 },
        dims: { out: [90.8, 61.8, 18.4], cav: [86, 57], style: {
            corner_radius: 2.4, seam_chamfer: 0.5, port_fillet: 0.8, port_chamfer: 0.4,
            snap_sides: ['left', 'right'], finger_notch: { side: 'back', width: 8, height: 1.2 },
        } },
        criteria: {
            fit: { pass: true, clearance_per_side: [0.5, 0.5] },
            holes: { pass: true, measured: { pitch_x: 58, pitch_y: 49 }, expected: [58, 49] },
            snap: { pass: true, free_lift_mm: 0.2, engage_lift_mm: 0.4, engage_overlap_mm3: 5.4 },
            audit: { pass: true, base_valid: true, lid_valid: true },
            mesh: { pass: true, base: { solid: true, facets: 1228 } },
        },
    });
    assert.ok(ok.startsWith('✓ fc_enclosure'));
    assert.ok(ok.includes('closure=snap'));
    assert.ok(ok.includes('✓ fit'));
    assert.ok(ok.includes('孔距 58 × 49'));
    assert.ok(ok.includes('咬合'));
    assert.ok(ok.includes('造型: 外圆角 R2.4 mm'));
    assert.ok(ok.includes('卡扣: left / right'));
    assert.ok(ok.includes('指槽: back 8 × 1.2 mm'));
    assert.ok(ok.includes('全部通过'));
    const bad = __internals.formatEnclosure({ doc: 'D', closure: 'snap', all_pass: false, criteria: { snap: { pass: false, free_lift_mm: 0.8, engage_lift_mm: null } } });
    assert.ok(bad.startsWith('⚠ fc_enclosure'));
    assert.ok(bad.includes('✗ snap'));
});
t('enclosure: usb_stack 开孔 + board_t 计入接口带 + 腔高不够不再静默截断', () => {
    const s = enclosureScript({ boardW: 85, boardH: 56, boardT: 1.5, pitchX: 58, pitchY: 49 });
    assert.ok(s.includes('"usb_stack": (15.0, 16.5)'), 'PORT_SIZES 缺 usb_stack');
    assert.ok(s.includes('port_clearance = 0.4'), '默认接口孔底余量应为 0.4');
    assert.ok(s.includes('z0 = bt - port_clearance'), '接口孔底应加 port_clearance');
    assert.ok(s.includes('z1 = bt + h'), '接口孔顶应按各自 PORT_SIZES 高度');
    assert.ok(s.includes('接口开孔带顶'), '腔高不够应有明确报错');
    assert.ok(s.includes('加大 cav_z'), '腔高不够应给建议值');
    assert.ok(s.includes('"port_band": [round(pz0, 2), round(pz1, 2)]'), 'dims 应带 port_band');
});
t('enclosure v2.6: 接口独立开窗（真实高度 + 圆角 + 外口倒角）', () => {
    const s = enclosureScript({ boardW: 85, boardH: 56, pitchX: 58, pitchY: 49 });
    assert.ok(s.includes('port_clearance = 0.4'));
    assert.ok(s.includes('port_fillet = 0.8'));
    assert.ok(s.includes('port_chamfer = 0.4'));
    assert.ok(s.includes('def _enc_port_cutter(op):'));
    assert.ok(s.includes('def _enc_port_outer_edges(shape, op):'));
    assert.ok(s.includes('c = c.makeFillet(r, es)'));
    assert.ok(s.includes('base = base.makeChamfer(pc, outer_edges)'));
    assert.ok(s.includes('"port_clearance": port_clearance'));
});
t('enclosure v2.6: 外圆角 / 接缝倒角 / 卡扣自动选边 / 指槽', () => {
    const s = enclosureScript({ boardW: 85, boardH: 56, pitchX: 58, pitchY: 49 });
    assert.ok(s.includes('corner_radius = 2.4'));
    assert.ok(s.includes('seam_chamfer = 0.5'));
    assert.ok(s.includes('snap_sides_spec = "auto"'));
    assert.ok(s.includes('finger_notch = True'));
    assert.ok(s.includes('def _enc_rounded_prism(l, w, h, r):'));
    assert.ok(s.includes('def _enc_ring_edges(shape, z):'));
    assert.ok(s.includes('def _enc_snap_sides():'));
    assert.ok(s.includes('def _enc_notch_side(snap_sides):'));
    assert.ok(s.includes('def _enc_notch_cut(side):'));
    assert.ok(s.includes('snap_info = {"band": [round(sz0, 2), round(sz1, 2)], "count": len(snap_sides), "sides": snap_sides}'));
    assert.ok(s.includes('notch_info = {"side": notch_side, "width": round(notch_width, 2), "height": round(notch_height, 2)}'));
});
t('enclosure v2.6: 卡扣边可显式指定；指槽/圆角/倒角可关闭', () => {
    const s = enclosureScript({ boardW: 85, boardH: 56, pitchX: 58, pitchY: 49, snapSides: 'left,right',
        fingerNotch: false, cornerRadius: 0, seamChamfer: 0, portFillet: 0, portChamfer: 0, portClearance: 0 });
    assert.ok(s.includes('snap_sides_spec = "left,right"'));
    assert.ok(s.includes('finger_notch = False'));
    assert.ok(s.includes('corner_radius = 0'));
    assert.ok(s.includes('seam_chamfer = 0'));
    assert.ok(s.includes('port_fillet = 0'));
    assert.ok(s.includes('port_chamfer = 0'));
    assert.ok(s.includes('port_clearance = 0'));
    assert.ok(s.includes('pairs = [("left", "right"), ("front", "back")]'));
    assert.ok(s.includes('counts[p[0]] + counts[p[1]]'));
    assert.ok(s.includes('for s in ("back", "front", "left", "right"):'));
    assert.ok(s.includes('if s not in snap_sides:'));
    assert.ok(s.includes('return None'));
});
t('enclosure: zero2w 预设（65×30 / 58×23 / 板厚 1.6 / 三接口同边）+ mini_hdmi / micro_usb 开孔', () => {
    const z = __internals.BOARD_PRESETS.zero2w;
    assert.ok(z, 'BOARD_PRESETS 缺 zero2w');
    assert.equal(z.board_w, 65);
    assert.equal(z.board_h, 30);
    assert.equal(z.board_t, 1.6);
    assert.equal(z.mount_pitch_x, 58);
    assert.equal(z.mount_pitch_y, 23);
    assert.equal(z.mount_inset, 3.5);
    assert.equal(z.mount_dia, 2.7);
    assert.equal(z.cav_z, 16.0);
    assert.deepEqual(z.ports.front, [['mini_hdmi', 12.4], ['micro_usb', 41.4], ['micro_usb', 54.0]]);
    assert.equal(z.ports.right, undefined, 'zero2w 的接口都在 front 长边');
    const s = enclosureScript({ boardW: 65, boardH: 30, boardT: 1.6, pitchX: 58, pitchY: 23 });
    assert.ok(s.includes('"mini_hdmi": (12.0, 4.0)'), 'PORT_SIZES 缺 mini_hdmi');
    assert.ok(s.includes('"micro_usb": (8.8, 3.2)'), 'PORT_SIZES 缺 micro_usb');
});
t('enclosure: formatter 显示接口带 + 预设端口类型都在 PORT_SIZES 表里', () => {
    const txt = __internals.formatEnclosure({
        doc: 'D', closure: 'snap', all_pass: true,
        dims: { out: [90.8, 61.8, 29.4], cav: [86, 57], port_band: [6.4, 25.4] },
        criteria: {},
    });
    assert.ok(txt.includes('接口带: z 6.4 – 25.4 mm'), txt);
    const s = enclosureScript({ boardW: 85, boardH: 56, pitchX: 58, pitchY: 49 });
    for (const [name, p] of Object.entries(__internals.BOARD_PRESETS)) {
        for (const edge of Object.keys(p.ports)) {
            for (const ent of p.ports[edge]) {
                assert.ok(s.includes('"' + String(ent[0]).toLowerCase() + '":'),
                    name + ' 用了 PORT_SIZES 里没有的类型: ' + ent[0]);
            }
        }
    }
});
t('enclosure: envelope 新码 ENCLOSURE_* / SNAP_NOT_ENGAGED + classifyReceipt', () => {
    for (const c of ['ENCLOSURE_PASS', 'ENCLOSURE_FAILED', 'ENCLOSURE_FIT_FAILED', 'SNAP_NOT_ENGAGED', 'ENCLOSURE_AUDIT_FAILED', 'ENCLOSURE_MESH_FAILED'])
        assert.ok(isKnownCode(c), c);
    assert.deepEqual(classifyReceipt('fc-enclosure', '✗ 内腔太矮：接口开孔带顶 14.5 ≥ 卡扣窗口底 15.0'), { ok: false, code: 'ENCLOSURE_FAILED' });
    assert.equal(CODES.ENCLOSURE_PASS.ok, true);
    assert.equal(CODES.SNAP_NOT_ENGAGED.ok, false);
});

// ── enclosure-args.js: host 参数校验（v2.7.0）──
t('enclosure-args: rpi4b 预设通过校验并展开全部默认值', () => {
    const v = validateEnclosureArgs({}, __internals.BOARD_PRESETS.rpi4b);
    assert.equal(v.error, undefined, v.error);
    const x = v.value;
    assert.equal(x.boardW, 85);
    assert.equal(x.boardH, 56);
    assert.equal(x.boardT, 1.5);
    assert.equal(x.pitchX, 58);
    assert.equal(x.pitchY, 49);
    assert.equal(x.mountDia, 2.7);
    assert.equal(x.cavZ, 27);
    assert.equal(x.wall, 2.4);
    assert.equal(x.floor, 2.4);
    assert.equal(x.clearance, 0.5);
    assert.equal(x.standoffH, 5);
    assert.equal(x.standoffOd, 6);
    assert.equal(x.pilotDia, 2.2);
    assert.equal(x.snapGap, 0.8);
    assert.equal(x.snapHook, 2);
    assert.equal(x.snapLip, 0.5);
    assert.equal(x.snapLeadIn, 1);
    assert.equal(x.cornerRadius, 2.4);
    assert.equal(x.seamChamfer, 0.5);
    assert.equal(x.portClearance, 0.4);
    assert.equal(x.portFillet, 0.8);
    assert.equal(x.portChamfer, 0.4);
    assert.equal(x.notchWidth, 8);
    assert.equal(x.notchHeight, 1.2);
    assert.equal(x.closure, 'snap');
    assert.equal(x.snapSides, 'auto');
    assert.equal(x.fingerNotch, true);
    assert.deepEqual(x.ports, __internals.BOARD_PRESETS.rpi4b.ports);
});
t('enclosure-args: 显式参数优先 + 数字字符串 + ports JSON + 大小写/分号规范化', () => {
    const v = validateEnclosureArgs({
        board: 'zero2w', board_w: '70', cav_z: '18',
        ports: '{"front":[["USBC",11.5]]}',
        closure: 'press', snap_sides: ' left ; right , left ', finger_notch: false,
    }, __internals.BOARD_PRESETS.zero2w);
    assert.equal(v.error, undefined, v.error);
    assert.equal(v.value.board, 'zero2w');
    assert.equal(v.value.boardW, 70);
    assert.equal(v.value.cavZ, 18);
    assert.equal(v.value.closure, 'press');
    assert.equal(v.value.snapSides, 'left,right');
    assert.equal(v.value.fingerNotch, false);
    assert.deepEqual(v.value.ports, { front: [['usbc', 11.5]] });
});
t('enclosure-args: 无预设时只要求四个板参，其余落默认值', () => {
    const v = validateEnclosureArgs({ board_w: 40, board_h: 30, mount_pitch_x: 25, mount_pitch_y: 20 });
    assert.equal(v.error, undefined, v.error);
    assert.equal(v.value.board, '');
    assert.equal(v.value.boardT, 1.5);
    assert.equal(v.value.inset, 3.5);
    assert.equal(v.value.mountDia, 2.75);
    assert.equal(v.value.wall, 2.4);
    assert.equal(v.value.cavZ, 16);
    assert.equal(v.value.snapSides, 'auto');
    assert.deepEqual(v.value.ports, {});
});
t('enclosure-args: 数值必须有限为正（负数 / 0 / NaN / Infinity / 布尔 / 空串 / 非数字串）', () => {
    for (const bad of [-1, 0, NaN, Infinity, -Infinity, true, false, '', '   ', 'abc', [], {}]) {
        const v = validateEnclosureArgs({ wall: bad }, __internals.BOARD_PRESETS.rpi4b);
        assert.ok(v.error && v.error.includes('wall'), 'wall=' + String(bad) + ' → ' + JSON.stringify(v));
    }
});
t('enclosure-args: 描述为「0 = 关闭」的五个参数允许 0，其他参数不接受 0', () => {
    const v = validateEnclosureArgs({
        corner_radius: 0, seam_chamfer: '0', port_clearance: 0, port_fillet: 0, port_chamfer: 0,
    }, __internals.BOARD_PRESETS.rpi4b);
    assert.equal(v.error, undefined, v.error);
    assert.equal(v.value.cornerRadius, 0);
    assert.equal(v.value.seamChamfer, 0);
    assert.equal(v.value.portClearance, 0);
    assert.equal(v.value.portFillet, 0);
    assert.equal(v.value.portChamfer, 0);
    const bad = validateEnclosureArgs({ wall: 0 }, __internals.BOARD_PRESETS.rpi4b);
    assert.ok(bad.error && bad.error.includes('wall'), bad.error);
});
t('enclosure-args: 结构关系 —— 底孔 < 铜柱外径，安装孔不越板边', () => {
    const a = validateEnclosureArgs({ pilot_dia: 6, standoff_od: 6 }, __internals.BOARD_PRESETS.rpi4b);
    assert.ok(a.error && a.error.includes('pilot_dia 必须 < standoff_od'), a.error);
    const b = validateEnclosureArgs({ mount_inset: 1, mount_dia: 2.75 }, __internals.BOARD_PRESETS.rpi4b);
    assert.ok(b.error && b.error.includes('安装孔越界'), b.error);
    const c = validateEnclosureArgs({ mount_pitch_x: 90 }, __internals.BOARD_PRESETS.rpi4b);
    assert.ok(c.error && c.error.includes('安装孔越界'), c.error);
    const d = validateEnclosureArgs({ mount_pitch_y: 60 }, __internals.BOARD_PRESETS.rpi4b);
    assert.ok(d.error && d.error.includes('安装孔越界'), d.error);
});
t('enclosure-args: ports 形状错误（JSON / 对象 / 边名 / 数组 / 两元组 / 类型 / 位置）', () => {
    const cases = [
        ['not json', 'ports 不是合法 JSON'],
        [[], 'ports 必须是对象'],
        [{ top: [] }, '不认识的边'],
        [{ front: 'usbc' }, 'ports.front 必须是数组'],
        [{ front: [['usbc']] }, '需要 [type, pos] 两元数组'],
        [{ front: [['blueray', 10]] }, '不认识的接口类型'],
        [{ front: [['usbc', 'x']] }, '位置必须是有限数值'],
        [{ front: [['usbc', true]] }, '位置必须是有限数值'],
    ];
    for (const [ports, needle] of cases) {
        const v = validateEnclosureArgs({ ports }, __internals.BOARD_PRESETS.rpi4b);
        assert.ok(v.error && v.error.includes(needle), JSON.stringify(ports) + ' → ' + JSON.stringify(v));
    }
});
t('enclosure-args: 接口开窗越界（长边量 board_w、短边量 board_h）与同边重叠', () => {
    const a = validateEnclosureArgs({ ports: { front: [['usbc', 2]] } }, __internals.BOARD_PRESETS.rpi4b);
    assert.ok(a.error && a.error.includes('接口开窗越界'), a.error);
    const b = validateEnclosureArgs({ ports: { right: [['eth', 5]] } }, __internals.BOARD_PRESETS.rpi4b);
    assert.ok(b.error && b.error.includes('接口开窗越界'), b.error);
    const c = validateEnclosureArgs({
        ports: { front: [['usbc', 10], ['hdmi', 13]] },
    }, __internals.BOARD_PRESETS.rpi4b);
    assert.ok(c.error && c.error.includes('接口开窗重叠'), c.error);
});
t('enclosure-args: 相邻接口开窗刚好贴边不算重叠', () => {
    const v = validateEnclosureArgs({
        ports: { front: [['usbc', 10], ['hdmi', 18.75]] },
    }, __internals.BOARD_PRESETS.rpi4b);
    assert.equal(v.error, undefined, v.error);
    assert.deepEqual(v.value.ports.front, [['usbc', 10], ['hdmi', 18.75]]);
});
t('enclosure-args: snap_sides 规范化 + 空 / 非法值', () => {
    const a = validateEnclosureArgs({ snap_sides: ' left ; right , left ' }, __internals.BOARD_PRESETS.rpi4b);
    assert.equal(a.error, undefined, a.error);
    assert.equal(a.value.snapSides, 'left,right');
    assert.equal(validateEnclosureArgs({}, __internals.BOARD_PRESETS.rpi4b).value.snapSides, 'auto');
    assert.equal(validateEnclosureArgs({ snap_sides: 'AUTO' }, __internals.BOARD_PRESETS.rpi4b).value.snapSides, 'auto');
    assert.equal(validateEnclosureArgs({ snap_sides: '' }, __internals.BOARD_PRESETS.rpi4b).value.snapSides, 'auto');
    const b = validateEnclosureArgs({ snap_sides: 'left,diagonal' }, __internals.BOARD_PRESETS.rpi4b);
    assert.ok(b.error && b.error.includes('不认识的卡扣边'), b.error);
    const c = validateEnclosureArgs({ snap_sides: ' , ' }, __internals.BOARD_PRESETS.rpi4b);
    assert.ok(c.error && c.error.includes('snap_sides 不能为空'), c.error);
});
t('enclosure-args: snap 窗口带与接口带冲突 → 明确建议加大 cav_z；press 不受限', () => {
    const c = validateEnclosureArgs({ cav_z: 12 }, __internals.BOARD_PRESETS.rpi4b);
    assert.ok(c.error && c.error.includes('snap_sides 与接口带冲突'), c.error);
    assert.ok(c.error.includes('加大 cav_z'), c.error);
    assert.ok(c.error.includes('建议 ≥'), c.error);
    const p = validateEnclosureArgs({ cav_z: 12, closure: 'press' }, __internals.BOARD_PRESETS.rpi4b);
    assert.equal(p.error, undefined, p.error);
    const n = validateEnclosureArgs({ cav_z: 12, ports: {} }, __internals.BOARD_PRESETS.rpi4b);
    assert.equal(n.error, undefined, n.error);
});
t('enclosure-args: 缺板参时列出缺失项，错误可累计', () => {
    const m = validateEnclosureArgs({ board_w: 85 }, null);
    assert.ok(m.error && m.error.includes('需要 board 预设名'), m.error);
    for (const k of ['board_h', 'mount_pitch_x', 'mount_pitch_y'])
        assert.ok(m.error.includes(k), m.error);
    const n = validateEnclosureArgs(null);
    assert.ok(n.error && n.error.includes('board_w'), n.error);
    const multi = validateEnclosureArgs({
        wall: -1, floor: 0, ports: { top: [] },
    }, __internals.BOARD_PRESETS.rpi4b);
    assert.ok(multi.error.includes('wall') && multi.error.includes('floor') && multi.error.includes('不认识的边'), multi.error);
});
t('v2.7: invalidArgs 统一 INVALID_ARGS + ✗ 前缀', () => {
    const a = __internals.invalidArgs('bad arg');
    assert.equal(a.ok, false);
    assert.equal(a.code, 'INVALID_ARGS');
    assert.equal(a.text, '✗ bad arg');
    assert.equal(__internals.invalidArgs('✗ already').text, '✗ already');
});
t('v2.7: stillRunningResult 保留 task_id，指引 fc_task_status 而不是重发', () => {
    assert.equal(__internals.stillRunningResult('fc_sketch', { mutation_outcome: 'completed' }), null);
    assert.equal(__internals.stillRunningResult('fc_sketch', null), null);
    const a = __internals.stillRunningResult('fc_sketch', {
        mutation_outcome: 'still_running', task_id: 'fc:12', error: 'GUI dispatch timed out',
    });
    assert.equal(a.ok, false);
    assert.equal(a.code, 'TIMEOUT_STILL_RUNNING');
    assert.equal(a.task_id, 'fc:12');
    assert.ok(a.text.includes('task_id: fc:12'), a.text);
    assert.ok(a.text.includes('fc_task_status'), a.text);
    assert.ok(a.text.includes('不要直接重发'), a.text);
    assert.ok(a.text.includes('GUI dispatch timed out'), a.text);
    const b = __internals.stillRunningResult('fc_measure', { mutation_outcome: 'still_running' });
    assert.equal(b.ok, false);
    assert.equal(b.code, 'TIMEOUT_STILL_RUNNING');
    assert.equal(Object.prototype.hasOwnProperty.call(b, 'task_id'), false);
    assert.ok(b.text.includes('fc_task_status'), b.text);
});
t('v2.7: resolveExecTimeout 默认 300s / 显式值 / 上限 1800s / 非法值', () => {
    assert.deepEqual(__internals.resolveExecTimeout(), { seconds: 300, rpcMs: 315000 });
    assert.deepEqual(__internals.resolveExecTimeout(undefined, 60), { seconds: 60, rpcMs: 75000 });
    assert.deepEqual(__internals.resolveExecTimeout('600'), { seconds: 600, rpcMs: 615000 });
    assert.deepEqual(__internals.resolveExecTimeout(9999), { seconds: 1800, rpcMs: 1815000 });
    assert.deepEqual(__internals.resolveMeasureTimeout(600), { seconds: 600, rpcMs: 615000 });
    for (const bad of [0, -5, NaN, Infinity, -Infinity, true, false, '', '  ', 'abc', [], {}]) {
        const r = __internals.resolveExecTimeout(bad);
        assert.ok(r.error && r.error.includes('timeout'), 'timeout=' + String(bad) + ' → ' + JSON.stringify(r));
    }
});
t('v2.7: createUtf8Stream 跨 chunk 保留未完成字节（中文 / 符号 / 4 字节 emoji）', () => {
    const text = '中文 ✓ 😀 结束';
    let out = '';
    const s = createUtf8Stream((t) => { out += t; });
    for (const byte of Buffer.from(text, 'utf8'))
        s.write(Buffer.from([byte]));
    s.end();
    assert.equal(out, text);
    assert.equal(out.includes('\uFFFD'), false);
});
t('v2.7: createUtf8Stream 明确拆开单个中文字符 + 字符串 chunk 透传', () => {
    const bytes = Buffer.from('中', 'utf8');
    let out = '';
    const s = createUtf8Stream((t) => { out += t; });
    s.write(bytes.subarray(0, 1));
    assert.equal(out, '', '不完整字节不应提前产出替换字符');
    s.write(bytes.subarray(1));
    assert.equal(out, '中');
    s.write('A');
    assert.equal(out, '中A');
    s.end();
    assert.equal(out, '中A');
});
t('enclosure v2.6.1: 判据收紧 —— mesh 纳入 self_int / holes 要 4 孔 / snap 逐边 / fit 实测间隙 + z 净空', () => {
    const s = enclosureScript({ boardW: 85, boardH: 56, pitchX: 58, pitchY: 49 });
    assert.ok(s.includes('def _enc_fit_check(base, lid, info):'));
    assert.ok(s.includes('def _enc_gap(base, side):'));
    assert.ok(s.includes('def _enc_mesh_pass(m):'));
    assert.ok(s.includes('not m["self_int"]'), 'mesh pass 应纳入 self_int');
    assert.ok(s.includes('not m["invalid_points"]') && s.includes('not m["corrupted_facets"]'));
    assert.ok(s.includes('hm["n"] == 4'), 'holes 应要求 4 个安装孔');
    assert.ok(s.includes('centers_ok'));
    assert.ok(s.includes('all_sides_engaged'));
    assert.ok(s.includes('"per_side"'));
    assert.ok(s.includes('"z_clearance_mm"'));
    assert.ok(s.includes('"interference_mm3"'));
    assert.ok(s.includes('base.common(board_box).Volume'));
    assert.ok(s.includes('base.common(env_box).Volume'));
    assert.ok(s.includes('z_clear >= -1e-6'));
    assert.ok(s.includes('float(base.Volume) > 0'));
});
t('enclosure v2.6.1: _enc_main 包事务 + 回执返回实际对象名 + 失败回滚 + 重复调用 note', () => {
    const s = enclosureScript({ boardW: 85, boardH: 56, pitchX: 58, pitchY: 49 });
    assert.ok(s.includes('doc.openTransaction("fc_enclosure")'));
    assert.ok(s.includes('doc.commitTransaction()'));
    assert.ok(s.includes('doc.abortTransaction()'));
    assert.ok(s.includes('"name": nb.Name'));
    assert.ok(s.includes('"name": nl.Name'));
    assert.ok(s.includes('out["rolled_back"] = True'));
    assert.ok(s.includes('out["note"] ='));
});
t('enclosure v2.6.1: enclosureVerdict —— criteria → code 纯映射（含 press）', () => {
    const base = () => ({ criteria: { fit: { pass: true }, holes: { pass: true }, audit: { pass: true }, mesh: { pass: true } }, all_pass: true });
    assert.deepEqual(__internals.enclosureVerdict(base()), { ok: true, code: 'ENCLOSURE_PASS' });
    const v = (patch) => __internals.enclosureVerdict({ criteria: Object.assign(base().criteria, patch), all_pass: false });
    assert.equal(v({ fit: { pass: false } }).code, 'ENCLOSURE_FIT_FAILED');
    assert.equal(v({ holes: { pass: false } }).code, 'ENCLOSURE_FIT_FAILED');
    assert.equal(v({ snap: { pass: false } }).code, 'SNAP_NOT_ENGAGED');
    assert.equal(v({ press: { pass: false } }).code, 'ENCLOSURE_FIT_FAILED');
    assert.equal(v({ audit: { pass: false } }).code, 'ENCLOSURE_AUDIT_FAILED');
    assert.equal(v({ mesh: { pass: false } }).code, 'ENCLOSURE_MESH_FAILED');
    assert.equal(v({}).code, 'ENCLOSURE_FAILED');
});
t('capabilities: 全绿矩阵 + 工具状态', () => {
    const m = buildCapabilityMatrix({
        rpcOk: true,
        status: {
            gui_dispatch: { state: 'healthy', ready: true, queued_tasks: 0 },
            script_execution: { state: 'idle' },
            async_jobs_running: [],
            access_policy: { mode: 'trusted' },
        },
        fem: { probed: true, ccx: 'ccx.exe', gmsh: 'gmsh.exe' },
        parts: { ok: true, count: 2 },
        launch: { exe: { path: 'FreeCAD.exe' }, addonDir: 'Mod/FreeCADMCP' },
        toolNames: ['fc_health', 'fc_rt_do', 'fc_rt_see', 'fc_fem_run', 'fc_parts_list', 'fc_part_insert', 'fc_launch', 'fc_export'],
    });
    assert.equal(m.rpc.state, 'ok');
    assert.equal(m.gui_dispatch.state, 'ok');
    assert.equal(m.sync_exec.state, 'ok');
    assert.equal(m.fem.state, 'ok');
    assert.equal(m.parts.state, 'ok');
    assert.equal(m.launch.state, 'ok');
    assert.equal(m.tools.find((x) => x.name === 'fc_rt_see').state, 'unknown');
    assert.equal(m.summary.registered, 8);
    const text = formatCapabilityMatrix(m);
    assert.ok(text.includes('能力矩阵:'));
    assert.ok(text.includes('tools: 8 已注册'));
    assert.ok(text.includes('fc_rt_see(unknown)'));
    assert.deepEqual([...EXPORT_FORMATS], ['glb', 'step', 'stl', '3mf', 'iges', 'brep']);
});
t('capabilities: 缺失显式降级 / RPC 不可达', () => {
    const m = buildCapabilityMatrix({
        rpcOk: true,
        status: {
            gui_dispatch: { state: 'healthy', ready: true, queued_tasks: 0 },
            script_execution: { state: 'idle' },
            async_jobs_running: [],
            access_policy: { mode: 'restricted' },
        },
        fem: { probed: true, ccx: 'ccx.exe', gmsh: null },
        parts: { ok: true, count: 0 },
        launch: { exe: null, addonDir: null },
        toolNames: ['fc_health', 'fc_rt_do', 'fc_fem_run', 'fc_parts_list', 'fc_part_insert', 'fc_launch'],
    });
    assert.equal(m.fem.state, 'degraded');
    assert.equal(m.parts.state, 'degraded');
    assert.equal(m.launch.state, 'unavailable');
    assert.equal(m.tools.find((x) => x.name === 'fc_rt_do').state, 'degraded');
    assert.equal(m.tools.find((x) => x.name === 'fc_part_insert').state, 'degraded');
    assert.equal(m.tools.find((x) => x.name === 'fc_parts_list').state, 'ok');
    assert.equal(m.tools.find((x) => x.name === 'fc_launch').state, 'unavailable');
    const down = buildCapabilityMatrix({ rpcOk: false, rpcError: 'refused', toolNames: ['fc_health', 'fc_rt_do'] });
    assert.equal(down.rpc.state, 'unavailable');
    assert.equal(down.tools.find((x) => x.name === 'fc_health').state, 'ok');
    assert.equal(down.tools.find((x) => x.name === 'fc_rt_do').state, 'unavailable');
    assert.ok(formatCapabilityMatrix(down).includes('rpc: unavailable'));
});
t('capabilities v2.6.1: restricted 下 fc_enclosure 也 degraded（写工具分类不再漏）', () => {
    const names = ['fc_rt_do', 'fc_enclosure', 'fc_assembly', 'fc_sketch', 'fc_export', 'fc_techdraw_export', 'fc_techdraw_dimension'];
    const m = buildCapabilityMatrix({
        rpcOk: true,
        status: {
            gui_dispatch: { state: 'healthy', ready: true, queued_tasks: 0 },
            script_execution: { state: 'idle' },
            async_jobs_running: [],
            access_policy: { mode: 'restricted' },
        },
        fem: { probed: true, ccx: 'ccx.exe', gmsh: 'gmsh.exe' },
        parts: { ok: true, count: 1 },
        launch: { exe: { path: 'FreeCAD.exe' }, addonDir: 'Mod/FreeCADMCP' },
        toolNames: names,
    });
    for (const n of names)
        assert.equal(m.tools.find((x) => x.name === n).state, 'degraded', n);
    // v2.10.0：恢复的 TechDraw 写工具同样走 restricted 降级。
    for (const n of ['fc_techdraw_export', 'fc_techdraw_dimension'])
        assert.equal(m.tools.find((x) => x.name === n).state, 'degraded', n);
});
t('capabilities v2.11.0 P2: ADDON_WRITE_TOOLS = manifest WRITE_TOOLS − fc_headless（命名与口径不再漂移）', () => {
    const diff = MANIFEST_WRITE_TOOLS.filter((n) => !ADDON_WRITE_TOOLS.has(n));
    assert.deepEqual(diff, ['fc_headless'], '只有 fc_headless 不经 addon：' + JSON.stringify(diff));
    for (const n of ADDON_WRITE_TOOLS)
        assert.ok(MANIFEST_WRITE_TOOLS.includes(n), n + ' 不在 manifest WRITE_TOOLS 里');
});
t('capabilities v2.11.0: restricted 下能力行与工具行同口径（export / fem / parts degraded；parts_list 仍只读 ok）', () => {
    const status = {
        gui_dispatch: { state: 'healthy', ready: true, queued_tasks: 0 },
        script_execution: { state: 'idle' },
        async_jobs_running: [],
        access_policy: { mode: 'restricted' },
    };
    const facts = {
        rpcOk: true,
        status,
        fem: { probed: true, ccx: 'ccx.exe', gmsh: 'gmsh.exe' },
        parts: { ok: true, count: 2 },
        launch: { exe: { path: 'FreeCAD.exe' }, addonDir: 'Mod/FreeCADMCP' },
        headless: { found: true, path: 'freecadcmd.exe', source: 'test' },
        toolNames: ['fc_export', 'fc_fem_run', 'fc_parts_list', 'fc_part_insert', 'fc_health'],
    };
    const m = buildCapabilityMatrix(facts);
    assert.equal(m.export.state, 'degraded');
    assert.equal(m.fem.state, 'degraded');
    assert.equal(m.parts.state, 'degraded');
    assert.equal(m.tools.find((x) => x.name === 'fc_export').state, 'degraded');
    assert.equal(m.tools.find((x) => x.name === 'fc_fem_run').state, 'degraded');
    assert.equal(m.tools.find((x) => x.name === 'fc_part_insert').state, 'degraded');
    assert.equal(m.tools.find((x) => x.name === 'fc_parts_list').state, 'ok');
    // trusted 同环境全部恢复 ok（能力行不被无故降级）
    const trusted = buildCapabilityMatrix({ ...facts, status: { ...status, access_policy: { mode: 'trusted' } } });
    assert.equal(trusted.export.state, 'ok');
    assert.equal(trusted.fem.state, 'ok');
    assert.equal(trusted.parts.state, 'ok');
    assert.equal(trusted.tools.find((x) => x.name === 'fc_export').state, 'ok');
    assert.equal(trusted.tools.find((x) => x.name === 'fc_fem_run').state, 'ok');
    assert.equal(trusted.tools.find((x) => x.name === 'fc_part_insert').state, 'ok');
});
ta('health v2.11.0: FEM 探测 TTL 缓存——命中不重复 execute_code、过期再探、失败不缓存、GUI 忙跳过', async () => {
    let now = 1000;
    let calls = 0;
    const status = { quiescent: true, gui_dispatch: { state: 'healthy' } };
    const rpcOk = async (method, args) => {
        calls++;
        assert.equal(method, 'execute_code');
        assert.ok(String(args[0]).includes('FC_FEM_PROBE'));
        return { ok: true, result: { success: true, output: 'FC_FEM_PROBE{"ccx":"C:/ccx.exe","gmsh":"C:/gmsh.exe"}' } };
    };
    const cache = createFemProbeCache(1000, () => now);
    assert.equal(cache.ttlMs, 1000);
    assert.equal(FEM_PROBE_TTL_MS, 5 * 60 * 1000);
    const a = await probeFemToolchain({ rpc: rpcOk, status, cache });
    assert.equal(a.fem.probed, true);
    assert.equal(a.fem.ccx, 'C:/ccx.exe');
    assert.ok(a.line.includes('ccx=C:/ccx.exe'));
    assert.equal(calls, 1);
    const b = await probeFemToolchain({ rpc: rpcOk, status, cache });
    assert.equal(calls, 1, 'TTL 内命中缓存，不应再调 execute_code');
    assert.equal(b.fem.cached, true);
    assert.ok(b.line.includes('gmsh=C:/gmsh.exe'));
    now += 1001;
    const c = await probeFemToolchain({ rpc: rpcOk, status, cache });
    assert.equal(calls, 2, 'TTL 过期后应重探');
    assert.equal(c.fem.cached, undefined);
    // GUI 忙：跳过 execute_code（不占 GUI 线程），且不写缓存
    let busyCalls = 0;
    const rpcBusy = async () => { busyCalls++; return { ok: true, result: {} }; };
    const busy = { quiescent: false, gui_dispatch: { state: 'healthy' } };
    const d = await probeFemToolchain({ rpc: rpcBusy, status: busy, cache: createFemProbeCache(1000, () => now) });
    assert.equal(busyCalls, 0);
    assert.equal(d.fem.probed, false);
    assert.ok(d.line.includes('跳过'));
    const stuck = { quiescent: true, gui_dispatch: { state: 'stuck' } };
    const e = await probeFemToolchain({ rpc: rpcBusy, status: stuck, cache: createFemProbeCache(1000, () => now) });
    assert.equal(busyCalls, 0);
    assert.equal(e.fem.probed, false);
    // 探测失败 / 无标记：不缓存，下次重试
    let failCalls = 0;
    const rpcFail = async () => { failCalls++; return { ok: false, kind: 'timeout', error: 'busy' }; };
    const c2 = createFemProbeCache(1000, () => now);
    const f1 = await probeFemToolchain({ rpc: rpcFail, status, cache: c2 });
    assert.equal(f1.fem.probed, false);
    assert.equal(c2.get(), null, '失败不应写缓存');
    await probeFemToolchain({ rpc: rpcFail, status, cache: c2 });
    assert.equal(failCalls, 2);
    const rpcNoMark = async () => ({ ok: true, result: { success: true, output: 'nothing' } });
    const f2 = await probeFemToolchain({ rpc: rpcNoMark, status, cache: createFemProbeCache(1000, () => now) });
    assert.equal(f2.fem.probed, false);
    assert.ok(f2.line.includes('无探测输出'));
});
t('capabilities v2.6.1: RPC down 时 fc_launch 用本地 launch 诊断，不落 unavailable', () => {
    const m = buildCapabilityMatrix({
        rpcOk: false, rpcError: 'refused',
        launch: { exe: { path: 'FreeCAD.exe' }, addonDir: 'Mod/FreeCADMCP' },
        toolNames: ['fc_health', 'fc_launch', 'fc_rt_do'],
    });
    assert.equal(m.launch.state, 'ok');
    assert.equal(m.tools.find((x) => x.name === 'fc_launch').state, 'ok');
    assert.equal(m.tools.find((x) => x.name === 'fc_rt_do').state, 'unavailable');
    const m2 = buildCapabilityMatrix({ rpcOk: false, rpcError: 'refused', launch: { exe: null, addonDir: null }, toolNames: ['fc_launch'] });
    assert.equal(m2.tools.find((x) => x.name === 'fc_launch').state, 'unavailable');
});
t('launch v2.6.1: addon 目录候选版本化优先，根目录只是 legacy fallback', () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'fc-addon-'));
    const root2 = mkdtempSync(path.join(os.tmpdir(), 'fc-addon-legacy-'));
    try {
        const legacy = path.join(root, 'FreeCAD', 'Mod', 'FreeCADMCP');
        const ver = path.join(root, 'FreeCAD', 'v26-3', 'Mod', 'FreeCADMCP');
        mkdirSync(legacy, { recursive: true });
        mkdirSync(ver, { recursive: true });
        const list = addonDirCandidates(root);
        assert.equal(list[0], ver, '版本化目录应排第一');
        assert.equal(list[list.length - 1], legacy, '根目录应排最后');
        assert.equal(detectAddonDir(root), ver);
        assert.equal(isLegacyAddonDir(ver), false);
        assert.equal(isLegacyAddonDir(legacy), true);
        const legacy2 = path.join(root2, 'FreeCAD', 'Mod', 'FreeCADMCP');
        mkdirSync(legacy2, { recursive: true });
        assert.equal(detectAddonDir(root2), legacy2);
        assert.ok(formatLaunchReport({ state: 'not_running', host: '127.0.0.1', port: 9875, exe: null, addonDir: legacy2 })
            .includes('旧根目录 fallback'));
    }
    finally {
        rmSync(root, { recursive: true, force: true });
        rmSync(root2, { recursive: true, force: true });
    }
});
t('envelope: 新码（导出回读 / 干涉 / 测量失败）', () => {
    assert.deepEqual(classifyReceipt('fc-export', '✗ 导出回读校验失败 [step]'), { ok: false, code: 'EXPORT_VERIFY_FAILED' });
    assert.deepEqual(classifyReceipt('fc-measure', '⚠ fc_measure interference · 检测到干涉'), { ok: false, code: 'INTERFERENCE_FOUND' });
    assert.deepEqual(classifyReceipt('fc-measure', '✗ 没有找到圆 / 圆弧 / 圆柱面（Box）'), { ok: false, code: 'MEASURE_FAILED' });
    for (const c of ['EXPORT_VERIFY_FAILED', 'INTERFERENCE_FOUND', 'MEASURE_FAILED'])
        assert.ok(isKnownCode(c), c);
});
t('render: 导出回读 / 测量 / dry-run 文案', () => {
    const ok = __internals.formatExportResult({
        path: 'x.step', format: 'step', bytes: 1, md5: 'm', doc: 'D', objects: ['B'],
        verify: { ok: true, reopened: true, exists: true, bytes: 1, valid: true, solids: 1, faces: 6,
            volume: 1, bbox: [1, 1, 1], volume_checked: true, volume_delta: 0, volume_ok: true,
            bbox_delta: 0, bbox_ok: true, source: { volume: 1, solids: 1, faces: 6, bbox: [1, 1, 1] } },
    });
    assert.ok(ok.includes('回读校验通过'));
    assert.ok(ok.includes('volume_delta=0'));
    assert.ok(ok.includes('bbox_delta=0'));
    const fail = __internals.formatExportResult({
        path: 'x.step', format: 'step', bytes: 1, md5: 'm', doc: 'D', objects: ['B'],
        verify: { ok: false, reopened: true, exists: true, bytes: 1, valid: false, solids: 0, faces: 0,
            volume: null, bbox: null, volume_checked: false, bbox_ok: null, error: 'bad' },
    });
    assert.ok(fail.startsWith('✗'));
    assert.ok(fail.includes('回读校验失败'));
    const dist = __internals.formatMeasureResult({ action: 'distance', a: 'A', b: 'B', distance_mm: 5, closest: [[[0, 0, 0], [5, 0, 0]]] });
    assert.ok(dist.includes('distance: 5 mm'));
    const inter = __internals.formatMeasureResult({
        action: 'interference', interferes: true, pair_count: 1, tolerance_mm3: 0.000001,
        pairs: [{ a: 'A', b: 'B', interferes: true, overlap_volume_mm3: 1, min_distance_mm: 0 }],
    });
    assert.ok(inter.startsWith('⚠'));
    assert.ok(inter.includes('检测到干涉'));
    const dry = __internals.formatPartDesignStatus({
        body: 'B', valid: true, solids: 1, volume: 1, faces: 6, area: 1, bbox: [1, 1, 1],
        tip: 'Pad', group: ['Pad'], dry_run: true,
    });
    assert.ok(dry.includes('dry_run: true'));
});

// ── rpc.js: daemon 看护（v2.1.1 长任务误杀修复）──
ta('watchdog: 有在途请求时跳过探活，不误杀 daemon', async () => {
    const writes = [];
    const state = {
        key: 'unit-busy:1', alive: true, pending: new Map([[99, () => {}]]), nextId: 100,
        child: { stdin: { write: (s) => writes.push(s) }, kill: () => { throw new Error('不应 kill'); } },
    };
    rpcTest.daemons.set(state.key, state);
    try {
        const out = await pingDaemons(30);
        assert.equal(out.length, 1);
        assert.equal(out[0].skipped, 'busy');
        assert.equal(out[0].responsive, null);
        assert.equal(out[0].alive, true);
        assert.equal(writes.length, 0, 'busy 时不应发 ping');
        assert.equal(state.alive, true);
        assert.equal(rpcTest.daemons.get(state.key), state);
    }
    finally {
        rpcTest.daemons.delete(state.key);
    }
});
ta('watchdog: 探活期间变成 busy → 超时不退役', async () => {
    const pending = new Map();
    let killed = false;
    const state = {
        key: 'unit-busy:2', alive: true, pending, nextId: 1,
        child: {
            stdin: { write: () => { pending.set(999, () => {}); } }, // 模拟探活期间来了新请求
            kill: () => { killed = true; },
        },
    };
    rpcTest.daemons.set(state.key, state);
    try {
        const out = await pingDaemons(30);
        assert.equal(killed, false);
        assert.equal(state.alive, true);
        assert.equal(out[0].skipped, 'busy');
        assert.equal(rpcTest.daemons.get(state.key), state);
    }
    finally {
        rpcTest.daemons.delete(state.key);
    }
});
ta('watchdog: 空闲 daemon 探活超时仍退役（回归）', async () => {
    let killed = false;
    const state = {
        key: 'unit-idle:3', alive: true, pending: new Map(), nextId: 1,
        child: { stdin: { write: () => {} }, kill: () => { killed = true; } },
    };
    rpcTest.daemons.set(state.key, state);
    try {
        const out = await pingDaemons(30);
        assert.equal(killed, true);
        assert.equal(state.alive, false);
        assert.equal(out[0].responsive, false);
        assert.equal(rpcTest.daemons.has(state.key), false);
    }
    finally {
        rpcTest.daemons.delete(state.key);
    }
});

// ── headless.js: v2.9.0 无头通道（纯函数 + 测试接缝，不依赖本机 FreeCAD）──
// 探针实测沉淀的契约：gbk stdout / exit code 不可信 / base64 内嵌（JSON 字面量会被 Python
// 解析期还原破坏）——这里全部变成可失败的断言。
t('headless: parseHeadlessMarker 无标记 → null', () => assert.equal(parseHeadlessMarker('hello\nworld'), null));
t('headless: parseHeadlessMarker 标记解析（含前后噪声行）', () => {
    const m = parseHeadlessMarker('junk\n' + HEADLESS_MARKER + '{"ok":true,"result":{"v":42}}\nmore');
    assert.ok(m !== null);
    assert.equal(m.result.v, 42);
});
t('headless: parseHeadlessMarker 坏 JSON → null；多标记取最后一个；前后空白', () => {
    assert.equal(parseHeadlessMarker(HEADLESS_MARKER + '{bad json'), null);
    assert.equal(parseHeadlessMarker(HEADLESS_MARKER + '{"n":1}\n' + HEADLESS_MARKER + '{"n":2}').n, 2);
    assert.equal(parseHeadlessMarker('  ' + HEADLESS_MARKER + '{"n":3}  ').n, 3);
});
t('headless: buildHeadlessScript harness 要素（reconfigure / 标记 / ensure_ascii / 异常兜底 / 默认 note）', () => {
    const src = buildHeadlessScript('print(1)');
    assert.ok(src.includes('sys.stdout.reconfigure(encoding="utf-8"'), 'reconfigure');
    assert.ok(src.includes('print("' + HEADLESS_MARKER + '"'), '标记');
    assert.ok(src.includes('ensure_ascii=True'), 'ensure_ascii');
    assert.ok(src.includes('traceback.format_exc'), '异常兜底');
    assert.ok(src.includes('except SystemExit'), 'SystemExit 放行');
    assert.ok(src.includes('脚本跑完但没调 fc_hl_emit'), '默认 note');
});
t('headless: buildHeadlessScript base64 内嵌往返（中文 / 引号 / 换行 / 反斜杠 / 三引号）', () => {
    const tricky = 's = "他说\\"好\\""\np = \'\'\'三引号\'\'\'\npath = "C:\\\\temp\\\\x"\n中文注释 ✓\n';
    const src = buildHeadlessScript(tricky);
    assert.ok(!src.includes('json.loads('), '⚠ 不能用 JSON 字面量（Python 解析期会还原 \\n 破坏编码）');
    const m = src.match(/base64\.b64decode\("([^"]+)"\)/);
    assert.ok(m, 'base64 字面量');
    const back = Buffer.from(m[1], 'base64').toString('utf8');
    assert.equal(back, tricky, 'base64 往返必须逐字节一致');
});
t('headless: freecadCmdCandidates 优先级（config → env → freecadExe 推导 → 扫描）', () => {
    const env = { FC_FREECAD_CMD: 'E:\\cmd.exe', LOCALAPPDATA: undefined, ProgramFiles: undefined, 'ProgramFiles(x86)': undefined };
    const c = freecadCmdCandidates('C:\\cfg.exe', { path: 'C:\\FC\\bin\\freecad.exe' }, env);
    assert.equal(c[0].p, 'C:\\cfg.exe');
    assert.equal(c[0].source, 'config.freecadCmdExe');
    assert.equal(c[1].p, 'E:\\cmd.exe');
    assert.equal(c[1].source, 'FC_FREECAD_CMD');
    assert.equal(c[2].p, path.join('C:\\FC\\bin', 'freecadcmd.exe'));
    assert.equal(c[2].source, 'freecadExe 同目录推导');
});
t('headless: freecadCmdCandidates 安装目录扫描（LOCALAPPDATA\\Programs\\FreeCAD*\\bin）', () => {
    const tmp = mkdtempSync(path.join(os.tmpdir(), 'fc-hl-unit-'));
    try {
        mkdirSync(path.join(tmp, 'Programs', 'FreeCAD 26.3', 'bin'), { recursive: true });
        const c = freecadCmdCandidates('', null, { LOCALAPPDATA: tmp, ProgramFiles: undefined, 'ProgramFiles(x86)': undefined });
        assert.equal(c.length, 1);
        assert.equal(c[0].source, '安装目录扫描');
        assert.ok(c[0].p.endsWith(path.join('FreeCAD 26.3', 'bin', 'freecadcmd.exe')));
    }
    finally {
        rmSync(tmp, { recursive: true, force: true });
    }
});
t('headless: findFreecadCmd 命中缓存 + 重置（existsImpl 假探测）', () => {
    __resetFreecadCmdCache();
    const hit = findFreecadCmd({ configured: 'X:\\fake.exe', existsImpl: (p) => p === 'X:\\fake.exe' });
    assert.ok(hit !== null);
    assert.equal(hit.path, 'X:\\fake.exe');
    assert.equal(hit.source, 'config.freecadCmdExe');
    // 缓存：换了 opts 也返回同一个（只缓存「找到了」）
    const hit2 = findFreecadCmd({ configured: 'Y:\\other.exe', existsImpl: () => true });
    assert.equal(hit2.path, 'X:\\fake.exe');
    __resetFreecadCmdCache();
    const none = findFreecadCmd({ configured: 'Z:\\nope.exe', existsImpl: () => false });
    assert.equal(none, null);
    // 没找到不缓存：existsImpl 改口后下次能探到
    const again = findFreecadCmd({ configured: 'Z:\\nope.exe', existsImpl: () => true });
    assert.ok(again !== null);
    __resetFreecadCmdCache();
});
t('headless: probeFreecadCmd 探测形状（found / path / source / error）', () => {
    __resetFreecadCmdCache();
    const bad = probeFreecadCmd({ configured: 'X:\\fake.exe', existsImpl: () => false });
    assert.equal(bad.found, false);
    assert.ok(bad.error);
    __resetFreecadCmdCache();
    const good = probeFreecadCmd({ configured: 'X:\\fake.exe', existsImpl: (p) => p === 'X:\\fake.exe' });
    assert.equal(good.found, true);
    assert.equal(good.path, 'X:\\fake.exe');
    __resetFreecadCmdCache();
});
ta('headless: headlessRun 假 spawn——标记路径 / 无标记 no_result / 超时 kill（不真跑进程）', async () => {
    __resetFreecadCmdCache();
    const fakeExe = 'X:\\fake-freecadcmd.exe';
    const exists = (p) => p === fakeExe;
    const tmp = mkdtempSync(path.join(os.tmpdir(), 'fc-hl-run-'));
    const { EventEmitter } = await import('node:events');
    // 假 child：EventEmitter 模拟 stdout/stderr/close；stdoutText 在 close 前灌入。
    const fakeSpawn = (stdoutText) => (exe, args, opts) => {
        const captured = { exe, args, opts };
        fakeSpawn.captured = captured;
        const child = new EventEmitter();
        child.stdout = new EventEmitter();
        child.stderr = new EventEmitter();
        child.kill = () => {
            child._killed = true;
        };
        setTimeout(() => {
            child.stdout.emit('data', Buffer.from(stdoutText, 'utf8'));
            child.stdout.emit('end');
            child.stderr.emit('end');
            child.emit('close', 0);
        }, 5);
        return child;
    };
    const runWith = async (spawnImpl, timeoutMs) => {
        const r = await headlessRun({
            userSource: 'print(1)',
            cfgCmd: fakeExe,
            existsImpl: exists,
            spawnImpl,
            tmpImpl: () => tmp,
            timeoutMs: timeoutMs ?? 60000,
        });
        __resetFreecadCmdCache();
        return r;
    };
    // 1) 标记路径：解析结果 + spawn 参数（exe / 脚本路径 / windowsHide）+ 临时脚本跑完即删。
    const r1 = await runWith(fakeSpawn('banner\n' + HEADLESS_MARKER + '{"ok":true,"result":{"v":7}}\n'));
    assert.equal(r1.ok, true);
    assert.equal(r1.result.result.v, 7);
    const cap = fakeSpawn.captured;
    assert.equal(cap.exe, fakeExe);
    assert.equal(cap.args.length, 1);
    assert.ok(cap.args[0].endsWith('.py'));
    assert.equal(cap.opts.windowsHide, true);
    assert.equal(existsSync(cap.args[0]), false, '临时脚本应在作业结束后删除');
    // doc 参数 → freecadcmd 文件参数在前、脚本在后
    const docPath = path.join(tmp, 'probe.FCStd');
    writeFileSync(docPath, 'fake');
    const rDoc = await (async () => {
        let args = null;
        const r = await headlessRun({
            userSource: 'print(1)',
            cfgCmd: fakeExe,
            existsImpl: exists,
            doc: docPath,
            spawnImpl: (exe, a) => {
                args = a;
                const c = fakeSpawn(HEADLESS_MARKER + '{"ok":true}')(exe, a, {});
                return c;
            },
            tmpImpl: () => tmp,
            timeoutMs: 60000,
        });
        __resetFreecadCmdCache();
        return { r, args };
    })();
    assert.equal(rDoc.r.ok, true);
    assert.equal(rDoc.args[0], docPath, 'doc 应为第一个文件参数');
    assert.ok(rDoc.args[1].endsWith('.py'));
    // 2) 无标记 → no_result（exit code 不可信，只给尾部信息）
    const r2 = await runWith(fakeSpawn('FreeCAD banner only\n'));
    assert.equal(r2.ok, false);
    assert.equal(r2.kind, 'no_result');
    assert.ok(String(r2.meta.stdoutTail).includes('banner'));
    // 3) 超时 → kill + timeout 回执（假 child 永不 close；headlessRun 最小 timeout 5s）
    let killedChild = null;
    const r3 = await runWith(() => {
        killedChild = new EventEmitter();
        killedChild.stdout = new EventEmitter();
        killedChild.stderr = new EventEmitter();
        killedChild.kill = () => {
            killedChild._killed = true;
        };
        return killedChild;
    }, 5000);
    assert.equal(r3.ok, false);
    assert.equal(r3.kind, 'timeout');
    assert.equal(killedChild._killed, true);
    rmSync(tmp, { recursive: true, force: true });
});
ta('headless: headlessRun 通道不可用（找不到 freecadcmd → channel 回执 + 修法）', async () => {
    __resetFreecadCmdCache();
    const r = await headlessRun({
        userSource: 'print(1)',
        configured: undefined,
        existsImpl: () => false,
        env: {},
    });
    assert.equal(r.ok, false);
    assert.equal(r.kind, 'channel');
    assert.ok(String(r.hint).includes('freecadCmdExe'));
    __resetFreecadCmdCache();
});

ta('headless v2.11.0 P2: 同一 .FCStd 并发 → 第二个回执带 meta.warning（⚠ 并发写可能覆盖）；跑完解除', async () => {
    const tmp = mkdtempSync(path.join(os.tmpdir(), 'fc-hl-concurrent-'));
    const fakeExe = path.join(tmp, 'freecadcmd.exe');
    writeFileSync(fakeExe, 'fake');
    const exists = (p) => p === fakeExe;
    const docPath = path.join(tmp, 'same.FCStd');
    writeFileSync(docPath, 'fake');
    const { EventEmitter } = await import('node:events');
    const children = [];
    const spawnImpl = () => {
        const c = new EventEmitter();
        c.stdout = new EventEmitter();
        c.stderr = new EventEmitter();
        c.kill = () => { c._killed = true; };
        children.push(c);
        return c;
    };
    try {
        __resetFreecadCmdCache();
        const p1 = headlessRun({ userSource: 'print(1)', cfgCmd: fakeExe, existsImpl: exists, doc: docPath, spawnImpl, tmpImpl: () => tmp, timeoutMs: 30000 });
        // 等 p1 真正 spawn 出 child（temp 脚本写完后同步 spawn）
        await new Promise((r) => setTimeout(r, 30));
        __resetFreecadCmdCache();
        const p2 = headlessRun({ userSource: 'print(2)', cfgCmd: fakeExe, existsImpl: exists, doc: docPath.toUpperCase(), spawnImpl, tmpImpl: () => tmp, timeoutMs: 30000 });
        await new Promise((r) => setTimeout(r, 30));
        assert.equal(children.length, 2, '两次调用都应 spawn');
        const done = (c) => {
            c.stdout.emit('data', Buffer.from(HEADLESS_MARKER + '{"ok":true}', 'utf8'));
            c.stdout.emit('end');
            c.stderr.emit('end');
            c.emit('close', 0);
        };
        children.forEach(done);
        const [r1, r2] = await Promise.all([p1, p2]);
        assert.equal(r1.ok, true);
        assert.equal(r2.ok, true);
        assert.ok(!r1.meta.warning, '先启动的作业不应带 warning');
        assert.ok(String(r2.meta.warning).includes('并发写可能互相覆盖'), 'warning=' + String(r2.meta.warning));
        // 都跑完后计数归零：下一次同文档不再 warning
        __resetFreecadCmdCache();
        const p3 = headlessRun({ userSource: 'print(3)', cfgCmd: fakeExe, existsImpl: exists, doc: docPath, spawnImpl, tmpImpl: () => tmp, timeoutMs: 30000 });
        await new Promise((r) => setTimeout(r, 30));
        done(children[2]);
        const r3 = await p3;
        assert.equal(r3.ok, true);
        assert.ok(!r3.meta.warning, '释放后不应再 warning: ' + String(r3.meta.warning));
    }
    finally {
        __resetFreecadCmdCache();
        rmSync(tmp, { recursive: true, force: true });
    }
});

for (const [name, fn] of asyncQueue) {
    try {
        await fn();
        passed++;
        console.error('✓ ' + name);
    }
    catch (e) {
        failures.push(name + ': ' + (e && e.message ? e.message : String(e)));
        console.error('✗ ' + name);
    }
}

t('clean:out v2.11.0 P2: 按时间戳保留最近 N 次、删旧文件、固定名产物不动、keep=0 全清时间戳产物', () => {
    const tmp = mkdtempSync(path.join(os.tmpdir(), 'fc-cleanout-'));
    try {
        const mk = (rel, body = 'x') => {
            const p = path.join(tmp, rel);
            mkdirSync(path.dirname(p), { recursive: true });
            writeFileSync(p, body);
            return p;
        };
        mk('fc_plugin_test_20261218-200202.glb');
        mk('fc_plugin_test_20261218-200202.stl');
        mk('fc_plugin_test_20261219-100711.stl');
        mk('fc_plugin_test_20261220-100711.glb');
        mk('fc_plugin_test_20261221-100711.glb');
        mk('e2e-run.log');
        mk('headless_e2e.stl');
        mk('snapshots/fc_plugin_test_20261218-200202_e2e.FCStd');
        mk('snapshots/fc_plugin_test_20261221-100711_e2e.FCStd');

        const p = planCleanOut(tmp, { keep: 2 });
        assert.deepEqual(p.keepStamps, ['20261221-100711', '20261220-100711']);
        assert.deepEqual(p.dropStamps, ['20261219-100711', '20261218-200202']);
        assert.equal(p.deleteFiles.length, 4, '旧时间戳的 glb/stl + snapshot 共 4 个');
        assert.equal(p.untimestamped.length, 2, '固定名产物不参与清理');
        assert.equal(p.keptFiles, 5);
        // dryRun 不真删
        cleanOut(tmp, { keep: 2, dryRun: true });
        assert.ok(existsSync(path.join(tmp, 'fc_plugin_test_20261218-200202.glb')));
        // 真删：旧时间戳删掉，新时间戳与固定名产物保留
        cleanOut(tmp, { keep: 2 });
        assert.ok(!existsSync(path.join(tmp, 'fc_plugin_test_20261218-200202.glb')));
        assert.ok(!existsSync(path.join(tmp, 'fc_plugin_test_20261218-200202.stl')));
        assert.ok(!existsSync(path.join(tmp, 'fc_plugin_test_20261219-100711.stl')));
        assert.ok(!existsSync(path.join(tmp, 'snapshots/fc_plugin_test_20261218-200202_e2e.FCStd')));
        assert.ok(existsSync(path.join(tmp, 'fc_plugin_test_20261220-100711.glb')));
        assert.ok(existsSync(path.join(tmp, 'fc_plugin_test_20261221-100711.glb')));
        assert.ok(existsSync(path.join(tmp, 'snapshots/fc_plugin_test_20261221-100711_e2e.FCStd')));
        assert.ok(existsSync(path.join(tmp, 'e2e-run.log')));
        assert.ok(existsSync(path.join(tmp, 'headless_e2e.stl')));
        // keep=0：所有带时间戳的产物清掉，固定名产物仍在
        const zero = cleanOut(tmp, { keep: 0 });
        assert.equal(zero.deleteFiles.length, 3);
        assert.ok(existsSync(path.join(tmp, 'e2e-run.log')));
        assert.ok(existsSync(path.join(tmp, 'headless_e2e.stl')));
    }
    finally {
        rmSync(tmp, { recursive: true, force: true });
    }
});

// ── v2.13.0: deliver-integrity ──
t('deliver-integrity: sha256File / md5File 与标准哈希一致', () => {
    const tmp = mkdtempSync(path.join(os.tmpdir(), 'fc-integrity-'));
    try {
        const file = path.join(tmp, 'abc.bin');
        writeFileSync(file, 'abc');
        assert.equal(sha256File(file), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
        assert.equal(md5File(file), '900150983cd24fb0d6963f7d28e17f72');
    }
    finally {
        rmSync(tmp, { recursive: true, force: true });
    }
});
t('deliver-integrity: verifyManifest @2 正向，相对路径按 baseDir 解析', () => {
    const bundleDir = path.join('C:/bundle');
    const files = { [path.join(bundleDir, 'part.step')]: 'step-body' };
    const body = files[path.join(bundleDir, 'part.step')];
    const io = {
        exists: (p) => Object.prototype.hasOwnProperty.call(files, p),
        size: (p) => Buffer.byteLength(files[p]),
        md5: (p) => createHash('md5').update(files[p]).digest('hex'),
        sha256: (p) => createHash('sha256').update(files[p]).digest('hex'),
    };
    const manifest = {
        schema: 'dsh-freecad-plugin/deliver-manifest@2', tool: 'fc_deliver', version: '2.13.0',
        freecad_version: null, status: 'delivered', requested_formats: ['step'],
        params: { linear_deflection: 0.1, angular_deflection: 0.5 },
        exports: [{
            format: 'step', ok: true, code: 'OK', path: 'part.step', bytes: Buffer.byteLength(body),
            md5: createHash('md5').update(body).digest('hex'),
            sha256: createHash('sha256').update(body).digest('hex'),
            verify: { ok: true },
        }],
    };
    const r = verifyManifest(manifest, { baseDir: bundleDir, io });
    assert.equal(r.ok, true);
    assert.equal(r.code, 'DELIVER_VERIFY_PASS');
    assert.equal(r.schema, 'dsh-freecad-plugin/deliver-manifest@2');
    assert.equal(r.checked, 1);
    assert.deepEqual(r.errors, []);
});
t('deliver-integrity: verifyManifest 校验 drawing[]（v2.14.0：与 exports 同构，verify=null 不报错）', () => {
    const bundleDir = path.join('C:/bundle2');
    const files = {
        [path.join(bundleDir, 'part.step')]: 'step-body',
        [path.join(bundleDir, 'part.drawing.pdf')]: 'pdf-body',
        [path.join(bundleDir, 'part.drawing.svg')]: 'svg-body',
    };
    const io = {
        exists: (p) => Object.prototype.hasOwnProperty.call(files, p),
        size: (p) => Buffer.byteLength(files[p]),
        md5: (p) => createHash('md5').update(files[p]).digest('hex'),
        sha256: (p) => createHash('sha256').update(files[p]).digest('hex'),
    };
    const mkRec = (format, rel, body) => ({
        format, ok: true, code: 'OK', path: rel, bytes: Buffer.byteLength(body),
        md5: createHash('md5').update(body).digest('hex'),
        sha256: createHash('sha256').update(body).digest('hex'),
        verify: null,
    });
    const manifest = {
        schema: 'dsh-freecad-plugin/deliver-manifest@2', tool: 'fc_deliver', version: '2.14.0',
        freecad_version: null, status: 'delivered', requested_formats: ['step'],
        params: { linear_deflection: 0.1, angular_deflection: 0.5 },
        exports: [mkRec('step', 'part.step', files[path.join(bundleDir, 'part.step')])],
        drawing: [
            mkRec('pdf', 'part.drawing.pdf', files[path.join(bundleDir, 'part.drawing.pdf')]),
            mkRec('svg', 'part.drawing.svg', files[path.join(bundleDir, 'part.drawing.svg')]),
        ],
    };
    const r = verifyManifest(manifest, { baseDir: bundleDir, io });
    assert.equal(r.ok, true, JSON.stringify(r.errors));
    assert.equal(r.checked, 3, 'exports 1 + drawing 2');
    assert.deepEqual(r.errors, []);
    files[path.join(bundleDir, 'part.drawing.svg')] = 'svg-bodY';
    const bad = verifyManifest(manifest, { baseDir: bundleDir, io });
    assert.equal(bad.ok, false);
    assert.ok(bad.errors.some((e) => e.format === 'svg' && e.reason === 'sha256_mismatch'));
    assert.ok(bad.errors.some((e) => e.format === 'svg' && e.reason === 'md5_mismatch'));
    assert.ok(!bad.errors.some((e) => e.format === 'svg' && e.reason === 'bytes_mismatch'), '同长度篡改不应触发 bytes_mismatch');
});
t('deliver-integrity: verifyManifest 支持 @1（仅 md5），@2 严格模式要求新增字段', () => {
    const body = 'legacy';
    const md5 = createHash('md5').update(body).digest('hex');
    const io = {
        exists: () => true,
        size: () => Buffer.byteLength(body),
        md5: () => md5,
        sha256: () => createHash('sha256').update(body).digest('hex'),
    };
    const v1 = {
        schema: 'dsh-freecad-plugin/deliver-manifest@1', status: 'delivered',
        exports: [{ format: 'step', ok: true, code: 'OK', path: 'legacy.step', bytes: Buffer.byteLength(body), md5 }],
    };
    const r1 = verifyManifest(v1, { io });
    assert.equal(r1.ok, true, JSON.stringify(r1.errors));
    assert.equal(r1.schema, 'dsh-freecad-plugin/deliver-manifest@1');

    const v2 = {
        schema: 'dsh-freecad-plugin/deliver-manifest@2', status: 'delivered',
        exports: [{ format: 'step', ok: true, code: 'OK', path: 'legacy.step', bytes: Buffer.byteLength(body), md5 }],
    };
    const strict = verifyManifest(v2, { io });
    assert.equal(strict.ok, false);
    assert.equal(strict.code, 'DELIVER_VERIFY_FAILED');
    const reasons = strict.errors.map((e) => e.reason);
    for (const need of ['missing_requested_formats', 'missing_params', 'missing_freecad_version', 'missing_sha256'])
        assert.ok(reasons.includes(need), '缺 ' + need + ': ' + JSON.stringify(reasons));
    const loose = verifyManifest(v2, { io, strict: false });
    assert.equal(loose.ok, true, JSON.stringify(loose.errors));
});
t('deliver-integrity: verifyManifest 文件缺失 / bytes / md5 / sha256 / verify 失败分支', () => {
    const body = 'good-body';
    const md5 = createHash('md5').update(body).digest('hex');
    const sha = createHash('sha256').update(body).digest('hex');
    const base = {
        schema: 'dsh-freecad-plugin/deliver-manifest@2', status: 'delivered',
        requested_formats: ['step'], params: { linear_deflection: 0.1, angular_deflection: 0.5 }, freecad_version: null,
        exports: [{ format: 'step', ok: true, code: 'OK', path: 'part.step', bytes: Buffer.byteLength(body), md5, sha256: sha, verify: { ok: true } }],
    };
    const makeIo = (exists, size, md5Fn, shaFn) => ({
        exists: () => exists,
        size: () => size,
        md5: () => md5Fn,
        sha256: () => shaFn,
    });
    const missing = verifyManifest(base, { io: makeIo(false, 0, md5, sha) });
    assert.ok(missing.errors.some((e) => e.reason === 'missing_file'));
    const bytes = verifyManifest(base, { io: makeIo(true, 1, md5, sha) });
    assert.ok(bytes.errors.some((e) => e.reason === 'bytes_mismatch'));
    const badMd5 = verifyManifest(base, { io: makeIo(true, Buffer.byteLength(body), '0'.repeat(32), sha) });
    assert.ok(badMd5.errors.some((e) => e.reason === 'md5_mismatch'));
    const badSha = verifyManifest(base, { io: makeIo(true, Buffer.byteLength(body), md5, '0'.repeat(64)) });
    assert.ok(badSha.errors.some((e) => e.reason === 'sha256_mismatch'));
    const verifyBad = verifyManifest({ ...base, exports: [{ ...base.exports[0], verify: { ok: false } }] }, { io: makeIo(true, Buffer.byteLength(body), md5, sha) });
    assert.ok(verifyBad.errors.some((e) => e.reason === 'verify_not_ok'));
});
t('deliver-integrity: verifyManifest 非对象 / 非法 schema / 非 delivered / 空 exports', () => {
    const badManifest = verifyManifest(null, {});
    assert.equal(badManifest.ok, false);
    assert.ok(badManifest.errors.some((e) => e.reason === 'bad_manifest'));
    const io = { exists: () => true, size: () => 1, md5: () => 'a'.repeat(32), sha256: () => 'b'.repeat(64) };
    const unsupported = verifyManifest({ schema: 'x', status: 'failed', exports: [] }, { io });
    const reasons = unsupported.errors.map((e) => e.reason);
    for (const need of ['unsupported_schema', 'not_delivered', 'no_exports'])
        assert.ok(reasons.includes(need), '缺 ' + need + ': ' + JSON.stringify(reasons));
});

// ── v2.15.0：fc_cam（CAM 平面立铣）──
t('unit: cam-args 校验（op / model / depth / tool_dia / stepover / side / faces / spindle_dir / 默认值）', () => {
    const bad = (args, needle) => {
        const r = validateCamArgs(args);
        assert.ok(r.error && String(r.error).includes(needle), JSON.stringify(args) + ' → ' + String(r.error));
    };
    bad({ op: '3d', model: 'P', depth: 1, tool_dia: 6 }, 'op 只支持');
    bad({ op: 'face', depth: 1, tool_dia: 6 }, 'model 必填');
    bad({ op: 'face', model: 'P', depth: -1, tool_dia: 6 }, 'depth');
    bad({ op: 'face', model: 'P', depth: 1 }, 'tool_dia');
    bad({ op: 'face', model: 'P', depth: 1, tool_dia: 6, stepover: 0 }, 'stepover');
    bad({ op: 'face', model: 'P', depth: 1, tool_dia: 6, stepover: 96 }, 'stepover');
    bad({ op: 'profile', model: 'P', depth: 1, tool_dia: 6, stepover: 50 }, 'stepover 仅用于');
    bad({ op: 'face', model: 'P', depth: 1, tool_dia: 6, side: 'outside' }, 'side 仅用于');
    bad({ op: 'profile', model: 'P', depth: 1, tool_dia: 6, side: 'both' }, 'side 只支持');
    bad({ op: 'face', model: 'P', depth: 1, tool_dia: 6, faces: ['Face1'] }, 'face 不需要 faces');
    bad({ op: 'pocket', model: 'P', depth: 1, tool_dia: 6, faces: 'Face1' }, 'faces 必须是');
    bad({ op: 'pocket', model: 'P', depth: 1, tool_dia: 6, faces: ['F1'] }, '非法面名');
    bad({ op: 'face', model: 'P', depth: 1, tool_dia: 6, spindle_dir: 'up' }, 'spindle_dir');
    bad({ op: 'face', model: 'P', depth: 1, tool_dia: 6, feed_xy: -5 }, 'feed_xy');
    const okv = validateCamArgs({ op: 'POCKET', model: ' Part ', depth: 5, tool_dia: 6 });
    assert.ok(!okv.error, String(okv.error));
    assert.equal(okv.value.op, 'pocket');
    assert.equal(okv.value.model, 'Part');
    assert.equal(okv.value.stepover, null);
    assert.equal(okv.value.stepdown, null);
    assert.equal(okv.value.side, null);
    assert.equal(okv.value.faces, null);
    assert.equal(okv.value.feedXY, CAM_FEED_DEFAULTS.xy);
    assert.equal(okv.value.feedZ, CAM_FEED_DEFAULTS.z);
    assert.equal(okv.value.rapidXY, CAM_FEED_DEFAULTS.rapidXY);
    assert.equal(okv.value.spindle, CAM_FEED_DEFAULTS.spindle);
    assert.equal(okv.value.spindleDir, 'Forward');
    assert.equal(okv.value.post, 'generic');
    assert.equal(okv.value.jobName, null);
    assert.equal(okv.value.gcodePath, null);
    const cw = validateCamArgs({ op: 'face', model: 'P', depth: 1, tool_dia: 6, spindle_dir: 'CCW' });
    assert.equal(cw.value.spindleDir, 'Reverse');
});
t('unit: camScript 字符串契约（op 分支 / 深度映射 / 质量门标记 / G-code 落盘）', () => {
    const py = camScript({ op: 'pocket', model: 'Part', toolDia: 6, depth: 5, stepover: 50, gcodePath: 'C:/x/p.ngc' });
    assert.ok(py.includes('OP = "pocket"'), py.slice(0, 200));
    assert.ok(py.includes('TOOLDIA = 6'));
    assert.ok(py.includes('FC_CAM_JSON') && py.includes('FC_CAM_ERR'));
    assert.ok(py.includes('PostProcessorFactory') && py.includes('Path.Op.Pocket'));
    assert.ok(py.includes('_setp(opobj, "StepOver", STEPOVER if STEPOVER else 50)'));
    const face = camScript({ op: 'face', model: 'P', toolDia: 6, depth: 2 });
    assert.ok(face.includes('_setp(opobj, "PassExtension", 0)'), 'face 应清零 PassExtension（刀路包络门依赖）');
    assert.ok(face.includes('GCODE = None'));
    assert.ok(face.includes('"FinalDepth", stock_top - DEPTH'));
    const prof = camScript({ op: 'profile', model: 'P', toolDia: 6, depth: 10 });
    assert.ok(prof.includes('Path.Op.Profile') && prof.includes('"Side"'));
    assert.ok(prof.includes('_cycle_seconds(opobj)'));
});
t('unit: envelope CAM 码表 + capabilities / manifest 计数（v2.15.0）', () => {
    assert.equal(CODES.CAM_PASS.ok, true);
    assert.equal(CODES.CAM_FAILED.ok, false);
    assert.ok(isKnownCode('CAM_PASS') && isKnownCode('CAM_FAILED'));
    assert.ok(ADDON_WRITE_TOOLS.has('fc_cam'));
    assert.ok(MANIFEST_WRITE_TOOLS.includes('fc_cam'));
    assert.equal(MANIFEST_WRITE_TOOLS.length, 26);
});

// ── v3.0.0：setup doctor 纯逻辑（diagnoseSetup，合成 facts，不探测不联网）──
function setupFacts(over = {}) {
    const base = {
        nodeVersion: 'v24.1.0',
        enginesNode: '>=24.9.0',
        pkg: { name: 'dsh-freecad-plugin', version: '3.0.0' },
        changelogVersion: '3.0.0',
        paths: {
            freecadExe: { found: { path: 'C:/FreeCAD/bin/FreeCAD.exe', source: '安装目录扫描' } },
            freecadCmd: { probe: { found: true, path: 'C:/FreeCAD/bin/freecadcmd.exe', source: '安装目录扫描' } },
            python: { found: 'C:/Python/python.exe', pythonVerified: true },
            addonDir: { dir: 'C:/Users/x/AppData/Roaming/FreeCAD/v26-3/Mod/FreeCADMCP', legacy: false },
            exportsDir: { configured: '', exists: false },
        },
        rpc: { host: '127.0.0.1', port: 9875, portOpen: true, ping: { ok: true, addonVersion: '1.4', protocolVersion: '1' } },
        git: { available: true, clean: true, ahead: 0 },
    };
    return { ...base, ...over };
}
t('unit: setup doctor 健康 facts → 全 ok、无 fail', () => {
    const r = diagnoseSetup(setupFacts());
    assert.equal(r.ok, true);
    assert.equal(r.summary.failCount, 0);
    assert.equal(r.summary.warnCount, 0);
    assert.equal(r.summary.total, 10, '检查项应为 10：' + r.checks.map((c) => c.id).join(','));
    assert.ok(r.checks.every((c) => c.state === 'ok'));
    assert.ok(r.checks.every((c) => typeof c.detail === 'string' && c.detail.length > 0));
});
t('unit: setup doctor 缺 FreeCAD / RPC down / 缺 Python → 三项 fail 且各带 fix', () => {
    const r = diagnoseSetup(setupFacts({
        paths: {
            freecadExe: { found: null },
            freecadCmd: { probe: { found: false, error: '未找到' } },
            python: { found: null },
            addonDir: { dir: null, legacy: false },
            exportsDir: { configured: '', exists: false },
        },
        rpc: { host: '127.0.0.1', port: 9999, portOpen: false, ping: null },
    }));
    assert.equal(r.ok, false);
    assert.deepEqual(r.summary.failed.sort(), ['addon-dir', 'freecad-exe', 'python', 'rpc']);
    for (const id of r.summary.failed) {
        const c = r.checks.find((x) => x.id === id);
        assert.equal(c.state, 'fail');
        assert.ok(c.fix && c.fix.length > 10, id + ' 的 fail 必须带可执行 fix');
    }
});
t('unit: setup doctor legacy addon / 缺 freecadcmd / 未 push → warn 不挡 ok', () => {
    const r = diagnoseSetup(setupFacts({
        paths: {
            freecadExe: { found: { path: 'C:/FreeCAD/bin/FreeCAD.exe', source: 'config.freecadExe' } },
            freecadCmd: { probe: { found: false, error: '未找到' } },
            python: { found: 'C:/Python/python.exe', pythonVerified: true },
            addonDir: { dir: 'C:/Users/x/AppData/Roaming/FreeCAD/Mod/FreeCADMCP', legacy: true },
            exportsDir: { configured: 'C:/nonexistent', exists: false },
        },
        git: { available: true, clean: false, ahead: 14 },
    }));
    assert.equal(r.ok, true, 'warn 不应让整体失败');
    const warns = r.checks.filter((c) => c.state === 'warn').map((c) => c.id);
    assert.ok(warns.includes('addon-dir') && warns.includes('freecadcmd') && warns.includes('exports-dir') && warns.includes('git'), 'warn 项: ' + warns.join(','));
    assert.ok(r.checks.find((c) => c.id === 'git').detail.includes('未 push'));
});
t('unit: setup doctor 版本不一致 → warn；Node 过低 → fail', () => {
    const r1 = diagnoseSetup(setupFacts({ changelogVersion: '2.15.0' }));
    assert.equal(r1.ok, true);
    const vc = r1.checks.find((c) => c.id === 'version-consistency');
    assert.equal(vc.state, 'warn');
    assert.ok(vc.fix.includes('release:check'));
    const r2 = diagnoseSetup(setupFacts({ nodeVersion: 'v16.20.0' }));
    assert.equal(r2.ok, false);
    assert.equal(r2.checks.find((c) => c.id === 'node').state, 'fail');
    const r3 = diagnoseSetup(setupFacts({ nodeVersion: 'v24.1.0' }));
    assert.equal(r3.checks.find((c) => c.id === 'node').state, 'ok');
    // engines 是 Node 基线单一真源：engines 放宽到 22 时 v22 也 ok
    const r4 = diagnoseSetup(setupFacts({ enginesNode: '>=22.0.0', nodeVersion: 'v22.5.0' }));
    assert.equal(r4.checks.find((c) => c.id === 'node').state, 'ok');
    assert.equal(SETUP_MIN_NODE_MAJOR, 24);
});
t('unit: setup doctor 端口 open 但 addon 不应答 → warn；git 不可用 → ok 跳过', () => {
    const r = diagnoseSetup(setupFacts({
        rpc: { host: '127.0.0.1', port: 9875, portOpen: true, ping: { ok: false, error: 'timeout' } },
        git: { available: false },
    }));
    assert.equal(r.ok, true);
    assert.equal(r.checks.find((c) => c.id === 'rpc').state, 'warn');
    assert.equal(r.checks.find((c) => c.id === 'git').state, 'ok');
});

// ── 汇总 ──
console.log('');
console.log('UNIT: ' + String(passed) + ' passed, ' + String(failures.length) + ' failed');
if (failures.length) {
    for (const f of failures)
        console.log('  ✗ ' + f);
    process.exit(1);
}
console.log('UNIT_DONE');
process.exit(0);
