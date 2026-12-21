# TechDraw 工程图（fc_techdraw_export + fc_techdraw_dimension）：3D 出 2D，补交付闭环

> 把 3D 模型出一张 2D 工程图（PDF/SVG，给人看 / 签审）时读这份。
> v2.10.0 恢复（v0.9.0 / v0.11.0 的实现，v2.0.0 曾随 DXF 一起移除）；只恢复 PDF/SVG 页面导出 + 尺寸标注，**DXF 不恢复**。
> 走 **GUI 通道**（`TechDrawGui` 导出）——`fc_headless` 无头通道不能出工程图。

## 用法

```
fc_techdraw_export: doc_name=flange, objects=Flange, views="front,top", format="pdf", title="法兰盘"
```

- **views**：逗号分隔的视图方向 front/back/top/bottom/left/right/iso，默认 front；多视图按象限铺开（左上 front / 右上 top / 左下 right）。
- **scale**：不给 = 自动；要统一比例就给定值。
- **objects**：不给 = 全部带 Shape 对象。
- **title**：标题栏图名（不给 = 第一个对象名 / 文档名）。**template**：换模板（相对 Templates 目录或绝对路径）。
- 默认 **ISO A4 横版模板**（`ISO/A4_Landscape_TD.svg`，带图框 + 标题栏），**自动回填标题栏**：图名 / 日期 / 比例。会在文档里新增 Page/Template/View 对象（图纸本就存在于文档中）。
- **page**：给定时复导出该已有页面（不再新建 page/view；忽略 objects/views/scale/title/template）。
- **format**：只支持 `pdf` / `svg`；**DXF 不在当前工具面**（`fc_export_dxf` 已移除）。
- **timeout**：可选（秒，默认 300，上限 1800）；超时回执 `TIMEOUT_STILL_RUNNING` 带 `task_id`，先 `fc_task_status` 取结果。

## 尺寸标注（fc_techdraw_dimension，v2.10.0 恢复）

```
fc_techdraw_dimension: doc_name=flange, page=Page_…, view=View_front_…, type=DistanceX, refs="Vertex0,Vertex2"
fc_techdraw_export:    doc_name=flange, page=Page_…, format="pdf"     # 复导出带尺寸的页面
```

- **type**：`Distance`（单边→边长；两顶点→两点距离）· `DistanceX` / `DistanceY`（两顶点）· `Radius` / `Diameter`（圆边）· `Angle`（两边）· `Angle3Pt`（三顶点）。
- **refs**：子元素名，逗号分隔，**0 基**——`Edge0`、`Vertex0`（FreeCAD 26.3 实测：box front 视图 Edge0..3、Vertex0..3；圆柱顶视图圆边 = Edge0）。
- **page** 不给 = 文档里最后一个页面；**view** 不给 = 页面上唯一的 DrawViewPart（多个会报错并列出候选）。
- **x / y**：文字位置（页面 mm）；不给 = 自动放在尺寸几何旁（DistanceX 上移 / DistanceY 右移 / 半径·直径斜向外）。
- **format**：FormatSpec（默认 `%.2w`）；**measure_type**：`Projected`（默认）| `True`；**label**：新对象名。
- 回执：`name` / `type` / `value`（mm）/ `text` / `page` / `view` / `x` / `y`。
- 怎么知道该引哪条边：先 `fc_rt_do` 探 `view.getVisibleEdges()` / `getVisibleVertexes()`（视图局部坐标，按索引 → `Edge0` / `Vertex0`）。
- 尺寸文字在导出的 SVG 里是 `<text>` 节点（如 `20`、`R5`、`⌀10`）——可用来断言。

## 实测教训（FreeCAD 26.3，别重踩）

- 导出前必须在 GUI 里打开页（`ViewObject.doubleClicked()`）+ `Gui.updateGui()` 刷场景——否则 PDF 报 `OSError Access violation`、SVG 的 DrawingContent 是空的。脚本已内置这套序列。
- 导出完成后脚本自动 `FreeCADGui.activateView("Gui::View3DInventor", False)` 切回 3D 视图——否则活动子窗口停在图纸页（`MDIViewPage`，无 `saveImage`），随后的 `fc_rt_see` 会空回执（v0.10.1 修复）。
- 视图 `X`/`Y` 要在 `addView` **之后**设，否则所有视图叠在页面中心。
- 标题栏 `EditableTexts` **读取**报 `UnicodeError UTF8 conversion failure`（这批 ISO 模板的坑），但**赋值可用**——脚本直接赋 FC-Title / FC-Date / FC-SC，不读。
- 导出前照例先 `fc_audit`（实体有效才出图）。
- 尺寸标注：`dim.getRawValue()` 读测量值（mm，float）；`dim.getText()` 读格式化文字；`dim.X/Y` 是**页面坐标**，`getLinearPoints()` / `getArcPoints()` 返回**视图局部坐标**（要 `view.X + local` 换算）；`view.X` 是 Quantity，加 float 前先取 `.Value`（否则 `Quantity::operator +(): Unit mismatch`）。
- `References2D = [(view, "Edge0")]` 或 `[(view, "Vertex0"), (view, "Vertex2")]`（每个引用一个 (view, name) tuple）。
- `getVisibleEdges()` 在页面没在 GUI 打开前是空的（0 条）——先 `doubleClicked()` + `updateGui()` 再探。
- 无头通道（`fc_headless`）的 ViewObject 恒为 None、ImportGui 拒载：**不能**用无头通道出工程图。
