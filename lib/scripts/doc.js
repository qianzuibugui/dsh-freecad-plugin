/**
 * dsh-freecad-plugin —— 文档快照 / 回滚 / 重载 / FEM 探测 / 3D 视图脚本生成器
 *
 * v2.11.0 拆单体：从 lib/scripts.js 按 family 拆出；lib/scripts.js 仍 re-export 全部生成器（向后兼容）。
 * 这里只拼 Python 源码字符串，不执行、不做 IO。
 */
import { NL, pyLit } from './_shared.js';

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
 *   force    true = 即使安全快照失败也继续（默认 false：安全快照失败则中止，不关闭当前文档）
 * 流程：先给当前状态做安全快照（pre_restore）→ 关当前文档 → 重开快照文件。
 * 结果：成功 print FC_RESTORE_JSON + JSON；失败 print FC_RESTORE_ERR + 原因。
 */
export function restoreScript(opts) {
    const snapPath = String(opts.snapPath ?? '');
    const docName = opts.docName ?? null;
    const baseDir = String(opts.baseDir ?? '');
    const force = opts.force === true;
    return [
        'import FreeCAD, os, json, time',
        'snap = ' + JSON.stringify(snapPath),
        'docname = ' + pyLit(docName),
        'base_dir = ' + JSON.stringify(baseDir),
        'force = ' + (force ? 'True' : 'False'),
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
        '                if os.path.exists(spath) and os.path.getsize(spath) > 0:',
        '                    safety = spath',
        '                else:',
        '                    safety_note = "安全快照为空: " + spath',
        '            elif target.FileName and os.path.exists(target.FileName):',
        '                target.save()',
        '                import shutil',
        '                shutil.copy2(target.FileName, spath)',
        '                if os.path.exists(spath) and os.path.getsize(spath) > 0:',
        '                    safety = spath',
        '                else:',
        '                    safety_note = "安全快照为空: " + spath',
        '            else:',
        '                safety_note = "目标文档未存盘且无 saveCopy——无法做安全快照"',
        '        except Exception as exc:',
        '            safety_note = "安全快照失败: " + type(exc).__name__ + ": " + str(exc)',
        '    if target is not None and safety is None and not force:',
        '        print("FC_RESTORE_ERR" + "未取得安全快照，已中止恢复（当前文档未关闭）: " + str(safety_note or "未知原因") + "；如确认无需安全快照可传 force=true")',
        '    else:',
        '        try:',
        '            if target is not None:',
        '                FreeCAD.closeDocument(target.Name)',
        '            try:',
        '                doc2 = FreeCAD.open(snap)',
        '            except Exception as open_exc:',
        '                reopened = None',
        '                if safety:',
        '                    try:',
        '                        reopened = FreeCAD.open(safety)',
        '                    except Exception:',
        '                        reopened = None',
        '                print("FC_RESTORE_ERR" + "恢复失败: " + type(open_exc).__name__ + ": " + str(open_exc) + ("；已重新打开安全快照: " + reopened.Name if reopened is not None else ""))',
        '            else:',
        '                print("FC_RESTORE_JSON" + json.dumps({"opened": doc2.Name, "path": snap, "safety": safety, "safety_note": safety_note, "forced": bool(force)}, ensure_ascii=False))',
        '        except Exception as exc:',
        '            print("FC_RESTORE_ERR" + "恢复失败: " + type(exc).__name__ + ": " + str(exc))',
    ].join(NL);
}

/**
 * v2.0.0：fc_reload_document 的安全快照脚本（只读当前内存状态，不改文档关联）。
 * 只对已存盘文档工作：未存盘 → FC_RELOADSAFE_ERR（reload 本身也无法重载未存盘文档）。
 * 成功 print FC_RELOADSAFE_JSON + {path, bytes, doc}；失败 print FC_RELOADSAFE_ERR + 原因。
 */
export function reloadSafetyScript(opts) {
    const docName = opts.docName ?? null;
    const baseDir = String(opts.baseDir ?? '');
    return [
        'import FreeCAD, os, json, time',
        'docname = ' + pyLit(docName),
        'base_dir = ' + JSON.stringify(baseDir),
        'doc = None',
        'if not docname:',
        '    print("FC_RELOADSAFE_ERR" + "doc_name 必填")',
        'else:',
        '    try:',
        '        doc = FreeCAD.getDocument(docname)',
        '    except Exception:',
        '        doc = None',
        '    if doc is None:',
        '        print("FC_RELOADSAFE_ERR" + "文档不存在: " + docname)',
        '    elif not doc.FileName or not os.path.exists(doc.FileName):',
        '        print("FC_RELOADSAFE_ERR" + "文档未存盘，无法做安全快照 / 重载: " + docname)',
        '    else:',
        '        try:',
        '            d = base_dir or os.path.join(os.path.expanduser("~"), "Documents", "freecad-snapshots")',
        '            os.makedirs(d, exist_ok=True)',
        '            spath = os.path.join(d, doc.Name + "_pre_reload_" + time.strftime("%Y%m%d-%H%M%S") + ".FCStd")',
        '            if hasattr(doc, "saveCopy"):',
        '                doc.saveCopy(spath)',
        '            else:',
        '                doc.save()',
        '                import shutil',
        '                shutil.copy2(doc.FileName, spath)',
        '            if not (os.path.exists(spath) and os.path.getsize(spath) > 0):',
        '                raise RuntimeError("安全快照为空: " + spath)',
        '            print("FC_RELOADSAFE_JSON" + json.dumps({"path": spath, "bytes": os.path.getsize(spath), "doc": doc.Name}, ensure_ascii=False))',
        '        except Exception as exc:',
        '            print("FC_RELOADSAFE_ERR" + type(exc).__name__ + ": " + str(exc))',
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
 * v0.10.1：把活动子窗口切回 3D 视图（Gui::View3DInventor）。
 *
 * 背景（FreeCAD 26.3 实测）：fc_reload_document 重开文档后，FreeCAD 可能把上次的活动页
 * （例如 TechDraw 图纸页，TechDrawGui::MDIViewPage）恢复成活动子窗口。该 activeView 没有
 * saveImage → addon 的 get_displayed_3d_view() 返回 None → fc_rt_see 拿到空回执。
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
