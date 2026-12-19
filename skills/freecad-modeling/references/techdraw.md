# TechDraw 工程图（fc_techdraw_export）：3D 出 2D，补交付闭环

> 把 3D 模型出一张 2D 工程图（PDF/SVG，给人看 / 签审）时读这份。
> 工程交付闭环：step 给 CAM、**PDF 工程图给人看 / 签审**。fc_techdraw_export 建页 + 投影视图导出 PDF/SVG。

## 用法

```
fc_techdraw_export: doc=flange, objects=Flange, views="front,top", format="pdf", title="法兰盘"
```

- **views**：逗号分隔的视图方向 front/back/top/bottom/left/right/iso，默认 front；多视图横向铺开。
- **scale**：不给 = 自动；要统一比例就给定值。
- **objects**：不给 = 全部带 Shape 对象。
- **title**：标题栏图名（不给 = 第一个对象名 / 文档名）。**template**：换模板（相对 Templates 目录或绝对路径）。
- 默认 **ISO A4 横版模板**（`ISO/A4_Landscape_TD.svg`，带图框 + 标题栏），**自动回填标题栏**：图名 / 日期 / 比例。会在文档里新增 Page/Template/View 对象（图纸本就存在于文档中）。
- **本版无 DXF**（FreeCAD 26.3 的 TechDrawGui 只有 exportPageAsPdf / exportPageAsSvg）。
- **尺寸标注没自动化**（程序化标注要引用视图边 / 顶点，较脆）——需要标注时引导用户在 GUI 里加，或后续版本再补。

## 实测教训（FreeCAD 26.3，别重踩）

- 导出前必须在 GUI 里打开页（`ViewObject.doubleClicked()`）+ `Gui.updateGui()` 刷场景——否则 PDF 报 `OSError Access violation`、SVG 的 DrawingContent 是空的。脚本已内置这套序列。
- 导出完成后脚本自动 `FreeCADGui.activateView("Gui::View3DInventor", False)` 切回 3D 视图——否则活动子窗口停在图纸页（`MDIViewPage`，无 `saveImage`），随后的 `fc_rt_see` 会空回执（v0.10.1 修复）。
- 视图 `X`/`Y` 要在 `addView` **之后**设，否则所有视图叠在页面中心。
- 标题栏 `EditableTexts` **读取**报 `UnicodeError UTF8 conversion failure`（这批 ISO 模板的坑），但**赋值可用**——脚本直接赋 FC-Title / FC-Date / FC-SC，不读。
- 导出前照例先 `fc_audit`（实体有效才出图）。
