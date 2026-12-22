/**
 * lib/scripts.js 全部 *Script() 生成脚本断言 + py_compile 语法门
 * （自 tests/unit.mjs 拆出——断言正文逐字未动；t / ta 由 ../_harness.mjs 提供）
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync, mkdtempSync, rmSync, mkdirSync, readdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { auditScript, exportScript, snapshotScript, restoreScript, reloadSafetyScript, femProbeScript, activate3DViewScript, techDrawScript, techDrawDimensionScript, meshAuditScript, meshRepairScript, sketchScript, sketchConstraintSpec, spreadsheetScript, partDesignScript, measureScript, assemblyScript, enclosureScript } from '../../lib/scripts.js';
import { parseSkillFrontmatter, readBundledSkill } from '../../lib/skill.js';
import { losslessSanitize, guardToolExecute, capText } from '../../lib/sanitize.js';
import { findPython, pingDaemons, createUtf8Stream, __test as rpcTest } from '../../lib/rpc.js';
import { probePort, freecadExeCandidates, findFreeCADExe, formatLaunchReport, addonDirCandidates, detectAddonDir, isLegacyAddonDir } from '../../lib/launch.js';
import { applyEnvelope, classifyReceipt, rpcFailCode, CODES, isKnownCode } from '../../lib/envelope.js';
import { ok, fail } from '../../lib/receipt.js';
import { createToolSpecs, __internals, TOOL_ORDER } from '../../lib/tool-specs.js';
import { validateEnclosureArgs } from '../../lib/enclosure-args.js';
import { buildCapabilityMatrix, formatCapabilityMatrix, EXPORT_FORMATS, ADDON_WRITE_TOOLS } from '../../lib/capabilities.js';
import { WRITE_TOOLS as MANIFEST_WRITE_TOOLS } from '../../lib/manifest.js';
import { HEADLESS_MARKER, parseHeadlessMarker, buildHeadlessScript, freecadCmdCandidates, findFreecadCmd, __resetFreecadCmdCache, probeFreecadCmd, headlessRun, headlessFailCode } from '../../lib/headless.js';
import { diagnoseSetup, SETUP_MIN_NODE_MAJOR } from '../../lib/setup-doctor.js';
import { probeFemToolchain, createFemProbeCache, FEM_PROBE_TTL_MS } from '../../lib/tools/_fem-probe.js';
import { verifyManifest, sha256File, md5File } from '../../lib/deliver-integrity.js';
import { validateCamArgs, CAM_FEED_DEFAULTS } from '../../lib/cam-args.js';
import { camScript } from '../../lib/scripts/cam.js';
import { parseExecMarker } from '../../lib/tools/_shared.js';
import { createEnv } from '../../lib/tools/_env.js';
import { num as scriptNum, fcPrelude } from '../../lib/scripts/_shared.js';
import { planCleanOut, cleanOut } from '../../scripts/clean-out.mjs';
import net from 'node:net';
import { t, ta } from '../_harness.mjs';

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
            // v3.0.1 补全生成器覆盖（原门漏 cam / techdraw×2 / reloadSafety / audit 带 docName）
            camFace: camScript({ op: 'face', model: 'Part', toolDia: 6, depth: 2 }),
            camPocket: camScript({ op: 'pocket', model: 'Part', toolDia: 6, depth: 5, stepover: 50, gcodePath: 'C:/x/p.ngc' }),
            camProfile: camScript({ op: 'profile', model: 'Part', toolDia: 4, depth: 10, side: 'inside', faces: ['Face1'] }),
            techDraw: techDrawScript({ docName: 'Doc', fmt: 'pdf' }),
            techDrawDim: techDrawDimensionScript({ docName: 'Doc', type: 'Distance', refs: ['Edge0'] }),
            reloadSafety: reloadSafetyScript({ docName: 'Doc', baseDir: '' }),
            auditDoc: auditScript({ docName: 'Doc' }),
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
