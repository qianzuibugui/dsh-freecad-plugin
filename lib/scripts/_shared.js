/**
 * dsh-freecad-plugin —— Python 脚本生成器公共小工具（v2.11.0）。
 */

export const NL = String.fromCharCode(10);

// JSON.stringify(null) 得到字符串 "null"，Python 不认——null 参数要落到 Python 的 None。
export const pyLit = (x) => (x === null || x === undefined ? 'None' : JSON.stringify(x));

// 数值守卫（对齐 audit/export/measure 生成器的 num 守卫）：NaN/Infinity 回退默认值——
// 否则 JSON.stringify(NaN) → "null" → Python None，在深处炸成含糊的 TypeError。
export const num = (x, dflt) => {
    const n = Number(x);
    return Number.isFinite(n) ? n : dflt;
};

/**
 * v3.0.1：Python 公共前导（生成脚本顶部展开 `...fcPrelude()`）。
 * 收拢散在各 family 的三个最重复模式（拆单体审查实测 ~450 行重复）：
 *   _fc_resolve_doc(docname, fail) —— 文档解析：docname 给了就精确取（不存在时列当前打开文档），
 *                                    没给就 ActiveDocument 或首文档；失败 raise fail(友好消息)。
 *   _fc_err_out(marker, exc, fail) —— 错误上报：单行 + JSON {"message"} 载荷（异常文本的换行
 *                                    不会破坏「标记行按 NL 切分」的回执契约；tools 侧 parseExecMarker
 *                                    会解析该 JSON 取 message）。
 *   _fc_dry_run(doc, tmp_path, main) —— dry_run 克隆：saveCopy → open 克隆 → 在克隆上跑 main →
 *                                    finally 关克隆 / 删临时文件 / 切回原文档（原 5 份逐字样板）。
 * family 用一行 wrapper 接入（`def _x_doc(): return _fc_resolve_doc(docname, _XFail)`），调用点零改动。
 */
export function fcPrelude() {
    return [
        '# ---- v3.0.1 公共前导（fcPrelude：文档解析 / 单行 JSON 错误上报 / dry_run 克隆）----',
        'def _fc_resolve_doc(docname, fail):',
        '    import FreeCAD as _FC',
        '    if docname:',
        '        try:',
        '            return _FC.getDocument(str(docname))',
        '        except Exception:',
        '            raise fail("文档不存在: " + str(docname) + "（当前打开: " + (", ".join(_FC.listDocuments().keys()) or "无") + "）")',
        '    docs = list(_FC.listDocuments().values())',
        '    d = _FC.ActiveDocument or (docs[0] if docs else None)',
        '    if d is None:',
        '        raise fail("没有打开的文档")',
        '    return d',
        '',
        'def _fc_err_out(marker, exc, fail):',
        '    import json as _FCJ',
        '    text = str(exc) if isinstance(exc, fail) else type(exc).__name__ + ": " + str(exc)',
        '    text = text.replace("\\r", " ").replace("\\n", " ")[:800]',
        '    try:',
        '        print(marker + " " + _FCJ.dumps({"message": text}, ensure_ascii=True))',
        '    except Exception:',
        '        print(marker + " " + text)',
        '',
        'def _fc_dry_run(doc, tmp_path, main):',
        '    import FreeCAD as _FC, os as _FCO',
        '    clone = None',
        '    try:',
        '        doc.saveCopy(tmp_path)',
        '        clone = _FC.open(tmp_path)',
        '        result = main(clone)',
        '        result["doc"] = doc.Name',
        '        result["dry_run"] = True',
        '        result["reverted"] = True',
        '        return result',
        '    finally:',
        '        if clone is not None:',
        '            try:',
        '                _FC.closeDocument(clone.Name)',
        '            except Exception:',
        '                pass',
        '        try:',
        '            if _FCO.path.exists(tmp_path):',
        '                _FCO.remove(tmp_path)',
        '        except Exception:',
        '            pass',
        '        try:',
        '            _FC.setActiveDocument(doc.Name)',
        '        except Exception:',
        '            pass',
        '',
    ];
}
