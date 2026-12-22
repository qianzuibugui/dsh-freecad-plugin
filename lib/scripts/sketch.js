/**
 * dsh-freecad-plugin —— Sketcher 约束草图脚本生成器（sketch / sketchConstraintSpec）
 *
 * v2.11.0 拆单体：从 lib/scripts.js 按 family 拆出；lib/scripts.js 仍 re-export 全部生成器（向后兼容）。
 * 这里只拼 Python 源码字符串，不执行、不做 IO。
 */
import { NL, pyLit } from './_shared.js';

/**
 * v0.14.0：把一条约束规格规范成 {type, args}（args = Sketcher.Constraint(type, *args) 的其余参数）。
 *
 * 两种写法：
 *   a) 原样：{type:'Coincident', args:[0,2,1,1]} —— args 直接透传；
 *   b) 命名（常用约束的糖）：Coincident {a:[0,2], b:[1,1]} 或 {geo, pos, geo2, pos2} ·
 *      Horizontal/Vertical/Block {geo} · PointOnObject {geo, pos, geo2} ·
 *      DistanceX/DistanceY/Distance {geo, pos?, value} · Radius/Diameter {geo, value} ·
 *      Equal/Parallel/Perpendicular/Tangent {geo, geo2}。
 * 认不出的写法抛 Error（带可读提示）——由 index.js 折成回执。
 */
export function sketchConstraintSpec(spec) {
    if (spec === null || typeof spec !== 'object' || Array.isArray(spec))
        throw new Error('约束必须是对象，如 {"type":"Coincident","args":[0,2,1,1]}');
    const c = spec;
    const type = String(c.type ?? '').trim();
    if (!type)
        throw new Error('约束缺少 type（如 Coincident / Horizontal / DistanceX）');
    const emit = (args) => {
        const out = { type, args };
        if (c.name !== undefined && c.name !== null && String(c.name).length > 0)
            out.name = String(c.name);
        return out;
    };
    if (Array.isArray(c.args))
        return emit(c.args);
    const has = (k) => c[k] !== undefined && c[k] !== null;
    const pair = (a, b) => (Array.isArray(a) && Array.isArray(b) ? [...a, ...b] : null);
    switch (type) {
        case 'Coincident': {
            const p = pair(c.a, c.b);
            if (p)
                return emit(p);
            if (has('geo') && has('geo2'))
                return emit([c.geo, c.pos ?? 1, c.geo2, c.pos2 ?? 1]);
            break;
        }
        case 'Horizontal':
        case 'Vertical':
        case 'Block':
            if (has('geo'))
                return emit([c.geo]);
            break;
        case 'PointOnObject':
            if (has('geo') && has('geo2'))
                return emit([c.geo, c.pos ?? 1, c.geo2]);
            break;
        case 'DistanceX':
        case 'DistanceY':
        case 'Distance':
        case 'Radius':
        case 'Diameter':
            if (has('geo') && has('value'))
                return emit(has('pos') ? [c.geo, c.pos, c.value] : [c.geo, c.value]);
            break;
        case 'Equal':
        case 'Parallel':
        case 'Perpendicular':
        case 'Tangent':
            if (has('geo') && has('geo2'))
                return emit([c.geo, c.geo2]);
            break;
    }
    throw new Error('约束 ' + type + ' 的写法不认识：给 args:[...]（Sketcher.Constraint 的其余参数），或改用命名写法 ' +
        'Coincident {a,b} / Horizontal {geo} / Vertical {geo} / DistanceX {geo,pos,value} / DistanceY / Radius / Diameter / ' +
        'Equal / Parallel / Perpendicular / Tangent / PointOnObject / Block。');
}

/**
 * v0.14.0：Sketcher 约束草图脚本（写）—— 建草图 / 加几何 / 加约束 / 改约束值 / 删约束 / 解算+体检。
 *
 * opts:
 *   action       'create' | 'add' | 'set_datum' | 'status' | 'delete_constraint'
 *   docName      文档名（null = 活动文档）
 *   sketchName   草图对象名（create 时 = 新建名字，默认 'Sketch'）
 *   geometry     add：几何规格数组（{type,...}，type: line/rect/circle/arc/point/polyline）
 *   constraints  add：约束数组 [{type, args:[...]}]（sketchConstraintSpec 已把命名写法折成 args）
 *   index        set_datum / delete_constraint：约束索引（0 基）或约束名
 *   value        set_datum：数字（mm / rad）或带单位字符串（'30 mm' / '45 deg'）
 *
 * 回执：成功 print FC_SKETCH_JSON + 状态（solve 码 / dof / fully_constrained / conflicting / redundant /
 *   area / bbox / geometry 清单 / constraints 清单）；失败 print FC_SKETCH_ERR + 原因。
 *   solve 码（FreeCAD solve() 文档）：0 成功 / -1 求解错误 / -2 冗余 / -3 冲突 / -4 过约束 / -5 畸形。
 *   面积：Sketch.Shape 是 Wire（无 Face）→ 对每条闭合 wire 取 Part.Face(wire).Area 再求和。
 */
export function sketchScript(opts) {
    const action = String(opts.action ?? 'status');
    const docName = opts.docName ?? null;
    const sketchName = opts.sketchName ? String(opts.sketchName) : null;
    const geometry = Array.isArray(opts.geometry) ? opts.geometry : [];
    const constraints = Array.isArray(opts.constraints) ? opts.constraints : [];
    const index = opts.index ?? null;
    const value = opts.value ?? null;
    const dryRun = opts.dryRun === true;
    return [
        'import FreeCAD, Part, Sketcher, json, math, os, time, tempfile',
        'action = ' + JSON.stringify(action),
        'docname = ' + pyLit(docName),
        'sk_name = ' + pyLit(sketchName),
        'geom_spec = json.loads(' + pyLit(JSON.stringify(geometry)) + ')',
        'cons_spec = json.loads(' + pyLit(JSON.stringify(constraints)) + ')',
        'cindex = ' + pyLit(index),
        'cvalue = ' + pyLit(value),
        'dry_run = ' + (dryRun ? 'True' : 'False'),
        '',
        'class _SkFail(Exception):',
        '    pass',
        '',
        'def _pt(v, what="点"):',
        '    if not isinstance(v, (list, tuple)) or len(v) < 2:',
        '        raise _SkFail(what + " 必须是 [x, y]（可选第三个数 z）")',
        '    z = float(v[2]) if len(v) > 2 else 0.0',
        '    return FreeCAD.Vector(float(v[0]), float(v[1]), z)',
        '',
        'def _xyz(v):',
        '    return [round(float(v.x), 4), round(float(v.y), 4), round(float(v.z), 4)]',
        '',
        'def _geom_objs(g):',
        '    t = str(g.get("type", "")).lower()',
        '    if t == "line":',
        '        return [Part.LineSegment(_pt(g.get("from"), "from"), _pt(g.get("to"), "to"))]',
        '    if t == "circle":',
        '        return [Part.Circle(_pt(g.get("center"), "center"), FreeCAD.Vector(0, 0, 1), float(g.get("radius")))]',
        '    if t == "arc":',
        '        cc = Part.Circle(_pt(g.get("center"), "center"), FreeCAD.Vector(0, 0, 1), float(g.get("radius")))',
        '        return [Part.ArcOfCircle(cc, math.radians(float(g.get("start", 0))), math.radians(float(g.get("end", 90))))]',
        '    if t == "point":',
        '        return [Part.Point(_pt(g.get("at"), "at"))]',
        '    if t == "rect":',
        '        a = _pt(g.get("at") or [0, 0], "at")',
        '        w = float(g.get("width")); h = float(g.get("height"))',
        '        if w == 0 or h == 0:',
        '            raise _SkFail("rect 的 width / height 必须非零")',
        '        q = lambda dx, dy: FreeCAD.Vector(a.x + dx, a.y + dy, a.z)',
        '        return [Part.LineSegment(q(0, 0), q(w, 0)), Part.LineSegment(q(w, 0), q(w, h)),',
        '                Part.LineSegment(q(w, h), q(0, h)), Part.LineSegment(q(0, h), q(0, 0))]',
        '    if t == "polyline":',
        '        pts = g.get("points") or []',
        '        if len(pts) < 2:',
        '            raise _SkFail("polyline 至少 2 个点")',
        '        vs = [_pt(p, "points") for p in pts]',
        '        out = [Part.LineSegment(vs[i], vs[i + 1]) for i in range(len(vs) - 1)]',
        '        if bool(g.get("closed", True)) and len(vs) > 2:',
        '            out.append(Part.LineSegment(vs[-1], vs[0]))',
        '        return out',
        '    raise _SkFail("不认识的几何类型: " + str(g.get("type")))',
        '',
        'def _sk_status(doc, sk):',
        '    out = {"doc": doc.Name, "sketch": sk.Name, "type": sk.TypeId}',
        '    out["solve"] = int(sk.solve())',
        '    try:',
        '        doc.recompute()',
        '    except Exception:',
        '        pass',
        '    out["dof"] = int(sk.DoF)',
        '    out["fully_constrained"] = bool(sk.FullyConstrained)',
        '    # FreeCAD 的 ConflictingConstraints / RedundantConstraints 是 1 基索引（实测：加冲突 DistanceX 后',
        '    # 报 [10,12]，实际 0 基是 #9/#11；删 0 基 #11 即恢复 solve 0）→ 转 0 基，与下面的 constraints 清单对齐。',
        '    out["conflicting"] = [int(i) - 1 for i in sk.ConflictingConstraints]',
        '    out["redundant"] = [int(i) - 1 for i in sk.RedundantConstraints]',
        '    out["partially_redundant"] = [int(i) - 1 for i in sk.PartiallyRedundantConstraints]',
        '    out["malformed"] = [int(i) - 1 for i in sk.MalformedConstraints]',
        '    out["geometry_count"] = int(sk.GeometryCount)',
        '    out["constraint_count"] = int(sk.ConstraintCount)',
        '    out["closed"] = False',
        '    out["area"] = None',
        '    out["bbox"] = None',
        '    try:',
        '        sh = sk.Shape',
        '        if not sh.isNull():',
        '            bb = sh.BoundBox',
        '            out["bbox"] = [round(bb.XLength, 4), round(bb.YLength, 4), round(bb.ZLength, 4)]',
        '            areas = []',
        '            for w in sh.Wires:',
        '                try:',
        '                    if w.isClosed():',
        '                        areas.append(Part.Face(w).Area)',
        '                except Exception:',
        '                    pass',
        '            if areas:',
        '                out["closed"] = True',
        '                out["area"] = round(sum(areas), 4)',
        '    except Exception as exc:',
        '        out["shape_error"] = type(exc).__name__ + ": " + str(exc)',
        '    gl = []',
        '    for i, g in enumerate(sk.Geometry):',
        '        d = {"i": i, "type": type(g).__name__}',
        '        try:',
        '            if sk.getConstruction(i):',
        '                d["construction"] = True',
        '        except Exception:',
        '            pass',
        '        try:',
        '            if hasattr(g, "StartPoint"):',
        '                d["from"] = _xyz(g.StartPoint); d["to"] = _xyz(g.EndPoint)',
        '            if hasattr(g, "Center"):',
        '                d["center"] = _xyz(g.Center); d["radius"] = round(float(g.Radius), 4)',
        '        except Exception:',
        '            pass',
        '        gl.append(d)',
        '    out["geometry"] = gl',
        '    cl = []',
        '    for i, c in enumerate(sk.Constraints):',
        '        d = {"i": i, "type": c.Type}',
        '        if c.Name:',
        '            d["name"] = c.Name',
        '        if not c.Driving:',
        '            d["driving"] = False',
        '        if c.Value:',
        '            d["value"] = round(float(c.Value), 6)',
        '        d["first"] = [int(c.First), int(c.FirstPos)]',
        '        if int(c.Second) != -2000:',
        '            d["second"] = [int(c.Second), int(c.SecondPos)]',
        '        if int(getattr(c, "Third", -2000)) != -2000:',
        '            d["third"] = [int(c.Third), int(c.ThirdPos)]',
        '        cl.append(d)',
        '    out["constraints"] = cl',
        '    return out',
        '',
        'def _sketch_of(doc, name):',
        '    if not name:',
        '        raise _SkFail("sketch 必填：草图对象名（create 时 = 新建名字）")',
        '    sk = doc.getObject(name)',
        '    if sk is None:',
        '        names = [o.Name for o in doc.Objects if o.TypeId == "Sketcher::SketchObject"]',
        '        raise _SkFail("草图不存在: " + name + "（文档 " + doc.Name + " 的 SketchObject: " + (", ".join(names) or "无") + "）")',
        '    if sk.TypeId != "Sketcher::SketchObject":',
        '        raise _SkFail("对象 " + name + " 不是草图（TypeId=" + sk.TypeId + "）")',
        '    return sk',
        '',
        'def _find_ci(sk, idx):',
        '    if isinstance(idx, str):',
        '        for i, c in enumerate(sk.Constraints):',
        '            if c.Name == idx:',
        '                return i',
        '        raise _SkFail("找不到名为 " + idx + " 的约束")',
        '    i = int(idx)',
        '    if i < 0 or i >= sk.ConstraintCount:',
        '        raise _SkFail("约束索引越界: " + str(i) + "（共 " + str(sk.ConstraintCount) + " 条）")',
        '    return i',
        '',
        'def _sk_main(doc):',
        '    if action == "create":',
        '        nm = sk_name or "Sketch"',
        '        if doc.getObject(nm) is not None:',
        '            raise _SkFail("文档里已有同名对象: " + nm + "（换个 sketch 名）")',
        '        sk = doc.addObject("Sketcher::SketchObject", nm)',
        '        doc.recompute()',
        '        out = _sk_status(doc, sk)',
        '        out["created"] = True',
        '        return out',
        '    sk = _sketch_of(doc, sk_name)',
        '    if action == "add":',
        '        added_g = []',
        '        for gi, g in enumerate(geom_spec):',
        '            try:',
        '                objs = _geom_objs(g)',
        '                construction = bool(g.get("construction", False))',
        '                for o in objs:',
        '                    sk.addGeometry(o, construction)',
        '                    added_g.append(sk.GeometryCount - 1)',
        '            except Exception as exc:',
        '                raise _SkFail("geometry[" + str(gi) + "]: " + type(exc).__name__ + ": " + str(exc))',
        '        added_c = []',
        '        for ci, c in enumerate(cons_spec):',
        '            try:',
        '                con = Sketcher.Constraint(str(c.get("type")), *list(c.get("args") or []))',
        '                sk.addConstraint(con)',
        '                idx = sk.ConstraintCount - 1',
        '                if c.get("name"):',
        '                    sk.renameConstraint(idx, str(c.get("name")))',
        '                added_c.append(idx)',
        '            except Exception as exc:',
        '                raise _SkFail("constraint[" + str(ci) + "] " + str(c.get("type")) + ": " + type(exc).__name__ + ": " + str(exc))',
        '        out = _sk_status(doc, sk)',
        '        out["added_geometry"] = added_g',
        '        out["added_constraints"] = added_c',
        '        return out',
        '    if action == "set_datum":',
        '        if cindex is None:',
        '            raise _SkFail("set_datum 需要 index（约束索引或约束名）")',
        '        if cvalue is None:',
        '            raise _SkFail("set_datum 需要 value（新值）")',
        '        ci = _find_ci(sk, cindex)',
        '        old = float(sk.Constraints[ci].Value)',
        '        try:',
        '            v = FreeCAD.Units.Quantity(cvalue) if isinstance(cvalue, str) else float(cvalue)',
        '            sk.setDatum(ci, v)',
        '        except Exception as exc:',
        '            raise _SkFail("setDatum(" + str(ci) + ") 失败: " + type(exc).__name__ + ": " + str(exc))',
        '        out = _sk_status(doc, sk)',
        '        out["changed"] = {"index": ci, "from": round(old, 6), "to": round(float(sk.Constraints[ci].Value), 6)}',
        '        return out',
        '    if action == "delete_constraint":',
        '        if cindex is None:',
        '            raise _SkFail("delete_constraint 需要 index（约束索引或约束名）")',
        '        ci = _find_ci(sk, cindex)',
        '        sk.delConstraint(ci)',
        '        out = _sk_status(doc, sk)',
        '        out["deleted_constraint"] = ci',
        '        return out',
        '    if action == "status":',
        '        return _sk_status(doc, sk)',
        '    raise _SkFail("不认识的 action: " + str(action) + "（create | add | set_datum | status | delete_constraint）")',
        '',
        'doc = None',
        'if docname:',
        '    try:',
        '        doc = FreeCAD.getDocument(docname)',
        '    except Exception:',
        '        print("FC_SKETCH_ERR" + "文档不存在: " + docname + "（当前打开: " + (", ".join(FreeCAD.listDocuments().keys()) or "无") + "）")',
        'else:',
        '    docs = list(FreeCAD.listDocuments().values())',
        '    doc = FreeCAD.ActiveDocument or (docs[0] if docs else None)',
        '    if doc is None:',
        '        print("FC_SKETCH_ERR" + "没有打开的文档")',
        'if doc is not None:',
        '    _sk_tx = action in ("create", "add", "set_datum", "delete_constraint")',
        '    try:',
        '        if dry_run and _sk_tx:',
        '            _sk_tmp = os.path.join(tempfile.gettempdir(), "fc_sketch_dry_" + str(os.getpid()) + "_" + str(int(time.time() * 1000)) + ".FCStd")',
        '            _sk_clone = None',
        '            try:',
        '                doc.saveCopy(_sk_tmp)',
        '                _sk_clone = FreeCAD.open(_sk_tmp)',
        '                _sk_result = _sk_main(_sk_clone)',
        '                _sk_result["doc"] = doc.Name',
        '                _sk_result["dry_run"] = True',
        '                _sk_result["reverted"] = True',
        '            finally:',
        '                if _sk_clone is not None:',
        '                    try:',
        '                        FreeCAD.closeDocument(_sk_clone.Name)',
        '                    except Exception:',
        '                        pass',
        '                try:',
        '                    if os.path.exists(_sk_tmp):',
        '                        os.remove(_sk_tmp)',
        '                except Exception:',
        '                    pass',
        '                try:',
        '                    FreeCAD.setActiveDocument(doc.Name)',
        '                except Exception:',
        '                    pass',
        '        else:',
        '            if _sk_tx:',
        '                doc.openTransaction("fc_sketch:" + action)',
        '            _sk_result = _sk_main(doc)',
        '            if _sk_tx:',
        '                doc.commitTransaction()',
        '        print("FC_SKETCH_JSON" + json.dumps(_sk_result, ensure_ascii=False))',
        '    except Exception as exc:',
        '        if _sk_tx and not dry_run:',
        '            try:',
        '                doc.abortTransaction()',
        '                doc.recompute()',
        '            except Exception:',
        '                pass',
        '        print("FC_SKETCH_ERR" + (str(exc) if isinstance(exc, _SkFail) else type(exc).__name__ + ": " + str(exc)))',
    ].join(NL);
}
