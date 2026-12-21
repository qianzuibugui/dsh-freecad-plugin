/**
 * 无头通道 e2e（v2.9.0）：真 freecadcmd 子进程，**全程不依赖 FreeCAD GUI / addon RPC**——
 * 这本身就是「通道分离做对了」的验收判据（GUI 关着也能跑）。
 *
 * 走 lib/headless.js 的 headlessRun（与 fc_headless 工具同一条传输），七段：
 *   A) 基础作业：Part 布尔体积（OCC 浮点容差）+ fc_hl_emit + 中文 stdout
 *   B) 异常作业：harness 兜底——未捕获异常折成 ok:false 带 traceback（exit code 不可信）
 *   C) 导出回读：step/brep/iges 走 Part.export+Part.read；stl 走 MeshPart+Mesh 网格路径；
 *      3mf 走 Mesh.export；glb 预期脚本级失败（ImportGui GUI-only，诚实边界）
 *   D) PartDesign：pad(Midplane) + pocket(ThroughAll) + PolarPattern(Z_Axis) 解析体积
 *   E) Assembly：ground + Fixed 关节 solve——求解器真的把零件挪到 JCS 重合位（无头可用）
 *   F) doc 生命周期：作业 1 建文档存盘 → 作业 2 用 doc 参数打开（freecadcmd 文件参数）改存
 *   G) ViewObject 边界：ShapeColor 无头 AttributeError → 折成 ok:false（GUI-only 能力）
 *
 * 跑法：node tests/e2e-headless.mjs   （需要 FreeCAD 已安装——freecadcmd.exe 可被探测到；
 * 探测不到时 SKIP + exit 0，不硬失败）
 * 任何断言失败 exit 1。
 */
import { mkdtempSync, rmSync, existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { headlessRun, probeFreecadCmd, HEADLESS_MARKER } from '../lib/headless.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const outDir = path.join(here, 'out');

const failures = [];
const expect = (k, cond, detail) => {
    if (!cond)
        failures.push(k + (detail ? ': ' + String(detail).slice(0, 300) : ''));
    else
        console.error('✓ ' + k);
};
const say = (k, v) => console.error('· ' + k + ': ' + (typeof v === 'string' ? v : JSON.stringify(v)).slice(0, 200));

// 前置：freecadcmd 探测（探测不到 = 环境没装 FreeCAD → SKIP）
const probe = probeFreecadCmd({});
if (!probe.found) {
    console.log('E2E_HEADLESS_SKIP: freecadcmd.exe 未探测到（' + String(probe.error ?? '') + '）——跳过无头 e2e');
    process.exit(0);
}
say('freecadcmd', probe.path + '（' + probe.source + '）');

const tmpOut = mkdtempSync(path.join(os.tmpdir(), 'fc-hl-e2e-'));
/** 跑一个作业并断言传输成功；返回标记 JSON 的 result（失败则记 failures 并返回 null）。 */
const run = async (name, userSource, opts = {}) => {
    const t0 = Date.now();
    const r = await headlessRun({ userSource, timeoutMs: opts.timeoutMs ?? 120000, ...opts });
    const ms = Date.now() - t0;
    if (!r.ok) {
        expect(name + '.transport', false, r.kind + ': ' + String(r.error) +
            (r.meta && r.meta.stderrTail ? ' | stderr: ' + String(r.meta.stderrTail).slice(-200) : ''));
        return null;
    }
    say(name, ms + 'ms · exit ' + String(r.meta.exitCode));
    return r.result ?? {};
};
const near = (a, b, tol = 1e-3) => Math.abs(Number(a) - Number(b)) <= tol;

// ─────────────────────────── A) 基础作业 ───────────────────────────
{
    const res = await run('A.basic', [
        'import FreeCAD as App',
        'import Part',
        'print("无头 e2e 中文 stdout 自检")',
        'b1 = Part.makeBox(10, 10, 10)',
        'b2 = Part.makeBox(10, 10, 10, App.Vector(5, 5, 5))',
        'fused = b1.fuse(b2)',
        'cut = b1.cut(b2)',
        'fc_hl_emit({"ok": True, "result": {"fuse": fused.Volume, "cut": cut.Volume, "valid": fused.isValid()}})',
    ].join('\n'));
    if (res) {
        // 两个 10³ 方块重叠 5³：fuse = 2000−125 = 1875，cut = 1000−125 = 875（OCC 浮点容差）
        expect('A.fuse_vol', near(res.result.fuse, 1875, 1e-6), res.result.fuse);
        expect('A.cut_vol', near(res.result.cut, 875, 1e-6), res.result.cut);
        expect('A.valid', res.result.valid === true);
    }
}

// ─────────────────────────── B) 异常作业（harness 兜底）───────────────────────────
{
    const res = await run('B.exception', 'raise ValueError("无头 e2e 故意失败")');
    if (res) {
        expect('B.transport_ok_script_failed', res.ok === false, JSON.stringify(res).slice(0, 200));
        expect('B.error_type', String(res.error ?? '').includes('ValueError'), res.error);
        expect('B.traceback', String(res.error ?? '').includes('Traceback'), String(res.error ?? '').slice(0, 80));
    }
}

// ─────────────────────────── C) 导出回读 ───────────────────────────
{
    const p = (f) => JSON.stringify(path.join(outDir, 'headless_e2e' + f));
    const res = await run('C.export', [
        'import FreeCAD as App',
        'import Part, os',
        'doc = App.newDocument("FcHlExport")',
        'o = doc.addObject("Part::Feature", "S")',
        'o.Shape = Part.makeBox(10, 10, 10)',
        'out = {}',
        'here = ' + JSON.stringify(outDir),
        'for fmt, ext in [("step", ".step"), ("brep", ".brep"), ("iges", ".iges")]:',
        '    fp = os.path.join(here, "headless_e2e" + ext)',
        '    Part.export([o], fp)',
        '    rd = Part.read(fp)',
        '    out[fmt] = {"bytes": os.path.getsize(fp), "solids": len(rd.Solids),',
        '                "volume": rd.Volume if rd.Solids else None}',
        'import Mesh, MeshPart',
        'stl = os.path.join(here, "headless_e2e.stl")',
        'm = Mesh.Mesh()',
        'm.addMesh(MeshPart.meshFromShape(Shape=o.Shape, LinearDeflection=0.1, AngularDeflection=0.5, Relative=False))',
        'm.write(stl)',
        'rdm = Mesh.Mesh(stl)',
        'out["stl"] = {"bytes": os.path.getsize(stl), "facets": rdm.CountFacets, "isSolid": rdm.isSolid(), "volume": rdm.Volume}',
        'tmf = os.path.join(here, "headless_e2e.3mf")',
        'Mesh.export([o], tmf)',
        'rd3 = Mesh.Mesh(tmf)',
        'out["3mf"] = {"bytes": os.path.getsize(tmf), "facets": rd3.CountFacets}',
        'App.closeDocument(doc.Name)',
        'fc_hl_emit({"ok": True, "result": out})',
    ].join('\n'));
    if (res) {
        const r = res.result ?? {};
        expect('C.step', r.step && r.step.bytes > 0 && r.step.solids === 1 && near(r.step.volume, 1000, 1e-6), JSON.stringify(r.step));
        expect('C.brep', r.brep && r.brep.solids === 1 && near(r.brep.volume, 1000, 1e-6), JSON.stringify(r.brep));
        expect('C.iges', r.iges && r.iges.bytes > 0 && r.iges.solids === 0, JSON.stringify(r.iges));
        expect('C.stl', r.stl && r.stl.facets > 0 && r.stl.isSolid === true && near(r.stl.volume, 1000, 0.5), JSON.stringify(r.stl));
        expect('C.3mf', r['3mf'] && r['3mf'].facets > 0, JSON.stringify(r['3mf']));
    }
    // glb：ImportGui GUI-only——脚本级失败，错误信息必须点名 Gui（诚实边界，不静默）
    const glb = await run('C.glb_boundary', [
        'import FreeCAD as App',
        'import Part',
        'doc = App.newDocument("FcHlGlb")',
        'o = doc.addObject("Part::Feature", "S")',
        'o.Shape = Part.makeBox(1, 1, 1)',
        'import ImportGui',
        'ImportGui.export([o], ' + p('.glb') + ')',
        'fc_hl_emit({"ok": True})',
    ].join('\n'));
    if (glb) {
        expect('C.glb_fails', glb.ok === false, JSON.stringify(glb).slice(0, 200));
        expect('C.glb_reason', /Gui/i.test(String(glb.error ?? '')), String(glb.error ?? '').slice(0, 120));
    }
}

// ─────────────────────────── D) PartDesign ───────────────────────────
{
    // 体积解析值：pad r=10 h=5（Midplane）；pocket r=2 通孔；polar 4 孔
    const res = await run('D.partdesign', [
        'import FreeCAD as App',
        'import Part, math',
        'doc = App.newDocument("FcHlPD")',
        'body = doc.addObject("PartDesign::Body", "Body")',
        'doc.recompute()',
        'roles = {o.Role: o for o in (body.Origin.OriginFeatures if body.Origin else [])}',
        'xy = roles.get("XY_Plane"); zaxis = roles.get("Z_Axis")',
        'out = {"origin": body.Origin is not None, "z_axis": zaxis is not None}',
        'sk1 = doc.addObject("Sketcher::SketchObject", "Sk1")',
        'sk1.AttachmentSupport = [(xy, "")]; sk1.MapMode = "FlatFace"',
        'sk1.addGeometry(Part.Circle(App.Vector(0,0,0), App.Vector(0,0,1), 10), False)',
        'body.addObject(sk1)',
        'pad = doc.addObject("PartDesign::Pad", "Pad")',
        'pad.Profile = sk1; pad.Length = 5.0; pad.Midplane = True',
        'body.addObject(pad); doc.recompute()',
        'out["pad"] = body.Shape.Volume',
        'sk2 = doc.addObject("Sketcher::SketchObject", "Sk2")',
        'sk2.AttachmentSupport = [(xy, "")]; sk2.MapMode = "FlatFace"',
        'sk2.addGeometry(Part.Circle(App.Vector(6,0,0), App.Vector(0,0,1), 2), False)',
        'body.addObject(sk2)',
        'pk = doc.addObject("PartDesign::Pocket", "Pocket")',
        'pk.Profile = sk2; pk.Type = "ThroughAll"; pk.Midplane = True',
        'body.addObject(pk); doc.recompute()',
        'out["pocket"] = body.Shape.Volume',
        'pp = doc.addObject("PartDesign::PolarPattern", "PolarPattern")',
        'pp.Originals = [pk]; pp.Axis = (zaxis, [""]); pp.Mode = "Extent"',
        'pp.Angle = 360.0; pp.Occurrences = 4',
        'body.addObject(pp); doc.recompute()',
        'out["polar"] = body.Shape.Volume',
        'out["tip"] = body.Tip.Name if body.Tip else None',
        'App.closeDocument(doc.Name)',
        'fc_hl_emit({"ok": True, "result": out})',
    ].join('\n'));
    if (res) {
        const r = res.result ?? {};
        const VOL_DISK = Math.PI * 100 * 5;   // r=10 h=5
        const VOL_HOLE = Math.PI * 4 * 5;     // r=2 h=5
        expect('D.origin', r.origin === true && r.z_axis === true, JSON.stringify(r));
        expect('D.pad', near(r.pad, VOL_DISK, 1e-2), r.pad);
        expect('D.pocket', near(r.pocket, VOL_DISK - VOL_HOLE, 1e-2), r.pocket);
        expect('D.polar', near(r.polar, VOL_DISK - 4 * VOL_HOLE, 1e-2), r.polar);
        expect('D.tip', r.tip === 'PolarPattern', r.tip);
    }
}

// ─────────────────────────── E) Assembly ───────────────────────────
{
    const res = await run('E.assembly', [
        'import FreeCAD as App',
        'import Part, JointObject',
        'doc = App.newDocument("FcHlAsm")',
        'p1 = doc.addObject("Part::Feature", "P1"); p1.Shape = Part.makeBox(10, 10, 10)',
        'p2 = doc.addObject("Part::Feature", "P2"); p2.Shape = Part.makeBox(10, 10, 10, App.Vector(30, 0, 0))',
        'asm = doc.addObject("Assembly::AssemblyObject", "Assembly")',
        'try:',
        '    asm.Type = "Assembly"',
        'except Exception:',
        '    pass',
        'jg = asm.newObject("Assembly::JointGroup", "Joints")',
        'asm.addObject(p1); asm.addObject(p2); doc.recompute()',
        'g = jg.newObject("App::FeaturePython", "Ground_P1")',
        'JointObject.GroundedJoint(g, p1)',
        'doc.recompute()',
        'out = {"ground_solve": int(asm.solve())}',
        'j = jg.newObject("App::FeaturePython", "J_Fixed")',
        'JointObject.Joint(j, JointObject.JointTypes.index("Fixed"))',
        'j.Detach1 = True; j.Detach2 = True',
        'j.Reference1 = (p1, ["Face1", "Vertex1"])',
        'j.Reference2 = (p2, ["Face1", "Vertex1"])',
        'j.Placement1 = App.Placement(App.Vector(10, 0, 0), App.Rotation())',
        'j.Placement2 = App.Placement(App.Vector(0, 0, 0), App.Rotation())',
        'doc.recompute()',
        'out["solve"] = int(asm.solve())',
        'out["p2"] = [p2.Placement.Base.x, p2.Placement.Base.y, p2.Placement.Base.z]',
        'out["vo"] = str(getattr(j, "ViewObject", "MISSING"))',
        'App.closeDocument(doc.Name)',
        'fc_hl_emit({"ok": True, "result": out})',
    ].join('\n'));
    if (res) {
        const r = res.result ?? {};
        expect('E.ground', r.ground_solve === 0, r.ground_solve);
        expect('E.solve', r.solve === 0, r.solve);
        // Fixed 关节 JCS 重合语义：p2 从 x=30 几何位被挪到 JCS1 全局位 (10,0,0)
        expect('E.moved', Array.isArray(r.p2) && near(r.p2[0], 10, 1e-3) && near(r.p2[1], 0, 1e-3) && near(r.p2[2], 0, 1e-3), JSON.stringify(r.p2));
        expect('E.vo_none', r.vo === 'None', r.vo);
    }
}

// ─────────────────────────── F) doc 生命周期（freecadcmd 文件参数）───────────────────────────
{
    const docPath = path.join(tmpOut, 'fc_hl_e2e_doc.FCStd');
    // 作业 1：建文档 + 存盘
    const j1 = await run('F.save', [
        'import FreeCAD as App',
        'import Part',
        'doc = App.newDocument("FcHlLifecycle")',
        'o = doc.addObject("Part::Feature", "Seed")',
        'o.Shape = Part.makeBox(1, 1, 1)',
        'doc.saveAs(' + JSON.stringify(docPath) + ')',
        'fc_hl_emit({"ok": True, "result": {"saved": True}})',
    ].join('\n'));
    expect('F.saved_file', j1 !== null && j1.ok === true && existsSync(docPath), String(j1).slice(0, 150));
    // 作业 2：doc 参数打开（freecadcmd 先开文档再跑脚本）→ 改 → 存
    // ⚠ 探针实测：freecadcmd 文件参数打开的文档名 = 文件名干（fc_hl_e2e_doc），不是文件内部 Name。
    const docStem = 'fc_hl_e2e_doc';
    const j2 = await run('F.open_modify', [
        'import FreeCAD as App',
        'import Part',
        'out = {"docs_at_start": list(App.listDocuments().keys())}',
        'doc = App.getDocument(' + JSON.stringify(docStem) + ')',
        'out["had_seed"] = doc.getObject("Seed") is not None',
        'o2 = doc.addObject("Part::Feature", "Added")',
        'o2.Shape = Part.makeBox(2, 2, 2)',
        'doc.recompute()',
        'doc.save()',
        'out["objects_after"] = sorted(o.Name for o in doc.Objects if o.TypeId == "Part::Feature")',
        'fc_hl_emit({"ok": True, "result": out})',
    ].join('\n'), { doc: docPath });
    if (j2) {
        const r = j2.result ?? {};
        expect('F.doc_opened', Array.isArray(r.docs_at_start) && r.docs_at_start.includes(docStem), JSON.stringify(r.docs_at_start));
        expect('F.seed_present', r.had_seed === true, JSON.stringify(r));
        expect('F.modified', Array.isArray(r.objects_after) && r.objects_after.includes('Added') && r.objects_after.includes('Seed'), JSON.stringify(r.objects_after));
    }
}

// ─────────────────────────── G) ViewObject 边界 ───────────────────────────
{
    const res = await run('G.viewobject', [
        'import FreeCAD as App',
        'doc = App.newDocument("FcHlVO")',
        'o = doc.addObject("Part::Feature", "O")',
        'o.ShapeColor = (1.0, 0.0, 0.0)',
        'fc_hl_emit({"ok": True})',
    ].join('\n'));
    if (res) {
        expect('G.fails', res.ok === false, JSON.stringify(res).slice(0, 200));
        expect('G.reason', /ShapeColor|ViewObject|attribute/i.test(String(res.error ?? '')), String(res.error ?? '').slice(0, 120));
    }
}

// ─────────────────────────── 汇总 ───────────────────────────
rmSync(tmpOut, { recursive: true, force: true });
console.log('');
if (failures.length) {
    console.log('E2E_HEADLESS_FAIL: ' + String(failures.length) + ' 处断言失败');
    for (const f of failures)
        console.log('  ✗ ' + f);
    process.exit(1);
}
console.log('E2E_HEADLESS_PASS: 全部断言通过（freecadcmd = ' + probe.path + '）');
process.exit(0);