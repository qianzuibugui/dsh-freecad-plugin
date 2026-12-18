/**
 * 随包 Python 脚本单一真源：index.js（工具面）与 tests/e2e.mjs（联调）共用同一份代码，
 * 避免"测的和跑的不是同一份"。脚本经 execute_code 在 FreeCAD GUI 线程执行，
 * 结果以 FC_AUDIT_JSON / FC_EXPORT_JSON / FC_EXPORT_ERR 标记行回传，由 Node 侧解析。
 */
const NL = String.fromCharCode(10);

/** 几何体检：遍历所有文档带 Shape 的对象，print 一行 FC_AUDIT_JSON + JSON 数组。 */
export function auditScript() {
    return [
        'import FreeCAD, json',
        'rows = []',
        'for doc in FreeCAD.listDocuments().values():',
        '    for obj in doc.Objects:',
        '        sh = getattr(obj, "Shape", None)',
        '        if sh is None or sh.isNull():',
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

/**
 * 导出脚本。opts：
 *   fmt      'glb' | 'step' | 'stl'
 *   docName  文档名（null = 活动文档，再退到第一个文档）
 *   objNames 对象名数组（空 = 全部带 Shape 的对象）
 *   outPath  输出文件绝对路径（null = baseDir 自动命名）
 *   baseDir  自动命名时的落盘目录（空 = ~/Documents/freecad-exports）
 * 结果：成功 print FC_EXPORT_JSON + JSON；失败 print FC_EXPORT_ERR + 原因。
 */
export function exportScript(opts) {
    const fmt = String(opts.fmt ?? 'glb');
    const docName = opts.docName ?? null;
    const objNames = Array.isArray(opts.objNames) ? opts.objNames : [];
    const outPath = opts.outPath ?? null;
    const baseDir = String(opts.baseDir ?? '');
    // JSON.stringify(null) 得到字符串 "null"，Python 不认——null 参数要落到 Python 的 None。
    const pyLit = (x) => (x === null || x === undefined ? 'None' : JSON.stringify(x));
    return [
        'import FreeCAD, os, json, hashlib, time',
        'fmt = ' + JSON.stringify(fmt),
        'docname = ' + pyLit(docName),
        'names = ' + JSON.stringify(objNames),
        'out = ' + pyLit(outPath),
        'base_dir = ' + JSON.stringify(baseDir),
        'doc = None',
        'err = None',
        'if docname:',
        '    try:',
        '        doc = FreeCAD.getDocument(docname)',
        '    except Exception:',
        '        err = "文档不存在: " + docname + "（当前打开: " + (", ".join(FreeCAD.listDocuments().keys()) or "无") + ")"',
        'else:',
        '    docs = list(FreeCAD.listDocuments().values())',
        '    doc = FreeCAD.ActiveDocument or (docs[0] if docs else None)',
        'objs = []',
        'if err is None and doc is None:',
        '    err = "没有打开的文档"',
        'if err is None:',
        '    missing = []',
        '    for n in names:',
        '        o = doc.getObject(n)',
        '        if o is None: missing.append(n)',
        '        else: objs.append(o)',
        '    if missing:',
        '        err = "对象不存在: " + ", ".join(missing)',
        '        objs = []',
        '    if not objs:',
        '        objs = [o for o in doc.Objects if getattr(o, "Shape", None) is not None and not o.Shape.isNull()]',
        '    if not objs and err is None:',
        '        err = "文档 " + doc.Name + " 里没有可导出的带 Shape 对象"',
        'if err:',
        '    print("FC_EXPORT_ERR" + err)',
        'else:',
        '    try:',
        '        if out is None:',
        '            d = base_dir or os.path.join(os.path.expanduser("~"), "Documents", "freecad-exports")',
        '            os.makedirs(d, exist_ok=True)',
        '            ext = "stp" if fmt == "step" else fmt',
        '            out = os.path.join(d, doc.Name + "_" + time.strftime("%Y%m%d-%H%M%S") + "." + ext)',
        '        else:',
        '            d = os.path.dirname(out)',
        '            if d: os.makedirs(d, exist_ok=True)',
        '        if fmt == "step":',
        '            import Part',
        '            Part.export(objs, out)',
        '        elif fmt == "stl":',
        '            import Mesh, MeshPart',
        '            m = Mesh.Mesh()',
        '            for o in objs:',
        '                m.addMesh(MeshPart.meshFromShape(Shape=o.Shape, LinearDeflection=0.1, AngularDeflection=0.5, Relative=False))',
        '            m.write(out)',
        '        else:',
        '            import ImportGui',
        '            ImportGui.export(objs, out)',
        '        with open(out, "rb") as f:',
        '            data = f.read()',
        '        print("FC_EXPORT_JSON" + json.dumps({"path": out, "format": fmt, "bytes": len(data), "md5": hashlib.md5(data).hexdigest(), "doc": doc.Name, "objects": [o.Name for o in objs]}, ensure_ascii=False))',
        '    except Exception as exc:',
        '        print("FC_EXPORT_ERR" + "导出失败: " + type(exc).__name__ + ": " + str(exc))',
    ].join(NL);
}
