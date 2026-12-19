---
name: freecad-modeling
description: FreeCAD 参数化建模与交付流水线（dsh-freecad-plugin）——健康检查 → 任务卡 → mm 单位 → Part/PartDesign 建模 → 视口核对 → 几何体检 → GLB/STEP/STL 导出。做 3D 打印件、机械零件、参数化模型、尺寸核对、STEP/GLB 交付导出时用。
---

# FreeCAD 建模与交付（dsh-freecad-plugin）

用 26 个 `fc_*` 工具直接驱动本机 FreeCAD。铁律先说：

1. **先 `fc_health`**：RPC 不通就什么都别做，按回执里的修法提示走。
2. **FreeCAD 内部单位永远是 mm**：API（Part.makeBox 等）一律毫米，别被文档里的单位显示设置骗了；用户说 cm 就 ×10。
3. **execute_code 跑在 GUI 线程**：代码要短平快；会卡界面的重活拆小步、显式给 `timeout`，
   或者干脆走后台线程 `fc_rt_do_async`（见下节）。
4. **导出前必 `fc_audit`**：isValid=false / 体积为 0 的模型导出去就是废件。

## 流水线

### 1. 任务卡（动手前跟用户确认）

- 零件名 / 文档名；关键尺寸与公差；用途（3D 打印 → stl；工程交换 → step；渲染展示 → glb）。
- FreeCAD 文档是工作单元：一个零件一个文档，别混。

### 2. 建文档与建模

```
fc_rt_do: FreeCAD.newDocument("part_name")   # 返回体里是"实际"文档名（会被净化/去重），后续都用它
```

建模路线二选一：

- **Part workbench（脚本直造，首选）**：`Part.makeBox/makeCylinder/makeSphere`、布尔 `fuse/cut/common`、
  `shape.makeFillet(r, edges)` / `makeChamfer`。快、稳、可复算。
- **PartDesign（特征树）**：需要草图驱动、后续手工编辑特征时用；脚本造草图复杂，v0.1 不推荐硬写，
  优先引导用户在 GUI 里画草图、AI 用 `fc_rt_do` 做后续特征。

常用模板——带孔法兰：

```python
import FreeCAD, Part
doc = FreeCAD.getDocument("flange")
outer = Part.makeCylinder(40, 10)                      # Ø80×10
bore = Part.makeCylinder(10, 10)                        # Ø20 通孔
holes = bore
import math
for i in range(4):                                      # 4×Ø6 螺栓孔 PCD60
    a = math.radians(45 + i * 90)
    holes = holes.fuse(Part.makeCylinder(3, 10, FreeCAD.Vector(30*math.cos(a), 30*math.sin(a), 0)))
shape = outer.cut(holes)
obj = doc.addObject("Part::Feature", "Flange")
obj.Shape = shape
doc.recompute()
```

### 3. 核对

- `fc_rt_see`（view_name=Isometric/Front/Top…）：改一步看一眼。**帧去重**：画面与上次完全相同时不重复附附件（省 token），要重发传 `force=true`。
- 尺寸核对别靠眼：`fc_rt_do` 里 print `obj.Shape.BoundBox` 与 `Volume`，和任务卡对数。

### 4. 体检

`fc_audit` → 看 verdict：solid-ok 才放行；shell/surface 说明只有面没有实体（布尔切穿了/薄壳），invalid 直接修。

### 5. 导出

`fc_export`：format 按用途选（step=工程 / glb=展示 / stl=打印 / 3mf=现代打印格式）。
stl 可用 `linear_deflection` / `angular_deflection` 调网格精度（越小越细，默认 0.1 / 0.5）。
回执里有 path + md5——把 path 报给用户，md5 留作交付凭证。

### 6. 存盘

```python
doc.saveAs(r"C:\path\to\part.FCStd")   # fc_rt_do 里执行
```

## 结构化对象操作（fc_obj_create / fc_obj_edit / fc_obj_get / fc_obj_delete）

建/改"单个对象"优先用这四个工具，而不是裸 `fc_rt_do`：事务回滚、建后有效性校验、
受限模式策略校验，回执带 mutation_outcome，成败一目了然。

```
fc_obj_create: doc=flange, name=Box, type=Part::Box, properties={"Length":20,"Width":30,"Height":40}
fc_obj_get:    doc=flange, obj=Box        # 读全部属性当前值
fc_obj_edit:   doc=flange, obj=Box, properties={"Height":50}   # 单事务，失败整体回滚
fc_obj_delete: doc=flange, obj=Box
```

- **回执的 object_name 是实际名**（净化/去重：Box→Box001），后续调用一律用它。
- properties 支持：尺寸（Part::Box 的 Length/Width/Height 等）、`Placement`
  （`{"Base":{"x":0,"y":0,"z":10},"Rotation":{"Axis":{"x":0,"y":0,"z":1},"Angle":45}}`）、
  Vector（`{"x":..,"y":..,"z":..}`）、对象引用（字符串对象名，如布尔的 Base/Tool）、
  **References**（圆角/倒角/拔模的拓扑引用 `[{"object_name":"Box","face":"Face1"}]`）、
  ShapeColor（RGB/RGBA 数组）。
- FEM 类型（Fem::*）传 `analysis`（Fem::AnalysisPython 容器对象名）。
- Draft 类型（Draft::Circle/Rectangle/Polygon/Wire、Part::Tube）走 Python 工厂；
  未注册类型（Draft::Ellipse/BSpline 等）回执会提示改用 execute_code 里对应的 Draft.make_*。
- 失败时 mutation 说明结局：`rolled_back`（无残留）/ `retained_invalid`（无效对象保留，
  用 fc_obj_get / fc_audit 查看后处理）/ `cleanup_incomplete`（列出残留对象，先 fc_scene_info 检查再重试）。

## 备份与回滚：fc_snapshot / fc_restore

risky 改动（大布尔、删对象、参数大改）前先打快照，出问题一条命令回滚：

```
fc_snapshot: doc=flange, label="before_fillet"   # 回执 path + bytes + md5
fc_restore: snapshot_path="<回执 path>"           # 自动先做 pre_restore 安全快照，再关当前文档、重开快照
```

- 已存盘文档：saveCopy 保存当前内存状态，**不改文档的文件关联**。
- 未存盘文档：saveAs 到快照路径（回执 note 说明，doc.FileName 从此指向快照文件）。
- 恢复后文档名 = 快照文件名干（如 `flange_20261218-204500`），**后续调用都用新名**；
  恢复前的状态在 `*_pre_restore_*` 安全快照里，丢不了。
- 快照目录默认 `~/Documents/freecad-snapshots`。

## FEM 仿真（fc_fem_run）：CalculiX 求解

FreeCAD 的差异化能力——结构仿真。CalculiX（ccx）与 gmsh 是 **FreeCAD 自带二进制**
（`bin/ccx.exe`、`bin/gmsh.exe`），无需另装。整套模型都用结构化工具搭（已实测跑通）：

```
# 1) 试件（Part 几何）
fc_rt_do: box = doc.addObject("Part::Feature", "Box"); box.Shape = Part.makeBox(10,10,10); doc.recompute()
# 2) 分析容器
fc_obj_create: type=Fem::AnalysisPython, name=Analysis, properties={}
# 3) 材料（带单位字符串）
fc_obj_create: type=Fem::MaterialCommon, analysis=Analysis,
    properties={"Material": {"Name": "CalculiX-Steel", "YoungsModulus": "210000 MPa", "PoissonRatio": "0.30", "Density": "7900 kg/m^3"}}
# 4) 网格（gmsh 自动划；Part = 试件对象名）
fc_obj_create: type=Fem::FemMeshGmsh, analysis=Analysis,
    properties={"Part": "Box", "CharacteristicLengthMax": 3.0}
# 5) 约束
fc_obj_create: type=Fem::ConstraintFixed, analysis=Analysis,
    properties={"References": [{"object_name": "Box", "face": "Face1"}]}
fc_obj_create: type=Fem::ConstraintForce, analysis=Analysis,
    properties={"Force": "100 N", "References": [{"object_name": "Box", "face": "Face6"}],
                "Direction": {"object_name": "Box", "face": "Face2"}}
# 6) 求解 → vonMises max/min MPa、位移 max/min mm、节点数、结果对象名
fc_fem_run: doc=..., analysis=Analysis
```

**实测经验（别重踩）**：
- **ConstraintForce 三件套缺一不可**：Force（带单位）+ **References（施力面）** + Direction（方向参考）。
  缺 References 前置检查报 "has empty references"——最容易踩的坑。
- 材料/力的单位是带单位字符串（`"210000 MPa"`、`"100 N"`），别传裸数字。
- 求解器缺失会自动补（CalculiX 对象）；失败回执带 working_dir（.inp/.dat/.frd 在里面，排查求解问题看它）。
- 求解占 GUI 线程；长求解显式给 timeout（秒）。
- Face 编号（Face1..Face6）不保证固定语义；上约束前用 fc_rt_see 或 print BoundBox 确认哪面是哪面。

## 空间注释（fc_comment_*）：3D 标记与解决方案流

在模型里留注释：FreeCAD 视口渲染成编号标记（open=橙、resolution_proposed=绿），随文档 sidecar 持久化（sidecar 路径在回执里）。

**锚点四种给法**（fc_comment_create 的 anchor）：

- 不传 → 用 FreeCAD GUI 当前选择（先让用户选中对象/面/边/点）。
- `{"object_name":"Box"}` → 对象级（位置自动取包围盒中心）。
- `{"object_name":"Box","subelement":"Face1"}` → 子元素级（Face/Edge/Vertex + 编号）。
- `{"type":"point","position":{"x":0,"y":0,"z":0}}` → 自由点。

**生命周期**：`open → resolution_proposed → resolved`

- 建注释一律从 `open` 开始。
- `fc_comment_update` 只能把 status 设成 `open` 或 `resolution_proposed`（提出解决方案，方案写进 resolution_note）——**不能直接设 resolved**。
- `fc_comment_confirm` 才最终标记 resolved，且要求注释已是 resolution_proposed。
- ⚠ addon 的设计意图是「解决方案由用户在 FreeCAD UI 里确认」——AI 通常只应 propose，confirm 留给用户明确授权时代为执行，别擅自把用户的注释标成已解决。

```
fc_comment_create:  doc=flange, text="这个孔位和轴干涉了", anchor={"object_name":"Shaft","subelement":"Face3"}
fc_comment_list:    doc=flange                       # 默认不含已解决；include_resolved=true 可含
fc_comment_update:  doc=flange, comment_id="…", status="resolution_proposed", resolution_note="把孔径放大 2mm"
fc_comment_confirm: doc=flange, comment_id="…"       # 用户授权后
fc_comment_delete:  doc=flange, comment_id="…"
```

**注意**：这 5 个方法都在 addon 的 BLOCKED_METHODS 里——受限模式下会被拒，回执会提示关闭受限模式后重试。

## TechDraw 工程图（fc_techdraw_export）：3D 出 2D，补交付闭环

工程交付闭环：step 给 CAM、**PDF 工程图给人看/签审**。fc_techdraw_export 把 3D 模型出一张 2D 工程图（建页 + 投影视图）导出 PDF/SVG。

```
fc_techdraw_export: doc=flange, objects=Flange, views="front,top", format="pdf", title="法兰盘"
```

- **views**：逗号分隔的视图方向 front/back/top/bottom/left/right/iso，默认 front；多视图横向铺开。
- **scale**：不给 = 自动；要统一比例就给定值。
- **objects**：不给 = 全部带 Shape 对象。
- **title**：标题栏图名（不给 = 第一个对象名 / 文档名）。**template**：换模板（相对 Templates 目录或绝对路径）。
- 默认 **ISO A4 横版模板**（`ISO/A4_Landscape_TD.svg`，带图框 + 标题栏），**自动回填标题栏**：图名 / 日期 / 比例。会在文档里新增 Page/Template/View 对象（图纸本就存在于文档中）。
- **本版无 DXF**（FreeCAD 26.3 的 TechDrawGui 只有 exportPageAsPdf / exportPageAsSvg）。
- **尺寸标注没自动化**（程序化标注要引用视图边/顶点，较脆）——需要标注时引导用户在 GUI 里加，或后续版本再补。

**实测教训（FreeCAD 26.3，别重踩）**：
- 导出前必须在 GUI 里打开页（`ViewObject.doubleClicked()`）+ `Gui.updateGui()` 刷场景——否则 PDF 报 `OSError Access violation`、SVG 的 DrawingContent 是空的。脚本已内置这套序列。
- 视图 `X`/`Y` 要在 `addView` **之后**设，否则所有视图叠在页面中心。
- 标题栏 `EditableTexts` **读取**报 `UnicodeError UTF8 conversion failure`（这批 ISO 模板的坑），但**赋值可用**——脚本直接赋 FC-Title / FC-Date / FC-SC，不读。
- 导出前照例先 `fc_audit`（实体有效才出图）。

## 人机协同与任务环

- **fc_selection**：用户在 FreeCAD 窗口里选中对象/面/边/点，AI 读选择锚点
  （object_name + subelement + position + 几何签名），对"用户选中的那个东西"操作。
  没选择时回执会提示用户先选。
- **fc_task_status**：`fc_rt_do` 超时后（回执带 task_id、mutation=still_running）用本工具带
  task_id 读最终结果——state=done 时 result 带完整 exec 回执，**不必重跑**。
  不给 task_id 则列出最近全部任务。

## 异步执行（重活）：fc_rt_do_async + fc_rt_job

布尔/放样/大装配超出 GUI 耐心（或 `fc_rt_do` 已超时）时，改后台线程执行：

```
fc_rt_do_async: <code>              # 立即返回 job_id，不占 GUI 线程
fc_rt_job: job_id="job-…"           # 轮询：running / done / failed（+error/traceback）
```

**线程安全契约（违反会卡死 FreeCAD，RPC 随之失联）**：后台线程不在 GUI 线程上，
不得直接碰文档与视图——赋 `obj.Shape`、`doc.recompute()`、`doc.addObject()`、`doc.save()`、
`ViewObject` 都会与 GUI 线程竞争。写文档唯一正确姿势是注入的 `commit(fn)`：

```python
import FreeCAD, Part
doc = FreeCAD.getDocument("flange")
base = doc.getObject("Flange").Shape                 # 读 shape：后台可以
fused = base.fuse(Part.makeBox(10, 10, 10)).removeSplitter()   # 慢活在这里算

def apply():                                          # 这个函数跑在 GUI 线程
    d = FreeCAD.getDocument("flange")
    o = d.getObject("Flange")
    o.Shape = fused
    d.recompute()

commit(apply)                                         # 阻塞到 GUI 线程执行完
```

**持久命名空间**：所有 `fc_rt_do` / `fc_rt_do_async` 调用共享同一个模块级命名空间
（addon `_EXEC_NAMESPACE`）——这次调用定义的变量，下次调用（含换工具）直接可用，不用每次重新取文档。
`commit` helper 也常驻其中（只在异步 worker 里调用才有意义）。

**print 不回传**：异步 worker 的 `print()` 只留在 FreeCAD 控制台，不进回执。
结果要么用 `commit` 写进文档，要么存变量、随后用 `fc_rt_do` print 出来核对。

SOP：启动 → `fc_rt_job` 轮询（running 就稍后再 poll，**别重复提交**）→ done 后
`fc_rt_see` 看一眼 + `fc_audit` 验收。

## FreeCAD 特有的坑

- **RPC 前提**：FreeCAD 启动 + FreeCADMCP addon（`auto_start_rpc` 配置已就位）。addon 装在
  **版本化**配置目录 `%APPDATA%\FreeCAD\v26-3\Mod\FreeCADMCP`——根目录 `FreeCAD\Mod` 不会被扫描。
- **GUI 线程约束**：`execute_code` 同步占 GUI 线程；FreeCAD 窗口卡住是正常现象，别反复重试堆积任务。
  超时后任务可能还在跑——回执会带 task_id 与 mutation=still_running，先 `fc_health` 看 quiescent 再动，
  重活直接改 `fc_rt_do_async`。
- **命名空间持久**：`_EXEC_NAMESPACE` 是 addon 模块级字典，跨所有 `fc_rt_do`/`fc_rt_do_async` 调用存活——
  变量不用每次重取；但也意味着别用短名字（`doc`、`shape`）覆盖别的任务的变量。
- **文档名净化**：`newDocument("My Doc")` 实际叫 `My_Doc`；重名自动加后缀。一切后续调用用返回体里的实际名。
- **rollback 的边界**：`fc_rt_do rollback=true` 只恢复 undo 可记录的改动；Boolean/删面这类拓扑改动回不去，
   risky 操作前先 `fc_rt_see` 截图存证。
- **STL 导出是网格化**：LinearDeflection=0.1mm 默认精度，打印够用；要更细在 fc_export 里说明（后续版本开放参数）。
- **截图需要可见视口**：FreeCAD 最小化到无显示时 `fc_rt_see` 会返回空，这是 addon 行为不是 bug。

## 工具速查

| 工具 | 用途 | 读/写 |
|---|---|---|
| `fc_health` | RPC/addon/Python 健康检查 | 读 |
| `fc_scene_info` | 文档与对象清单 | 读 |
| `fc_rt_do` | GUI 线程执行 Python | 写 |
| `fc_rt_see` | 视口截图回传（帧去重，force=true 强制） | 读 |
| `fc_audit` | 几何体检（verdict 三态） | 读 |
| `fc_export` | glb/step/stl/3mf 导出 + md5 回执（STL 精度可调） | 写 |
| `fc_rt_do_async` | 后台线程执行重活（写文档走 commit） | 写 |
| `fc_rt_job` | 异步任务状态轮询 | 读 |
| `fc_obj_create` | 结构化建对象（事务回滚 + 有效性校验） | 写 |
| `fc_obj_edit` | 结构化改对象属性（单事务） | 写 |
| `fc_obj_get` | 对象详情（全属性 / Shape / Placement） | 读 |
| `fc_obj_delete` | 删对象 | 写 |
| `fc_selection` | 读用户 GUI 选择锚点 | 读 |
| `fc_task_status` | 同步 GUI 任务轮询（超时后取结果） | 读 |
| `fc_snapshot` | 文档备份点（saveCopy，path+md5 回执） | 写 |
| `fc_restore` | 从快照回滚（自动 pre_restore 安全快照） | 写 |
| `fc_fem_run` | CalculiX FEM 求解（vonMises/位移摘要） | 写 |
| `fc_parts_list` | 零件库 .FCStd 列表（未装库返回空） | 读 |
| `fc_part_insert` | 从零件库插入零件（mergeProject） | 写 |
| `fc_reload_document` | 重开文档拾取外部改动 | 写 |
| `fc_comment_create` | 建空间注释（3D 标记 + sidecar；anchor 不传 = 用 GUI 选择） | 写 |
| `fc_comment_list` | 列空间注释（默认不含已解决，可过滤） | 读 |
| `fc_comment_update` | 改注释（status 只能 open/resolution_proposed） | 写 |
| `fc_comment_delete` | 删注释（标记 + sidecar 一并移除） | 写 |
| `fc_comment_confirm` | 确认解决（须先 resolution_proposed；本意用户确认） | 写 |
| `fc_techdraw_export` | TechDraw 工程图导出（建页 + 投影视图 → PDF/SVG） | 写 |
