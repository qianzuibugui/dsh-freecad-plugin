/**
 * dsh-freecad-plugin —— 体检 / 网格脚本生成器（audit / mesh audit / mesh repair）
 *
 * v2.11.0 拆单体：从 lib/scripts.js 按 family 拆出；lib/scripts.js 仍 re-export 全部生成器（向后兼容）。
 * 这里只拼 Python 源码字符串，不执行、不做 IO。
 */
import { NL, pyLit } from './_shared.js';

export function auditScript(opts = {}) {
    const docName = opts.docName ? String(opts.docName) : null;
    return [
        'import FreeCAD, json',
        'docname = ' + pyLit(docName),
        'HELPER_TYPES = {"App::Origin", "App::Line", "App::Plane", "App::Point", "Sketcher::SketchObject"}',
        'rows = []',
        'for doc in FreeCAD.listDocuments().values():',
        '    if docname and doc.Name != docname:',
        '        continue',
        '    for obj in doc.Objects:',
        '        if obj.TypeId in HELPER_TYPES:',
        '            continue',
        '        sh = getattr(obj, "Shape", None)',
        '        if sh is None:',
        '            continue',
        '        try:',
        '            if sh.isNull():',
        '                continue',
        '        except Exception:',
        '            continue',
        '        e = {"doc": doc.Name, "name": obj.Name, "label": obj.Label, "type": obj.TypeId}',
        '        try:',
        '            e["valid"] = bool(sh.isValid())',
        '            e["solids"] = len(sh.Solids)',
        '            e["faces"] = len(sh.Faces)',
        '            e["volume_mm3"] = round(sh.Volume, 3) if e["solids"] else None',
        '            e["area_mm2"] = round(sh.Area, 3)',
        '            bb = sh.BoundBox',
        '            e["bbox_mm"] = [round(bb.XLength, 2), round(bb.YLength, 2), round(bb.ZLength, 2)]',
        '        except Exception as exc:',
        '            e["error"] = type(exc).__name__ + ": " + str(exc)',
        '        rows.append(e)',
        'print("FC_AUDIT_JSON" + json.dumps(rows, ensure_ascii=False))',
    ].join(NL);
}

// 共享：mesh 体检快照（Python 片段，meshAuditScript / meshRepairScript 共用）。
// 字段：solid / non_manifold / self_intersections / invalid_points / corrupted_facets /
//       invalid_neighbourhood / non_uniform_oriented / components / facets / points / edges /
//       volume_mm3 / area_mm2 / avg_wall_mm（2V/A 启发式，仅供参考）/ verdict。
const MESH_SNAPSHOT_PY = [
    'def _mesh_snapshot(mesh):',
    '    e = {}',
    '    try:',
    '        e["solid"] = bool(mesh.isSolid())',
    '        e["non_manifold"] = bool(mesh.hasNonManifolds())',
    '        e["self_intersections"] = bool(mesh.hasSelfIntersections())',
    '        e["invalid_points"] = bool(mesh.hasInvalidPoints())',
    '        e["corrupted_facets"] = bool(mesh.hasCorruptedFacets())',
    '        e["invalid_neighbourhood"] = bool(mesh.hasInvalidNeighbourhood())',
    '        e["non_uniform_oriented"] = bool(mesh.hasNonUniformOrientedFacets())',
    '        e["components"] = int(mesh.countComponents())',
    '        e["facets"] = int(mesh.CountFacets)',
    '        e["points"] = int(mesh.CountPoints)',
    '        e["edges"] = int(mesh.CountEdges)',
    '        e["volume_mm3"] = round(float(mesh.Volume), 3)',
    '        e["area_mm2"] = round(float(mesh.Area), 3)',
    '        try:',
    '            e["avg_wall_mm"] = round(2.0 * float(mesh.Volume) / float(mesh.Area), 3) if float(mesh.Area) else None',
    '        except Exception:',
    '            e["avg_wall_mm"] = None',
    '        bad = (not e["solid"]) or e["non_manifold"] or e["self_intersections"] or e["invalid_points"] or e["corrupted_facets"] or e["invalid_neighbourhood"] or e["non_uniform_oriented"]',
    '        e["verdict"] = "FAIL" if bad else "PASS"',
    '    except Exception as exc:',
    '        e["verdict"] = "ERROR"',
    '        e["error"] = type(exc).__name__ + ": " + str(exc)',
    '    return e',
];

/**
 * v0.13.0：网格体检脚本（只读）——3D 打印前的网格质量门。
 *
 * 数据源（三选一）：
 *   stlPath  读一个 STL 文件（Mesh.Mesh(path)）
 *   objName  文档里某个对象：Part Shape → MeshPart.meshFromShape 网格化；Mesh::Feature → 它的 .Mesh
 *   都不给   文档里所有带 Shape / Mesh 的对象
 *
 * 检查：isSolid（watertight）/ hasNonManifolds / hasSelfIntersections / hasInvalidPoints /
 *   hasCorruptedFacets / hasInvalidNeighbourhood / hasNonUniformOrientedFacets / countComponents /
 *   facets / points / volume / area / avg_wall_mm（2V/A 启发式，仅供参考）。
 * verdict：PASS（全部干净）/ FAIL（任一问题）/ ERROR（异常）。
 * 结果：成功 print FC_MESHAUDIT_JSON + JSON 数组；失败 print FC_MESHAUDIT_ERR + 原因。
 */
export function meshAuditScript(opts) {
    const docName = opts.docName ?? null;
    const objName = opts.objName ?? null;
    const stlPath = opts.stlPath ?? null;
    const ld = Number.isFinite(Number(opts.ld)) && Number(opts.ld) > 0 ? Number(opts.ld) : 0.1;
    const ad = Number.isFinite(Number(opts.ad)) && Number(opts.ad) > 0 ? Number(opts.ad) : 0.5;
    return [
        'import FreeCAD, json, os',
        'import Mesh, MeshPart',
        'ld = ' + JSON.stringify(ld),
        'ad = ' + JSON.stringify(ad),
        'docname = ' + pyLit(docName),
        'obj_name = ' + pyLit(objName),
        'stl_path = ' + pyLit(stlPath),
        ...MESH_SNAPSHOT_PY,
        'rows = []',
        'err = None',
        'if stl_path:',
        '    try:',
        '        e = _mesh_snapshot(Mesh.Mesh(stl_path))',
        '        e["doc"] = ""',
        '        e["name"] = stl_path',
        '        rows.append(e)',
        '    except Exception as exc:',
        '        err = "读取 STL 失败: " + type(exc).__name__ + ": " + str(exc)',
        'else:',
        '    doc = None',
        '    if docname:',
        '        try:',
        '            doc = FreeCAD.getDocument(docname)',
        '        except Exception:',
        '            err = "文档不存在: " + docname + "（当前打开: " + (", ".join(FreeCAD.listDocuments().keys()) or "无") + "）"',
        '    else:',
        '        docs = list(FreeCAD.listDocuments().values())',
        '        doc = FreeCAD.ActiveDocument or (docs[0] if docs else None)',
        '    if err is None and doc is None:',
        '        err = "没有打开的文档"',
        '    if err is None:',
        '        targets = []',
        '        if obj_name:',
        '            o = doc.getObject(obj_name)',
        '            if o is None:',
        '                err = "对象不存在: " + obj_name',
        '            else:',
        '                targets = [o]',
        '        else:',
        '            targets = [o for o in doc.Objects if (getattr(o, "Shape", None) is not None and not o.Shape.isNull()) or getattr(o, "Mesh", None) is not None]',
        '        for o in targets:',
        '            mm = getattr(o, "Mesh", None)',
        '            sh = getattr(o, "Shape", None)',
        '            try:',
        '                if mm is not None and (sh is None or sh.isNull()):',
        '                    e = _mesh_snapshot(mm)',
        '                elif sh is not None and not sh.isNull():',
        '                    e = _mesh_snapshot(MeshPart.meshFromShape(Shape=sh, LinearDeflection=ld, AngularDeflection=ad, Relative=False))',
        '                else:',
        '                    continue',
        '                e["doc"] = doc.Name',
        '                e["name"] = o.Name',
        '                rows.append(e)',
        '            except Exception as exc:',
        '                rows.append({"doc": doc.Name, "name": o.Name, "verdict": "ERROR", "error": type(exc).__name__ + ": " + str(exc)})',
        '        if not targets and err is None:',
        '            err = "文档 " + doc.Name + " 里没有可体检的带 Shape / Mesh 对象"',
        'if err:',
        '    print("FC_MESHAUDIT_ERR" + err)',
        'else:',
        '    print("FC_MESHAUDIT_JSON" + json.dumps(rows, ensure_ascii=False))',
    ].join(NL);
}

/**
 * v0.13.0：网格修复脚本（写）——把对象的 Shape / Mesh 修一遍，结果存成新的 Mesh::Feature。
 *
 * opts:
 *   docName     文档名（null = 活动文档）
 *   objName     源对象名（必填；Part Shape 或 Mesh::Feature）
 *   newName     新 Mesh::Feature 对象名（null = <objName>_repaired）
 *   stlOutPath  可选：修复后的网格写 STL 到该路径
 *   holeLength  fillupHoles 的洞边长上限（默认 1000）
 *   ld / ad     Shape→网格 精度
 *
 * 修复步骤：removeDuplicatedPoints → removeInvalidPoints →（有则）removeNonManifolds →
 *   （有则）fixSelfIntersections → harmonizeNormals →（非 solid 则）fillupHoles →
 *   removeDuplicatedFacets。before/after 用同一份 _mesh_snapshot 体检。
 * 结果：成功 print FC_MESHREPAIR_JSON + {name, source, steps, before, after, path}；
 *       失败 print FC_MESHREPAIR_ERR + 原因。
 */
export function meshRepairScript(opts) {
    const docName = opts.docName ?? null;
    const objName = String(opts.objName ?? '');
    const newName = opts.newName ?? null;
    const stlOut = opts.stlOutPath ?? null;
    const holeLength = Number.isFinite(Number(opts.holeLength)) ? Number(opts.holeLength) : 1000;
    const ld = Number.isFinite(Number(opts.ld)) && Number(opts.ld) > 0 ? Number(opts.ld) : 0.1;
    const ad = Number.isFinite(Number(opts.ad)) && Number(opts.ad) > 0 ? Number(opts.ad) : 0.5;
    return [
        'import FreeCAD, json, os',
        'import Mesh, MeshPart',
        'docname = ' + pyLit(docName),
        'obj_name = ' + JSON.stringify(objName),
        'new_name = ' + pyLit(newName),
        'stl_out = ' + pyLit(stlOut),
        'hole_length = ' + JSON.stringify(holeLength),
        'ld = ' + JSON.stringify(ld),
        'ad = ' + JSON.stringify(ad),
        ...MESH_SNAPSHOT_PY,
        'doc = None',
        'err = None',
        'if docname:',
        '    try:',
        '        doc = FreeCAD.getDocument(docname)',
        '    except Exception:',
        '        err = "文档不存在: " + docname + "（当前打开: " + (", ".join(FreeCAD.listDocuments().keys()) or "无") + "）"',
        'else:',
        '    docs = list(FreeCAD.listDocuments().values())',
        '    doc = FreeCAD.ActiveDocument or (docs[0] if docs else None)',
        'if err is None and doc is None:',
        '    err = "没有打开的文档"',
        'o = None',
        'if err is None:',
        '    o = doc.getObject(obj_name)',
        '    if o is None:',
        '        err = "对象不存在: " + obj_name',
        'mesh = None',
        'if err is None:',
        '    try:',
        '        mm = getattr(o, "Mesh", None)',
        '        sh = getattr(o, "Shape", None)',
        '        if mm is not None and (sh is None or sh.isNull()):',
        '            mesh = mm.copy()',
        '        elif sh is not None and not sh.isNull():',
        '            mesh = MeshPart.meshFromShape(Shape=sh, LinearDeflection=ld, AngularDeflection=ad, Relative=False)',
        '        if mesh is None:',
        '            err = "对象 " + obj_name + " 既没有 Mesh 也没有 Shape"',
        '    except Exception as exc:',
        '        err = type(exc).__name__ + ": " + str(exc)',
        'if err:',
        '    print("FC_MESHREPAIR_ERR" + err)',
        'else:',
        '    try:',
        '        before = _mesh_snapshot(mesh)',
        '        steps = []',
        '        def _step(label, fn):',
        '            try:',
        '                fn()',
        '                steps.append(label)',
        '            except Exception as exc:',
        '                steps.append(label + " ERR: " + type(exc).__name__ + ": " + str(exc))',
        '        _step("removeDuplicatedPoints", mesh.removeDuplicatedPoints)',
        '        _step("removeInvalidPoints", mesh.removeInvalidPoints)',
        '        if mesh.hasNonManifolds():',
        '            _step("removeNonManifolds", mesh.removeNonManifolds)',
        '        if mesh.hasSelfIntersections():',
        '            _step("fixSelfIntersections", mesh.fixSelfIntersections)',
        '        _step("harmonizeNormals", mesh.harmonizeNormals)',
        '        if not mesh.isSolid():',
        '            _step("fillupHoles", lambda: mesh.fillupHoles(hole_length, 0))',
        '        _step("removeDuplicatedFacets", mesh.removeDuplicatedFacets)',
        '        after = _mesh_snapshot(mesh)',
        '        if new_name is None:',
        '            new_name = obj_name + "_repaired"',
        '        mobj = doc.addObject("Mesh::Feature", new_name)',
        '        mobj.Mesh = mesh',
        '        doc.recompute()',
        '        if stl_out:',
        '            d = os.path.dirname(stl_out)',
        '            if d: os.makedirs(d, exist_ok=True)',
        '            mesh.write(stl_out)',
        '        print("FC_MESHREPAIR_JSON" + json.dumps({"name": mobj.Name, "source": obj_name, "steps": steps, "before": before, "after": after, "path": stl_out}, ensure_ascii=False))',
        '    except Exception as exc:',
        '        print("FC_MESHREPAIR_ERR" + type(exc).__name__ + ": " + str(exc))',
    ].join(NL);
}
