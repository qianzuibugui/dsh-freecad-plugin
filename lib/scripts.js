/**
 * 随包 Python 脚本单一真源：index.js（工具面）与 tests/e2e.mjs（联调）共用同一份代码，
 * 避免"测的和跑的不是同一份"。脚本经 execute_code 在 FreeCAD GUI 线程执行，
 * 结果以 FC_AUDIT_JSON / FC_EXPORT_JSON / FC_EXPORT_ERR 标记行回传，由 Node 侧解析。
 */
const NL = String.fromCharCode(10);

// JSON.stringify(null) 得到字符串 "null"，Python 不认——null 参数要落到 Python 的 None。
const pyLit = (x) => (x === null || x === undefined ? 'None' : JSON.stringify(x));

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
    // STL 网格精度（只影响 stl；3mf 走 Mesh.export 用 FreeCAD 默认精度）。非法值落默认。
    const rawLd = Number(opts.linearDeflection);
    const rawAd = Number(opts.angularDeflection);
    const ld = Number.isFinite(rawLd) && rawLd > 0 ? rawLd : 0.1;
    const ad = Number.isFinite(rawAd) && rawAd > 0 ? rawAd : 0.5;
    return [
        'import FreeCAD, os, json, hashlib, time',
        'fmt = ' + JSON.stringify(fmt),
        'docname = ' + pyLit(docName),
        'names = ' + JSON.stringify(objNames),
        'out = ' + pyLit(outPath),
        'base_dir = ' + JSON.stringify(baseDir),
        'ld = ' + JSON.stringify(ld),
        'ad = ' + JSON.stringify(ad),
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
        '                m.addMesh(MeshPart.meshFromShape(Shape=o.Shape, LinearDeflection=ld, AngularDeflection=ad, Relative=False))',
        '            m.write(out)',
        '        elif fmt == "3mf":',
        '            import Mesh',
        '            Mesh.export(objs, out)',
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

/**
 * 快照脚本。opts：
 *   docName 文档名（null = 活动文档，再退到第一个文档）
 *   label   快照标签（null = 无；拼进文件名）
 *   baseDir 快照目录（空 = ~/Documents/freecad-snapshots）
 * 已存盘文档：saveCopy 保存当前内存状态（不改文档的文件关联）；
 * 未存盘文档：saveAs 到快照路径（回执 note 说明关联已变）。
 * 结果：成功 print FC_SNAPSHOT_JSON + JSON；失败 print FC_SNAPSHOT_ERR + 原因。
 */
export function snapshotScript(opts) {
    const docName = opts.docName ?? null;
    const label = opts.label ?? null;
    const baseDir = String(opts.baseDir ?? '');
    return [
        'import FreeCAD, os, json, hashlib, time',
        'docname = ' + pyLit(docName),
        'label = ' + pyLit(label),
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
        'if err is None and doc is None:',
        '    err = "没有打开的文档"',
        'if err:',
        '    print("FC_SNAPSHOT_ERR" + err)',
        'else:',
        '    try:',
        '        d = base_dir or os.path.join(os.path.expanduser("~"), "Documents", "freecad-snapshots")',
        '        os.makedirs(d, exist_ok=True)',
        '        stamp = time.strftime("%Y%m%d-%H%M%S")',
        '        suffix = ("_" + label) if label else ""',
        '        note = None',
        '        if doc.FileName and os.path.exists(doc.FileName):',
        '            base = os.path.splitext(os.path.basename(doc.FileName))[0]',
        '            dst = os.path.join(d, base + "_" + stamp + suffix + ".FCStd")',
        '            if hasattr(doc, "saveCopy"):',
        '                doc.saveCopy(dst)',
        '            else:',
        '                doc.save()',
        '                import shutil',
        '                shutil.copy2(doc.FileName, dst)',
        '        else:',
        '            dst = os.path.join(d, doc.Name + "_" + stamp + suffix + ".FCStd")',
        '            doc.saveAs(dst)',
        '            note = "文档原本未存盘，现已保存到快照路径（doc.FileName 指向它）"',
        '        with open(dst, "rb") as f:',
        '            data = f.read()',
        '        print("FC_SNAPSHOT_JSON" + json.dumps({"path": dst, "bytes": len(data), "md5": hashlib.md5(data).hexdigest(), "doc": doc.Name, "note": note}, ensure_ascii=False))',
        '    except Exception as exc:',
        '        print("FC_SNAPSHOT_ERR" + "快照失败: " + type(exc).__name__ + ": " + str(exc))',
    ].join(NL);
}

/**
 * 恢复脚本。opts：
 *   snapPath 快照文件路径（必填）
 *   docName  要关闭恢复的文档名（null = 活动文档；不存在则直接打开快照）
 *   baseDir  安全快照目录（空 = ~/Documents/freecad-snapshots）
 * 流程：先给当前状态做安全快照（pre_restore）→ 关当前文档 → 重开快照文件。
 * 结果：成功 print FC_RESTORE_JSON + JSON；失败 print FC_RESTORE_ERR + 原因。
 */
export function restoreScript(opts) {
    const snapPath = String(opts.snapPath ?? '');
    const docName = opts.docName ?? null;
    const baseDir = String(opts.baseDir ?? '');
    return [
        'import FreeCAD, os, json, time',
        'snap = ' + JSON.stringify(snapPath),
        'docname = ' + pyLit(docName),
        'base_dir = ' + JSON.stringify(baseDir),
        'if not snap or not os.path.exists(snap):',
        '    print("FC_RESTORE_ERR" + "快照文件不存在: " + str(snap))',
        'else:',
        '    target = None',
        '    if docname:',
        '        try:',
        '            target = FreeCAD.getDocument(docname)',
        '        except Exception:',
        '            target = None',
        '    else:',
        '        target = FreeCAD.ActiveDocument',
        '    safety = None',
        '    safety_note = None',
        '    if target is not None:',
        '        try:',
        '            d = base_dir or os.path.join(os.path.expanduser("~"), "Documents", "freecad-snapshots")',
        '            os.makedirs(d, exist_ok=True)',
        '            spath = os.path.join(d, target.Name + "_pre_restore_" + time.strftime("%Y%m%d-%H%M%S") + ".FCStd")',
        '            if hasattr(target, "saveCopy"):',
        '                target.saveCopy(spath)',
        '                safety = spath',
        '            elif target.FileName and os.path.exists(target.FileName):',
        '                target.save()',
        '                import shutil',
        '                shutil.copy2(target.FileName, spath)',
        '                safety = spath',
        '            else:',
        '                safety_note = "目标文档未存盘且无 saveCopy——无法做安全快照，当前未保存改动将随关闭丢失"',
        '        except Exception as exc:',
        '            safety_note = "安全快照失败: " + type(exc).__name__ + ": " + str(exc)',
        '    try:',
        '        if target is not None:',
        '            FreeCAD.closeDocument(target.Name)',
        '        doc2 = FreeCAD.open(snap)',
        '        print("FC_RESTORE_JSON" + json.dumps({"opened": doc2.Name, "path": snap, "safety": safety, "safety_note": safety_note}, ensure_ascii=False))',
        '    except Exception as exc:',
        '        print("FC_RESTORE_ERR" + "恢复失败: " + type(exc).__name__ + ": " + str(exc))',
    ].join(NL);
}

/**
 * FEM 工具链探测（fc_health 用，best-effort）。在 FreeCAD 里跑：
 * 从安装目录 bin 与 PATH 找 ccx / gmsh，print 一行 FC_FEM_PROBE + JSON。
 * getHomePath 不存在或异常时退化到 PATH 探测。
 */
export function femProbeScript() {
    return [
        'import FreeCAD, os, shutil, json',
        'home = ""',
        'try:',
        '    home = FreeCAD.getHomePath() or ""',
        'except Exception:',
        '    home = ""',
        'def find(stem):',
        '    if home:',
        '        bindir = os.path.join(home, "bin")',
        '        for ext in (".exe", ""):',
        '            p = os.path.join(bindir, stem + ext)',
        '            if os.path.exists(p):',
        '                return p',
        '    return shutil.which(stem)',
        'print("FC_FEM_PROBE" + json.dumps({"home": home, "ccx": find("ccx"), "gmsh": find("gmsh")}, ensure_ascii=False))',
    ].join(NL);
}

/**
 * TechDraw 工程图脚本。opts：
 *   docName      文档名（null = 活动文档，再退到第一个文档）
 *   objNames     对象名数组（空 = 全部带 Shape 的对象）
 *   views        视图方向数组（空 = ["front"]）；front/back/top/bottom/left/right/iso
 *   scale        比例（null = 自动）
 *   fmt          'pdf' | 'svg'
 *   outPath      输出绝对路径（null = baseDir 自动命名）
 *   baseDir      自动命名落盘目录（空 = ~/Documents/freecad-exports）
 *   templateName 模板名（相对 Templates 目录或绝对路径；null = ISO/A4_Landscape_TD.svg）
 *   title        标题栏图名（null = 第一个对象 Label / 文档名）
 * 关键（FreeCAD 26.3 实测）：TechDraw 导出前必须在 GUI 里打开页（ViewObject.doubleClicked）
 *   并 updateGui 刷场景——否则 PDF 报 OSError Access violation、SVG 的 DrawingContent 为空。
 *   标题栏 EditableTexts 读取报 UTF8 错，但赋值可用——直接回填 FC-Title / FC-Date / FC-SC。
 * 会在文档里新增 Page/Template/View 对象（TechDraw 图纸本就存在于文档中）。
 * 结果：成功 print FC_TECHDRAW_JSON + JSON；失败 print FC_TECHDRAW_ERR + 原因。
 */
export function techDrawScript(opts) {
    const docName = opts.docName ?? null;
    const objNames = Array.isArray(opts.objNames) ? opts.objNames : [];
    const views = Array.isArray(opts.views) ? opts.views : [];
    const scale = opts.scale ?? null;
    const fmt = String(opts.fmt ?? 'pdf');
    const outPath = opts.outPath ?? null;
    const baseDir = String(opts.baseDir ?? '');
    const templateName = opts.templateName ?? null;
    const title = opts.title ?? null;
    const pageName = opts.pageName ?? null;
    return [
        'import FreeCAD, FreeCADGui, os, json, hashlib, time',
        'docname = ' + pyLit(docName),
        'names = ' + JSON.stringify(objNames),
        'views = ' + JSON.stringify(views),
        'scale = ' + pyLit(scale),
        'fmt = ' + JSON.stringify(fmt),
        'out = ' + pyLit(outPath),
        'base_dir = ' + JSON.stringify(baseDir),
        'template_name = ' + pyLit(templateName),
        'title = ' + pyLit(title),
        'page_name = ' + pyLit(pageName),
        'DIRS = {"front": (0.0, -1.0, 0.0), "back": (0.0, 1.0, 0.0), "top": (0.0, 0.0, 1.0), "bottom": (0.0, 0.0,-1.0), "left": (-1.0, 0.0, 0.0), "right": (1.0, 0.0, 0.0), "iso": (1.0, -1.0, 1.0)}',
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
        'if err is None and doc is None:',
        '    err = "没有打开的文档"',
        'objs = []',
        'if err is None:',
        '    missing = []',
        '    for n in names:',
        '        o = doc.getObject(n)',
        '        if o is None: missing.append(n)',
        '        else: objs.append(o)',
        '    if missing:',
        '        err = "对象不存在: " + ", ".join(missing)',
        '        objs = []',
        '    if not objs and not page_name:',
        '        objs = [o for o in doc.Objects if getattr(o, "Shape", None) is not None and not o.Shape.isNull()]',
        '    if not objs and not page_name and err is None:',
        '        err = "文档 " + doc.Name + " 里没有可绘制的带 Shape 对象"',
        'if err:',
        '    print("FC_TECHDRAW_ERR" + err)',
        'else:',
        '    try:',
        '        tpl_name = template_name or "ISO/A4_Landscape_TD.svg"',
        '        tpl_path = os.path.join(FreeCAD.getResourceDir(), "Mod", "TechDraw", "Templates", tpl_name)',
        '        stamp = time.strftime("%Y%m%d-%H%M%S")',
        '        made = []',
        '        tpl = None',
        '        page = None',
        '        vlist = []',
        '        if page_name:',
        '            page = doc.getObject(page_name)',
        '            if page is None:',
        '                raise RuntimeError("页面不存在: " + page_name)',
        '            made = [o.Name for o in page.Views if o.TypeId == "TechDraw::DrawViewPart"]',
        '            seen = []',
        '            for v in page.Views:',
        '                if v.TypeId == "TechDraw::DrawViewPart":',
        '                    for o in v.Source:',
        '                        if o.Name not in seen: seen.append(o.Name)',
        '            objs = [doc.getObject(n) for n in seen if doc.getObject(n) is not None]',
        '        else:',
        '            if not os.path.exists(tpl_path):',
        '                raise RuntimeError("模板不存在: " + tpl_path)',
        '            page = doc.addObject("TechDraw::DrawPage", "Page_" + stamp)',
        '            tpl = doc.addObject("TechDraw::DrawSVGTemplate", "Template_" + stamp)',
        '            tpl.Template = tpl_path',
        '            page.Template = tpl',
        '            vlist = views if views else ["front"]',
        '        page_w, page_h = 297.0, 210.0',
        '        # 工程图标准布局：十字线分 4 象限，右下留标题栏',
        '        # 左上：前视图  右上：俯视图  左下：右视图  右下：标题栏',
        '        quad_w = page_w / 2  # 148.5mm',
        '        quad_h = page_h / 2  # 105mm',
        '        # 象限中心坐标',
        '        QUAD_CENTERS = {',
        '            "front": (quad_w / 2, quad_h * 1.5),       # 左上',
        '            "top":   (quad_w * 1.5, quad_h * 1.5),     # 右上',
        '            "right": (quad_w / 2, quad_h / 2),         # 左下',
        '            "bottom":(quad_w * 1.5, quad_h / 2),       # 右下（标题栏区，不放视图）',
        '            "left":  (quad_w / 2, quad_h * 1.5),       # 同左上',
        '            "back":  (quad_w * 1.5, quad_h * 1.5),     # 同右上',
        '            "iso":   (quad_w * 1.5, quad_h / 2),       # 同右下',
        '        }',
        '        for i, v in enumerate(vlist):',
        '            key = str(v).lower()',
        '            if key not in DIRS:',
        '                raise RuntimeError("未知视图方向: " + str(v) + "（可用: front/back/top/bottom/left/right/iso）")',
        '            view = doc.addObject("TechDraw::DrawViewPart", "View_" + key + "_" + stamp)',
        '            view.Source = objs',
        '            view.Direction = FreeCAD.Vector(*DIRS[key])',
        '            page.addView(view)',
        '            if scale is not None:',
        '                view.ScaleType = "Custom"',
        '                view.Scale = float(scale)',
        '            else:',
        '                view.ScaleType = "Automatic"',
        '            # 放入对应象限中心',
        '            cx, cy = QUAD_CENTERS.get(key, (page_w / 2, page_h / 2))',
        '            view.X = cx',
        '            view.Y = cy',
        '            made.append(view.Name)',
        '        doc.recompute()',
        '        # 回填标题栏（ISO A4_Landscape_TD：FC-Title 图名 / FC-Date 日期 / FC-SC 比例）。',
        '        # FreeCAD 26.3 读 EditableTexts 报 UTF8 错，但赋值可用——直接赋、不读。',
        '        try:',
        '            _title = title',
        '            if not _title and objs:',
        '                _title = getattr(objs[0], "Label", "") or objs[0].Name',
        '            if not _title:',
        '                _title = doc.Name',
        '            _texts = {"FC-Title": str(_title), "FC-Date": time.strftime("%Y-%m-%d")}',
        '            _sc = scale',
        '            if _sc is None and made:',
        '                try: _sc = doc.getObject(made[0]).Scale',
        '                except Exception: _sc = None',
        '            _sc_txt = ""',
        '            if _sc:',
        '                try:',
        '                    from fractions import Fraction',
        '                    fr = Fraction(float(_sc)).limit_denominator(100)',
        '                    n, d = fr.numerator, fr.denominator',
        '                    _sc_txt = ("%d:1" % n) if d == 1 else (("1:%d" % d) if n == 1 else ("%d:%d" % (n, d)))',
        '                except Exception:',
        '                    _sc_txt = "%g" % float(_sc)',
        '            if _sc_txt: _texts["FC-SC"] = _sc_txt',
        '            tpl.EditableTexts = _texts',
        '        except Exception:',
        '            pass',
        '        try:',
        '            vp = FreeCADGui.ActiveDocument.getObject(page.Name)',
        '            if vp is not None:',
        '                vp.doubleClicked()',
        '        except Exception:',
        '            pass',
        '        FreeCADGui.updateGui()',
        '        doc.recompute()',
        '        FreeCADGui.updateGui()',
        '        if out is None:',
        '            d = base_dir or os.path.join(os.path.expanduser("~"), "Documents", "freecad-exports")',
        '            os.makedirs(d, exist_ok=True)',
        '            out = os.path.join(d, doc.Name + "_" + stamp + "." + fmt)',
        '        else:',
        '            d = os.path.dirname(out)',
        '            if d: os.makedirs(d, exist_ok=True)',
        '        import TechDrawGui',
        '        if fmt == "pdf":',
        '            TechDrawGui.exportPageAsPdf(page, out)',
        '        else:',
        '            TechDrawGui.exportPageAsSvg(page, out)',
        '        with open(out, "rb") as f:',
        '            data = f.read()',
        '        try:',
        '            FreeCADGui.activateView("Gui::View3DInventor", False)',
        '            FreeCADGui.updateGui()',
        '        except Exception:',
        '            pass',
        '        print("FC_TECHDRAW_JSON" + json.dumps({"path": out, "format": fmt, "bytes": len(data), "md5": hashlib.md5(data).hexdigest(), "doc": doc.Name, "page": page.Name, "views": made, "objects": [o.Name for o in objs]}, ensure_ascii=False))',
        '    except Exception as exc:',
        '        try:',
        '            FreeCADGui.activateView("Gui::View3DInventor", False)',
        '            FreeCADGui.updateGui()',
        '        except Exception:',
        '            pass',
        '        print("FC_TECHDRAW_ERR" + "工程图导出失败: " + type(exc).__name__ + ": " + str(exc))',
    ].join(NL);
}

/**
 * v0.10.1：把活动子窗口切回 3D 视图（Gui::View3DInventor）。
 *
 * 背景（FreeCAD 26.3 实测）：fc_techdraw_export 里 vp.doubleClicked() 会把 TechDraw 图纸页
 * （TechDrawGui::MDIViewPage）切成活动子窗口；fc_reload_document 重开文档后 FreeCAD 也会恢复
 * 上次的活动页。图纸页的 activeView 没有 saveImage → addon 的 get_displayed_3d_view() 返回 None
 * → fc_rt_see 拿到空回执（误报"没有匹配的显示视图"）。
 * FreeCADGui.activateView("Gui::View3DInventor", False) 可切回 3D（实测）。
 *
 * 成功 print FC_ACTIVATE3D_JSON + {"ok": true, "activeView": "View3DInventorPy"}；
 * 失败 print FC_ACTIVATE3D_ERR + 原因。
 */
export function activate3DViewScript() {
    return [
        'import FreeCAD, FreeCADGui, json',
        'try:',
        '    FreeCADGui.activateView("Gui::View3DInventor", False)',
        '    FreeCADGui.updateGui()',
        '    av = FreeCADGui.activeView()',
        '    ok = av is not None and hasattr(av, "saveImage")',
        '    print("FC_ACTIVATE3D_JSON" + json.dumps({"ok": bool(ok), "activeView": (type(av).__name__ if av is not None else None)}))',
        'except Exception as exc:',
        '    print("FC_ACTIVATE3D_ERR" + type(exc).__name__ + ": " + str(exc))',
    ].join(NL);
}

/**
 * v0.11.0：TechDraw 尺寸标注脚本——给页面上的一个投影视图加一条 DrawViewDimension。
 *
 * opts:
 *   docName     文档名（null = 活动文档）
 *   pageName    页面对象名（null = 文档里最后一个 TechDraw::DrawPage）
 *   viewName    投影视图对象名（null = 页面上唯一的 DrawViewPart）
 *   type        Distance | DistanceX | DistanceY | Radius | Diameter | Angle | Angle3Pt
 *   refs        子元素名数组（0 基）：["Edge0"] / ["Vertex0","Vertex2"] / ["Edge0","Edge1"] / 三顶点
 *   x, y        文字位置（页面 mm；null = 自动放在尺寸几何中点旁）
 *   fmt         FormatSpec（null = 默认 %.2w）
 *   measureType Projected（默认）| True
 *   label       新对象名（null = Dim_<stamp>）
 *   offset      自动定位偏移 mm（默认 12）
 *
 * 实测（FreeCAD 26.3）：
 *   - 子元素名 0 基：Edge0 / Vertex0（box front 视图有 Edge0..3、Vertex0..3）
 *   - References2D = [(view, "Edge0")] 或 [(view, "Vertex0"), (view, "Vertex2")]
 *   - 测量值 dim.getRawValue()（mm）；格式化文字 dim.getText()
 *   - dim.X/Y 是页面坐标；getLinearPoints()/getArcPoints() 是视图局部坐标（+ view.X/Y 才是页面）
 *   - 必须先让页面在 GUI 里打开（doubleClicked + updateGui），否则 getVisibleEdges() 为空
 * 结果：成功 print FC_DIM_JSON + JSON；失败 print FC_DIM_ERR + 原因。
 */
export function techDrawDimensionScript(opts) {
    const docName = opts.docName ?? null;
    const pageName = opts.pageName ?? null;
    const viewName = opts.viewName ?? null;
    const type = String(opts.type ?? 'Distance');
    const refs = Array.isArray(opts.refs) ? opts.refs : [];
    const x = opts.x ?? null;
    const y = opts.y ?? null;
    const fmtSpec = opts.fmt ?? null;
    const measureType = opts.measureType ?? null;
    const label = opts.label ?? null;
    const offset = Number.isFinite(Number(opts.offset)) ? Number(opts.offset) : 12;
    return [
        'import FreeCAD, FreeCADGui, json, time',
        'docname = ' + pyLit(docName),
        'page_name = ' + pyLit(pageName),
        'view_name = ' + pyLit(viewName),
        'dtype = ' + JSON.stringify(type),
        'refs = ' + JSON.stringify(refs),
        'dim_x = ' + pyLit(x),
        'dim_y = ' + pyLit(y),
        'fmt_spec = ' + pyLit(fmtSpec),
        'measure_type = ' + pyLit(measureType),
        'label = ' + pyLit(label),
        'offset = ' + JSON.stringify(offset),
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
        'if err is None and doc is None:',
        '    err = "没有打开的文档"',
        'page = None',
        'view = None',
        'if err is None:',
        '    if page_name:',
        '        page = doc.getObject(page_name)',
        '        if page is None or page.TypeId != "TechDraw::DrawPage":',
        '            err = "页面不存在或不是 TechDraw::DrawPage: " + page_name',
        '    else:',
        '        pages = [o for o in doc.Objects if o.TypeId == "TechDraw::DrawPage"]',
        '        if not pages:',
        '            err = "文档里没有 TechDraw 页面（先 fc_techdraw_export 建页）"',
        '        else:',
        '            page = pages[-1]',
        'if err is None:',
        '    if view_name:',
        '        view = doc.getObject(view_name)',
        '        if view is None or view.TypeId != "TechDraw::DrawViewPart":',
        '            err = "投影视图不存在或不是 TechDraw::DrawViewPart: " + view_name',
        '    else:',
        '        vs = [o for o in page.Views if o.TypeId == "TechDraw::DrawViewPart"]',
        '        if not vs:',
        '            err = "页面上没有 DrawViewPart 投影视图"',
        '        elif len(vs) > 1:',
        '            err = "页面上有多个投影视图，请用 view 指定: " + ", ".join(o.Name for o in vs)',
        '        else:',
        '            view = vs[0]',
        'if err:',
        '    print("FC_DIM_ERR" + err)',
        'else:',
        '    try:',
        '        stamp = time.strftime("%Y%m%d-%H%M%S")',
        '        dim = doc.addObject("TechDraw::DrawViewDimension", label or ("Dim_" + stamp))',
        '        page.addView(dim)',
        '        dim.Type = dtype',
        '        if measure_type:',
        '            dim.MeasureType = measure_type',
        '        if fmt_spec:',
        '            dim.FormatSpec = fmt_spec',
        '        dim.References2D = [(view, r) for r in refs]',
        '        doc.recompute()',
        '        FreeCADGui.updateGui()',
        '        if dim_x is None or dim_y is None:',
        '            anchor = None',
        '            try:',
        '                if dtype in ("Distance", "DistanceX", "DistanceY"):',
        '                    lp = dim.getLinearPoints()',
        '                    if len(lp) >= 2:',
        '                        anchor = ((lp[0].x + lp[1].x) / 2.0, (lp[0].y + lp[1].y) / 2.0)',
        '                elif dtype in ("Radius", "Diameter"):',
        '                    ap = dim.getArcPoints()',
        '                    if len(ap) >= 1:',
        '                        anchor = (ap[0].x, ap[0].y)',
        '                elif dtype in ("Angle", "Angle3Pt"):',
        '                    ap = dim.getAnglePoints()',
        '                    if len(ap) >= 1:',
        '                        anchor = (sum(p.x for p in ap) / len(ap), sum(p.y for p in ap) / len(ap))',
        '            except Exception:',
        '                anchor = None',
        '            if anchor is not None:',
        '                px = float(getattr(view.X, "Value", view.X)) + anchor[0]',
        '                py = float(getattr(view.Y, "Value", view.Y)) + anchor[1]',
        '                if dtype == "DistanceX":',
        '                    py += offset',
        '                elif dtype == "DistanceY":',
        '                    px += offset',
        '                elif dtype in ("Radius", "Diameter"):',
        '                    px += offset * 0.5',
        '                    py += offset * 0.5',
        '                if dim_x is None: dim_x = px',
        '                if dim_y is None: dim_y = py',
        '        if dim_x is not None: dim.X = dim_x',
        '        if dim_y is not None: dim.Y = dim_y',
        '        doc.recompute()',
        '        FreeCADGui.updateGui()',
        '        val = dim.getRawValue()',
        '        try:',
        '            txt = dim.getText()',
        '        except Exception:',
        '            txt = ""',
        '        print("FC_DIM_JSON" + json.dumps({"name": dim.Name, "type": dtype, "value": val, "text": txt, "page": page.Name, "view": view.Name, "x": float(getattr(dim.X, "Value", dim.X)), "y": float(getattr(dim.Y, "Value", dim.Y))}, ensure_ascii=False))',
        '    except Exception as exc:',
        '        print("FC_DIM_ERR" + type(exc).__name__ + ": " + str(exc))',
    ].join(NL);
}

/**
 * v0.12.0：DXF 导出脚本（spike 结论，FreeCAD 26.3 实测）。
 *
 * 背景：TechDrawGui 没有 DXF 导出（只有 exportPageAsPdf / exportPageAsSvg）；
 *   Import.export(objs, "x.dxf") 会 FileNotFoundError（走外部转换器，不可用）；
 *   可用路径是 Import.writeDXFShape(shapes, path[, version, usePolyline])（AC1014）。
 *   —— 3D：把对象的 Shape 边导出；2D：把 TechDraw 投影视图的 getVisibleEdges() 导出。
 *
 * opts:
 *   docName    文档名（null = 活动文档）
 *   objNames   对象名数组（空 = 全部带 Shape 的对象）
 *   viewName   TechDraw DrawViewPart 名（给了 → 导出该视图的 2D 可见边，忽略 objNames）
 *   outPath    输出 .dxf（null = baseDir 自动命名）
 *   baseDir    自动命名目录（空 = ~/Documents/freecad-exports）
 *   usePolyline true = 连续边写 LWPOLYLINE（默认 false = LINE）
 *
 * 结果：成功 print FC_DXF_JSON + {path, bytes, md5, doc, objects, view, lines, has_entities}；
 *       失败 print FC_DXF_ERR + 原因。
 */
export function dxfExportScript(opts) {
    const docName = opts.docName ?? null;
    const objNames = Array.isArray(opts.objNames) ? opts.objNames : [];
    const viewName = opts.viewName ?? null;
    const outPath = opts.outPath ?? null;
    const baseDir = String(opts.baseDir ?? '');
    const usePoly = opts.usePolyline === true;
    return [
        'import FreeCAD, FreeCADGui, os, json, hashlib, time',
        'docname = ' + pyLit(docName),
        'names = ' + JSON.stringify(objNames),
        'view_name = ' + pyLit(viewName),
        'out = ' + pyLit(outPath),
        'base_dir = ' + JSON.stringify(baseDir),
        'use_poly = ' + (usePoly ? 'True' : 'False'),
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
        'if err is None and doc is None:',
        '    err = "没有打开的文档"',
        'shapes = []',
        'obj_names = []',
        'if err is None:',
        '    if view_name:',
        '        v = doc.getObject(view_name)',
        '        if v is None or v.TypeId != "TechDraw::DrawViewPart":',
        '            err = "投影视图不存在或不是 TechDraw::DrawViewPart: " + view_name',
        '        else:',
        '            try:',
        '                edges = v.getVisibleEdges()',
        '                if not edges:',
        '                    # 页面还没在 GUI 打开时 getVisibleEdges() 为空 → 打开页再试',
        '                    for p in doc.Objects:',
        '                        if p.TypeId == "TechDraw::DrawPage" and v in p.Views:',
        '                            vp = FreeCADGui.ActiveDocument.getObject(p.Name)',
        '                            if vp is not None:',
        '                                vp.doubleClicked()',
        '                            FreeCADGui.updateGui()',
        '                            doc.recompute()',
        '                            break',
        '                    edges = v.getVisibleEdges()',
        '            except Exception:',
        '                edges = []',
        '            if not edges:',
        '                err = "视图 " + view_name + " 没有可见边（先 fc_techdraw_export 打开页面）"',
        '            else:',
        '                shapes = list(edges)',
        '                obj_names = [view_name]',
        '    else:',
        '        missing = []',
        '        for n in names:',
        '            o = doc.getObject(n)',
        '            if o is None: missing.append(n)',
        '            else: obj_names.append(o.Name)',
        '        if missing:',
        '            err = "对象不存在: " + ", ".join(missing)',
        '        if err is None and not obj_names:',
        '            obj_names = [o.Name for o in doc.Objects if getattr(o, "Shape", None) is not None and not o.Shape.isNull()]',
        '        if err is None:',
        '            for n in obj_names:',
        '                sh = getattr(doc.getObject(n), "Shape", None)',
        '                if sh is not None and not sh.isNull():',
        '                    shapes.append(sh)',
        '            if not shapes:',
        '                err = "文档 " + doc.Name + " 里没有可导出的带 Shape 对象"',
        'if err:',
        '    print("FC_DXF_ERR" + err)',
        'else:',
        '    try:',
        '        import Import',
        '        if out is None:',
        '            d = base_dir or os.path.join(os.path.expanduser("~"), "Documents", "freecad-exports")',
        '            os.makedirs(d, exist_ok=True)',
        '            stem = view_name or doc.Name',
        '            out = os.path.join(d, stem + "_" + time.strftime("%Y%m%d-%H%M%S") + ".dxf")',
        '        else:',
        '            d = os.path.dirname(out)',
        '            if d: os.makedirs(d, exist_ok=True)',
        '        Import.writeDXFShape(shapes, out, 14, use_poly)',
        '        with open(out, "rb") as f:',
        '            data = f.read()',
        '        text = data.decode("utf-8", "replace")',
        '        lines = sum(1 for ln in text.splitlines() if ln.strip() == "LINE")',
        '        print("FC_DXF_JSON" + json.dumps({"path": out, "bytes": len(data), "md5": hashlib.md5(data).hexdigest(), "doc": doc.Name, "objects": obj_names, "view": view_name, "lines": lines, "has_entities": "ENTITIES" in text}, ensure_ascii=False))',
        '    except Exception as exc:',
        '        print("FC_DXF_ERR" + type(exc).__name__ + ": " + str(exc))',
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
        'import FreeCAD, json',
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
    return [
        'import FreeCAD, Part, Sketcher, json, math',
        'action = ' + JSON.stringify(action),
        'docname = ' + pyLit(docName),
        'sk_name = ' + pyLit(sketchName),
        'geom_spec = json.loads(' + pyLit(JSON.stringify(geometry)) + ')',
        'cons_spec = json.loads(' + pyLit(JSON.stringify(constraints)) + ')',
        'cindex = ' + pyLit(index),
        'cvalue = ' + pyLit(value),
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
        '            v = App.Units.Quantity(cvalue) if isinstance(cvalue, str) else float(cvalue)',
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
        '    try:',
        '        _sk_result = _sk_main(doc)',
        '        print("FC_SKETCH_JSON" + json.dumps(_sk_result, ensure_ascii=False))',
        '    except Exception as exc:',
        '        print("FC_SKETCH_ERR" + (str(exc) if isinstance(exc, _SkFail) else type(exc).__name__ + ": " + str(exc)))',
    ].join(NL);
}

/**
 * v0.15.0：Spreadsheet 参数表脚本（写）—— 建表 / 写单元格+alias+公式 / 读回 / 绑定表达式 / 解绑。
 *
 * opts:
 *   action      'create' | 'set' | 'status' | 'bind' | 'unbind'（默认 status）
 *   docName     文档名（null = 活动文档）
 *   sheetName   表名（create 默认 'Spreadsheet'；其余 null = 文档里唯一的 Spreadsheet::Sheet）
 *   cells       set：数组 [{cell:'A1', value:'20', alias:'width'}]；value 以 '=' 开头 = 公式；alias 可选
 *   object      绑定的对象名
 *   property    绑定的属性名（如 Length）
 *   expression  FreeCAD 表达式（如 'Params.width' / 'Params.width * 2'）
 *   alias       bind 时若不给 expression：自动 '<sheet>.<alias>'
 *
 * 回执：成功 print FC_SPREADSHEET_JSON + 表状态（cells: contents/value/alias · used_range · state ·
 *   errors（ERR: 单元格）· expressions 引用清单）；失败 print FC_SPREADSHEET_ERR + 原因。
 *   值：sheet.get(cell) 是求值结果；sheet.getContents(cell) 是公式原文；getAlias(cell) → alias。
 */
export function spreadsheetScript(opts) {
    const action = String(opts.action ?? 'status');
    const docName = opts.docName ?? null;
    const sheetName = opts.sheetName ? String(opts.sheetName) : null;
    const cells = Array.isArray(opts.cells) ? opts.cells : [];
    const object = opts.object ? String(opts.object) : null;
    const property = opts.property ? String(opts.property) : null;
    const expression = opts.expression ?? null;
    const alias = opts.alias ? String(opts.alias) : null;
    return [
        'import FreeCAD, json',
        'action = ' + JSON.stringify(action),
        'docname = ' + pyLit(docName),
        'sheet_name = ' + pyLit(sheetName),
        'cells_spec = json.loads(' + pyLit(JSON.stringify(cells)) + ')',
        'obj_name = ' + pyLit(object),
        'prop_name = ' + pyLit(property),
        'expression = ' + pyLit(expression),
        'alias_name = ' + pyLit(alias),
        '',
        'class _SsFail(Exception):',
        '    pass',
        '',
        'def _ss_doc():',
        '    if docname:',
        '        try:',
        '            return FreeCAD.getDocument(docname)',
        '        except Exception:',
        '            raise _SsFail("文档不存在: " + docname + "（当前打开: " + (", ".join(FreeCAD.listDocuments().keys()) or "无") + "）")',
        '    docs = list(FreeCAD.listDocuments().values())',
        '    d = FreeCAD.ActiveDocument or (docs[0] if docs else None)',
        '    if d is None:',
        '        raise _SsFail("没有打开的文档")',
        '    return d',
        '',
        'def _ss_sheet(doc):',
        '    if sheet_name:',
        '        sh = doc.getObject(sheet_name)',
        '        if sh is None:',
        '            names = [o.Name for o in doc.Objects if o.TypeId == "Spreadsheet::Sheet"]',
        '            raise _SsFail("参数表不存在: " + sheet_name + "（文档 " + doc.Name + " 的 Spreadsheet::Sheet: " + (", ".join(names) or "无") + "）")',
        '        if sh.TypeId != "Spreadsheet::Sheet":',
        '            raise _SsFail("对象 " + sheet_name + " 不是 Spreadsheet::Sheet（TypeId=" + sh.TypeId + "）")',
        '        return sh',
        '    sheets = [o for o in doc.Objects if o.TypeId == "Spreadsheet::Sheet"]',
        '    if not sheets:',
        '        raise _SsFail("文档 " + doc.Name + " 里没有 Spreadsheet::Sheet（先 action=create）")',
        '    if len(sheets) > 1:',
        '        raise _SsFail("文档里有多个 Spreadsheet::Sheet: " + ", ".join(o.Name for o in sheets) + " → 给 sheet 名")',
        '    return sheets[0]',
        '',
        'def _ss_plain(v):',
        '    if v is None or isinstance(v, (bool, int, float, str)):',
        '        return v',
        '    try:',
        '        return float(v)',
        '    except Exception:',
        '        return str(v)',
        '',
        'def _ss_info(doc, sh):',
        '    out = {"doc": doc.Name, "sheet": sh.Name, "label": sh.Label, "type": sh.TypeId}',
        '    cells = []',
        '    try:',
        '        used = list(sh.getUsedCells())',
        '    except Exception:',
        '        used = []',
        '    for cell in used:',
        '        d = {"cell": cell}',
        '        try:',
        '            d["contents"] = sh.getContents(cell)',
        '        except Exception as exc:',
        '            d["contents_error"] = str(exc)',
        '        try:',
        '            d["value"] = _ss_plain(sh.get(cell))',
        '        except Exception as exc:',
        '            d["value_error"] = type(exc).__name__ + ": " + str(exc)',
        '        try:',
        '            a = sh.getAlias(cell)',
        '            if a:',
        '                d["alias"] = a',
        '        except Exception:',
        '            pass',
        '        cells.append(d)',
        '    out["cells"] = cells',
        '    out["cell_count"] = len(cells)',
        '    try:',
        '        ur = sh.getUsedRange()',
        '        out["used_range"] = [ur[0], ur[1]]',
        '    except Exception:',
        '        pass',
        '    try:',
        '        out["state"] = [str(s) for s in sh.State]',
        '    except Exception:',
        '        out["state"] = []',
        '    out["errors"] = [c["cell"] for c in cells if isinstance(c.get("value"), str) and c["value"].startswith("ERR:")]',
        '    expr = []',
        '    for o in doc.Objects:',
        '        try:',
        '            for pair in o.ExpressionEngine:',
        '                if sh.Name in str(pair[1]):',
        '                    expr.append({"object": o.Name, "property": str(pair[0]), "expression": str(pair[1])})',
        '        except Exception:',
        '            pass',
        '    out["expressions"] = expr',
        '    return out',
        '',
        'def _ss_obj(doc):',
        '    if not obj_name:',
        '        raise _SsFail("需要 object（要绑定的对象名）")',
        '    o = doc.getObject(obj_name)',
        '    if o is None:',
        '        raise _SsFail("对象不存在: " + obj_name)',
        '    return o',
        '',
        'def _ss_main(doc):',
        '    if action == "create":',
        '        nm = sheet_name or "Spreadsheet"',
        '        if doc.getObject(nm) is not None:',
        '            raise _SsFail("文档里已有同名对象: " + nm + "（换个 sheet 名）")',
        '        sh = doc.addObject("Spreadsheet::Sheet", nm)',
        '        doc.recompute()',
        '        out = _ss_info(doc, sh)',
        '        out["created"] = True',
        '        return out',
        '    sh = _ss_sheet(doc)',
        '    if action == "set":',
        '        if not cells_spec:',
        '            raise _SsFail("set 需要 cells: [{\\"cell\\":\\"A1\\",\\"value\\":\\"20\\",\\"alias\\":\\"width\\"}]")',
        '        done = []',
        '        for i, c in enumerate(cells_spec):',
        '            cell = str(c.get("cell") or "").upper()',
        '            if not cell:',
        '                raise _SsFail("cells[" + str(i) + "] 缺 cell（如 A1）")',
        '            if "value" not in c:',
        '                raise _SsFail("cells[" + str(i) + "] " + cell + " 缺 value")',
        '            v = c.get("value")',
        '            if isinstance(v, bool):',
        '                s = "1" if v else "0"',
        '            elif v is None:',
        '                s = ""',
        '            else:',
        '                s = str(v)',
        '            try:',
        '                sh.set(cell, s)',
        '                al = c.get("alias")',
        '                if al:',
        '                    sh.setAlias(cell, str(al))',
        '                    got = sh.getAlias(cell)',
        '                    if got != str(al):',
        '                        raise _SsFail("setAlias(" + cell + ", " + str(al) + ") 没生效（读到 " + str(got) + "）")',
        '                done.append(cell)',
        '            except _SsFail:',
        '                raise',
        '            except Exception as exc:',
        '                raise _SsFail("cells[" + str(i) + "] " + cell + ": " + type(exc).__name__ + ": " + str(exc))',
        '        doc.recompute()',
        '        out = _ss_info(doc, sh)',
        '        out["set_cells"] = done',
        '        return out',
        '    if action == "bind":',
        '        if not prop_name:',
        '            raise _SsFail("bind 需要 property（如 Length）")',
        '        o = _ss_obj(doc)',
        '        ex = expression',
        '        if ex is None:',
        '            if alias_name:',
        '                ex = sh.Name + "." + alias_name',
        '            else:',
        '                raise _SsFail("bind 需要 expression（如 Params.width）或 alias")',
        '        try:',
        '            o.setExpression(prop_name, str(ex))',
        '        except Exception as exc:',
        '            raise _SsFail("setExpression(" + o.Name + "." + prop_name + ", " + str(ex) + ") 失败: " + type(exc).__name__ + ": " + str(exc))',
        '        doc.recompute()',
        '        out = {"doc": doc.Name, "sheet": sh.Name, "object": o.Name, "property": prop_name, "expression": str(ex)}',
        '        try:',
        '            out["value"] = _ss_plain(getattr(o, prop_name))',
        '        except Exception:',
        '            pass',
        '        out["state"] = [str(s) for s in o.State]',
        '        out["expressions"] = [{"object": o.Name, "property": str(p[0]), "expression": str(p[1])} for p in o.ExpressionEngine]',
        '        if "Invalid" in out["state"]:',
        '            raise _SsFail("表达式无效: " + str(ex) + " → " + o.Name + "." + prop_name + " 状态 " + str(out["state"]) + "（alias 是否存在？）")',
        '        return out',
        '    if action == "unbind":',
        '        if not prop_name:',
        '            raise _SsFail("unbind 需要 property")',
        '        o = _ss_obj(doc)',
        '        try:',
        '            o.clearExpression(prop_name)',
        '        except Exception as exc:',
        '            raise _SsFail("clearExpression(" + o.Name + "." + prop_name + ") 失败: " + type(exc).__name__ + ": " + str(exc))',
        '        doc.recompute()',
        '        out = {"doc": doc.Name, "sheet": sh.Name, "object": o.Name, "property": prop_name, "unbound": True}',
        '        try:',
        '            out["value"] = _ss_plain(getattr(o, prop_name))',
        '        except Exception:',
        '            pass',
        '        out["expressions"] = [{"object": o.Name, "property": str(p[0]), "expression": str(p[1])} for p in o.ExpressionEngine]',
        '        return out',
        '    if action == "status":',
        '        doc.recompute()',
        '        return _ss_info(doc, sh)',
        '    raise _SsFail("不认识的 action: " + str(action) + "（create | set | status | bind | unbind）")',
        '',
        'try:',
        '    _ss_result = _ss_main(_ss_doc())',
        '    print("FC_SPREADSHEET_JSON" + json.dumps(_ss_result, ensure_ascii=False))',
        'except Exception as exc:',
        '    print("FC_SPREADSHEET_ERR" + (str(exc) if isinstance(exc, _SsFail) else type(exc).__name__ + ": " + str(exc)))',
    ].join(NL);
}

/**
 * v0.16.0：PartDesign 特征树脚本（写）—— 建 Body / 加特征（Pad / Pocket / Fillet / Chamfer / Pattern）/ 状态。
 * 失败走事务回滚（openTransaction → 失败 abortTransaction → 对象不留残留）。
 *
 * opts:
 *   action      'create_body' | 'add_feature' | 'status'（默认 status）
 *   docName     文档名（null = 活动文档）
 *   bodyName    Body 名（create_body 默认 'Body'；其余 null = 文档里唯一的 PartDesign::Body）
 *   feature     add_feature：'pad' | 'pocket' | 'fillet' | 'chamfer' | 'pattern'
 *   featureName 特征对象名（默认按 feature 自动：Pad / Pocket / Fillet001 …）
 *   profile     pad / pocket：草图对象名（必填）
 *   length      pad / pocket：拉伸 / 切除深度（mm；pocket 且 type=ThroughAll 时可省）
 *   type        pocket：'Length'（默认）| 'ThroughAll' | 'UpToFace' | 'UpToFirst'
 *   reversed    pad / pocket：方向反转（bool）
 *   midplane    pad / pocket：中面（bool）
 *   base        fillet / chamfer：[特征名, [边名…]]（如 ["Pocket", ["Edge1","Edge3"]]）；或 UseAllEdges=true 时省
 *   radius      fillet：半径（mm）
 *   size        chamfer：倒角尺寸（mm）
 *   angle       chamfer：角度（度，可选）
 *   originals   pattern：要阵列的特征名数组（如 ["Pocket"]）
 *   direction   pattern：方向轴对象名（如 'X_Axis'；默认 Body 的 X 轴）
 *   spacing     pattern：间距（mm；= Length）
 *   occurrences pattern：个数（默认 2）
 *
 * 回执：成功 print FC_PARTDESIGN_JSON + 状态（body / feature / valid / solids / volume / area / bbox / tip / group）；
 *   失败 print FC_PARTDESIGN_ERR + 原因（已回滚，无残留）。
 */
export function partDesignScript(opts) {
    const action = String(opts.action ?? 'status');
    const docName = opts.docName ?? null;
    const bodyName = opts.bodyName ? String(opts.bodyName) : null;
    const feature = opts.feature ? String(opts.feature).toLowerCase() : null;
    const featureName = opts.featureName ? String(opts.featureName) : null;
    const profile = opts.profile ? String(opts.profile) : null;
    const length = opts.length ?? null;
    const type = opts.type ? String(opts.type) : null;
    const reversed = opts.reversed === true;
    const midplane = opts.midplane === true;
    const base = Array.isArray(opts.base) ? opts.base : null;
    const radius = opts.radius ?? null;
    const size = opts.size ?? null;
    const angle = opts.angle ?? null;
    const originals = Array.isArray(opts.originals) ? opts.originals : null;
    const direction = opts.direction ? String(opts.direction) : null;
    const spacing = opts.spacing ?? null;
    const occurrences = opts.occurrences ?? null;
    return [
        'import FreeCAD, json',
        'action = ' + JSON.stringify(action),
        'docname = ' + pyLit(docName),
        'body_name = ' + pyLit(bodyName),
        'feature = ' + pyLit(feature),
        'feature_name = ' + pyLit(featureName),
        'profile_name = ' + pyLit(profile),
        'length = ' + pyLit(length),
        'feat_type = ' + pyLit(type),
        'reversed = ' + (reversed ? 'True' : 'False'),
        'midplane = ' + (midplane ? 'True' : 'False'),
        'base_spec = json.loads(' + pyLit(JSON.stringify(base)) + ')',
        'radius = ' + pyLit(radius),
        'size = ' + pyLit(size),
        'angle = ' + pyLit(angle),
        'originals_spec = json.loads(' + pyLit(JSON.stringify(originals)) + ')',
        'direction_name = ' + pyLit(direction),
        'spacing = ' + pyLit(spacing),
        'occurrences = ' + pyLit(occurrences),
        '',
        'class _PdFail(Exception):',
        '    pass',
        '',
        'def _pd_doc():',
        '    if docname:',
        '        try:',
        '            return FreeCAD.getDocument(docname)',
        '        except Exception:',
        '            raise _PdFail("文档不存在: " + docname + "（当前打开: " + (", ".join(FreeCAD.listDocuments().keys()) or "无") + "）")',
        '    docs = list(FreeCAD.listDocuments().values())',
        '    d = FreeCAD.ActiveDocument or (docs[0] if docs else None)',
        '    if d is None:',
        '        raise _PdFail("没有打开的文档")',
        '    return d',
        '',
        'def _pd_body(doc):',
        '    if body_name:',
        '        b = doc.getObject(body_name)',
        '        if b is None:',
        '            names = [o.Name for o in doc.Objects if o.TypeId == "PartDesign::Body"]',
        '            raise _PdFail("Body 不存在: " + body_name + "（文档 " + doc.Name + " 的 PartDesign::Body: " + (", ".join(names) or "无") + "）")',
        '        if b.TypeId != "PartDesign::Body":',
        '            raise _PdFail("对象 " + body_name + " 不是 PartDesign::Body（TypeId=" + b.TypeId + "）")',
        '        return b',
        '    bodies = [o for o in doc.Objects if o.TypeId == "PartDesign::Body"]',
        '    if not bodies:',
        '        raise _PdFail("文档 " + doc.Name + " 里没有 PartDesign::Body（先 action=create_body）")',
        '    if len(bodies) > 1:',
        '        raise _PdFail("文档里有多个 PartDesign::Body: " + ", ".join(o.Name for o in bodies) + " → 给 body 名")',
        '    return bodies[0]',
        '',
        'def _pd_obj(doc, name, what):',
        '    if not name:',
        '        raise _PdFail("需要 " + what)',
        '    o = doc.getObject(name)',
        '    if o is None:',
        '        raise _PdFail(what + " 不存在: " + name)',
        '    return o',
        '',
        'def _pd_shape_info(body):',
        '    out = {"body": body.Name, "label": body.Label}',
        '    sh = body.Shape',
        '    if sh is None or sh.isNull():',
        '        out["valid"] = False',
        '        out["empty"] = True',
        '        out["error"] = "Shape 为空（新建的空 Body 还没有特征——加 pad / pocket 后才有实体）"',
        '        return out',
        '    out["valid"] = bool(sh.isValid())',
        '    out["solids"] = len(sh.Solids)',
        '    out["faces"] = len(sh.Faces)',
        '    out["volume"] = round(sh.Volume, 4) if sh.Solids else None',
        '    out["area"] = round(sh.Area, 4)',
        '    bb = sh.BoundBox',
        '    # 空 Shape 的 BoundBox 是 ±Infinity——JSON 不接受，折成 None。',
        '    import math as _math',
        '    out["bbox"] = [round(bb.XLength, 4), round(bb.YLength, 4), round(bb.ZLength, 4)]',
        '    if any(not _math.isfinite(v) for v in out["bbox"]):',
        '        out["bbox"] = None',
        '    out["tip"] = body.Tip.Name if body.Tip else None',
        '    out["group"] = [o.Name for o in body.Group]',
        '    return out',
        '',
        'def _pd_unique_name(doc, stem):',
        '    n = stem',
        '    i = 1',
        '    while doc.getObject(n) is not None:',
        '        i += 1',
        '        n = stem + str(i).zfill(3)',
        '    return n',
        '',
        'def _pd_add_feature(doc, body):',
        '    if not feature:',
        '        raise _PdFail("add_feature 需要 feature（pad | pocket | fillet | chamfer | pattern）")',
        '    stem = feature.capitalize() if feature != "pattern" else "LinearPattern"',
        '    nm = feature_name or _pd_unique_name(doc, stem)',
        '    if doc.getObject(nm) is not None:',
        '        raise _PdFail("文档里已有同名对象: " + nm + "（换个 feature_name）")',
        '    doc.openTransaction("fc_partdesign:" + feature)',
        '    try:',
        '        if feature == "pad":',
        '            sk = _pd_obj(doc, profile_name, "profile（草图）")',
        '            if sk.TypeId != "Sketcher::SketchObject":',
        '                raise _PdFail("profile 不是 Sketcher::SketchObject（TypeId=" + sk.TypeId + "）")',
        '            if length is None:',
        '                raise _PdFail("pad 需要 length（拉伸深度 mm）")',
        '            f = doc.addObject("PartDesign::Pad", nm)',
        '            f.Profile = sk',
        '            f.Length = float(length)',
        '            f.Reversed = reversed',
        '            f.Midplane = midplane',
        '        elif feature == "pocket":',
        '            sk = _pd_obj(doc, profile_name, "profile（草图）")',
        '            if sk.TypeId != "Sketcher::SketchObject":',
        '                raise _PdFail("profile 不是 Sketcher::SketchObject（TypeId=" + sk.TypeId + "）")',
        '            ft = feat_type or "Length"',
        '            if ft not in ("Length", "ThroughAll", "UpToFace", "UpToFirst", "TwoLengths"):',
        '                raise _PdFail("pocket type 不认识: " + ft + "（Length | ThroughAll | UpToFace | UpToFirst | TwoLengths）")',
        '            if ft == "Length" and length is None:',
        '                raise _PdFail("pocket type=Length 需要 length（切除深度 mm）")',
        '            f = doc.addObject("PartDesign::Pocket", nm)',
        '            f.Profile = sk',
        '            f.Type = ft',
        '            if ft == "Length":',
        '                f.Length = float(length)',
        '            f.Reversed = reversed',
        '            f.Midplane = midplane',
        '        elif feature == "fillet":',
        '            if radius is None:',
        '                raise _PdFail("fillet 需要 radius（mm）")',
        '            f = doc.addObject("PartDesign::Fillet", nm)',
        '            f.Radius = float(radius)',
        '            if base_spec:',
        '                f.Base = (_pd_obj(doc, str(base_spec[0]), "base（特征）"), [str(e) for e in (base_spec[1] or [])])',
        '            else:',
        '                f.UseAllEdges = True',
        '        elif feature == "chamfer":',
        '            if size is None:',
        '                raise _PdFail("chamfer 需要 size（mm）")',
        '            f = doc.addObject("PartDesign::Chamfer", nm)',
        '            f.Size = float(size)',
        '            if angle is not None:',
        '                f.Angle = float(angle)',
        '            if base_spec:',
        '                f.Base = (_pd_obj(doc, str(base_spec[0]), "base（特征）"), [str(e) for e in (base_spec[1] or [])])',
        '            else:',
        '                f.UseAllEdges = True',
        '        elif feature == "pattern":',
        '            if not originals_spec:',
        '                raise _PdFail("pattern 需要 originals（要阵列的特征名数组）")',
        '            if spacing is None:',
        '                raise _PdFail("pattern 需要 spacing（间距 mm）")',
        '            occ = int(occurrences) if occurrences is not None else 2',
        '            if occ < 2:',
        '                raise _PdFail("pattern occurrences 至少 2")',
        '            f = doc.addObject("PartDesign::LinearPattern", nm)',
        '            f.Originals = [_pd_obj(doc, str(n), "originals 特征") for n in originals_spec]',
        '            dir_obj = _pd_obj(doc, direction_name, "direction（方向轴）") if direction_name else None',
        '            if dir_obj is None:',
        '                origins = [o for o in body.Origin.OriginFeatures if o.Role == "X_Axis"] if body.Origin else []',
        '                dir_obj = origins[0] if origins else None',
        '            if dir_obj is None:',
        '                raise _PdFail("pattern 需要 direction（方向轴对象名，如 X_Axis）")',
        '            f.Direction = (dir_obj, [""])',
        '            f.Length = float(spacing)',
        '            f.Occurrences = occ',
        '            f.Reversed = reversed',
        '        else:',
        '            raise _PdFail("不认识的 feature: " + feature + "（pad | pocket | fillet | chamfer | pattern）")',
        '        body.addObject(f)',
        '        doc.recompute()',
        '        if f.State and "Invalid" in [str(s) for s in f.State]:',
        '            raise _PdFail("特征 " + nm + " 计算失败（State=" + str([str(s) for s in f.State]) + "）")',
        '        out = _pd_shape_info(body)',
        '        out["feature"] = nm',
        '        out["feature_type"] = f.TypeId',
        '        return out',
        '    except Exception:',
        '        doc.abortTransaction()',
        '        doc.recompute()',
        '        raise',
        '',
        'def _pd_main(doc):',
        '    if action == "create_body":',
        '        nm = body_name or "Body"',
        '        if doc.getObject(nm) is not None:',
        '            raise _PdFail("文档里已有同名对象: " + nm + "（换个 body 名）")',
        '        b = doc.addObject("PartDesign::Body", nm)',
        '        doc.recompute()',
        '        out = _pd_shape_info(b)',
        '        out["created"] = True',
        '        return out',
        '    body = _pd_body(doc)',
        '    if action == "add_feature":',
        '        return _pd_add_feature(doc, body)',
        '    if action == "status":',
        '        doc.recompute()',
        '        return _pd_shape_info(body)',
        '    raise _PdFail("不认识的 action: " + str(action) + "（create_body | add_feature | status）")',
        '',
        'try:',
        '    _pd_result = _pd_main(_pd_doc())',
        '    print("FC_PARTDESIGN_JSON" + json.dumps(_pd_result, ensure_ascii=False))',
        'except Exception as exc:',
        '    print("FC_PARTDESIGN_ERR" + (str(exc) if isinstance(exc, _PdFail) else type(exc).__name__ + ": " + str(exc)))',
    ].join(NL);
}
