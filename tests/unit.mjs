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
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { auditScript, exportScript, snapshotScript, restoreScript, reloadSafetyScript, femProbeScript, activate3DViewScript, meshAuditScript, meshRepairScript, sketchScript, sketchConstraintSpec, spreadsheetScript, partDesignScript } from '../lib/scripts.js';
import { parseSkillFrontmatter } from '../lib/skill.js';
import { losslessSanitize, guardToolExecute, capText } from '../lib/sanitize.js';
import { findPython } from '../lib/rpc.js';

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
