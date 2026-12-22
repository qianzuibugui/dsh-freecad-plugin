---
name: freecad-modeling
description: FreeCAD 参数化建模与工程交付（dsh-freecad-plugin，40 个 fc_* 工具，含 fc_deliver 交付包、fc_deliver_verify 校验与 fc_partdesign 模板）。做 3D 打印件或机械零件、做尺寸核对与几何体检、导出 STEP/GLB/STL/3mf/IGES/BREP、出 TechDraw 工程图（PDF/SVG + 尺寸标注）、做 FEM 仿真、给模型加空间注释、批量导出 / 批量体检（无头通道 fc_headless）时用。
---

# FreeCAD 建模与交付（dsh-freecad-plugin）

> 当前版本：v3.1.1 · 40 个 `fc_*` 工具

用 40 个 `fc_*` 工具直接驱动本机 FreeCAD。四条铁律先记：

1. **先 `fc_health`**：RPC 不通就什么都别做，按回执里的修法提示走。
2. **FreeCAD 内部单位永远是 mm**：API（`Part.makeBox` 等）一律毫米，文档的单位显示设置不影响 API；用户说 cm 就 ×10。
3. **重活走异步**：`fc_rt_do` 同步占 GUI 线程、会卡界面。短平快直接跑；大布尔 / 放样 / 大装配直接上 `fc_rt_do_async`（`commit(fn)` 线程安全契约见 `references/async-execution.md`）。
4. **导出前必 `fc_audit`**：isValid=false / 体积为 0 的模型导出去就是废件，体检绿灯才放行。

## 回执信封：按 code 分支，不用匹配中文

每个工具回执末尾有一行 `envelope: ok=… · code=…`（结构化回执另有 `ok` / `code` / `error` 字段）：

- **`ok=false` 看 `code`**：`INVALID_ARGS`（改参数重试）/ `RPC_UNREACHABLE`（先 `fc_health` / `fc_launch`）/
  `RPC_FAILED` / `EXEC_FAILED` / `NO_RECEIPT` / `RECEIPT_PARSE_FAILED` /
  `TIMEOUT_STILL_RUNNING`（带 task_id，**别重发**，用 `fc_task_status` 取结果）/
  `RESTRICTED_MODE` / `TRANSACTION_BLOCKED`（先 `fc_reload_document`）/
  `EXPORT_FAILED` / `EXPORT_VERIFY_FAILED`（回读失败，别交付）/ `FEM_FAILED` / `AUDIT_FAIL` / `MESH_FAIL` /
  `DELIVER_AUDIT_FAILED` / `DELIVER_MESH_FAILED` / `DELIVER_EXPORT_FAILED` / `DELIVER_OUTPUT_FAILED` / `DELIVER_MANIFEST_FAILED`（交付包各阶段，见 `references/deliver.md`）/ `DELIVER_VERIFY_FAILED`（只读校验失败：manifest / 文件 / 哈希不一致）/
  `MEASURE_FAILED` / `INTERFERENCE_FOUND`（干涉命中）/ `SHAPE_INVALID` / `SKETCH_*` / `LAUNCH_*` /
  `COMMENT_FAILED` / `OBJECT_FAILED` / `TOOL_INTERNAL_ERROR` / `TOOL_FAILED`。
- **`ok=true` 的子状态码**：`AUDIT_PASS` / `AUDIT_WARN` / `MESH_PASS` / `DELIVER_PASS` / `DELIVER_VERIFY_PASS` / `SKETCH_UNDERCONSTRAINED` /
  `LAUNCH_READY` / `LAUNCHED_READY` / `NO_DOCUMENTS` / `NO_SHAPES` / `NO_MESH` / `NO_PARTS` / `NO_JOBS` / `NO_TASKS`。
- **质量门**：`AUDIT_PASS` + `MESH_PASS` 才放行导出；`AUDIT_WARN` / `AUDIT_FAIL` / `MESH_FAIL` 不放行。
- `error.details` 可机读：`task_id` / `job_id` / `solve` / `dof` / `mutation_outcome`。
- 查询类工具（`fc_rt_job` / `fc_task_status` / `fc_audit*`）报告「被查对象失败」时 `ok` 仍可为 true——结论看 `code` / `text`。
  完整码表见 `lib/envelope.js` 的 `CODES`。

## 写前预检：dry_run

`fc_sketch` / `fc_spreadsheet` / `fc_partdesign` / `fc_assembly` 的写 action 可加 `dry_run=true`：在文档的临时副本上真实执行并校验，
原文档不动；回执标 `dry_run: true · 已回滚（未写入文档）`。适合先试约束是否可解、公式 / 绑定是否有效、特征能否成功计算；
确认预检通过后去掉 `dry_run` 再真正执行。

## 流水线

### 1. 任务卡（动手前跟用户确认）

- 零件名 / 文档名；关键尺寸与公差；用途（3D 打印 → stl；工程交换 → step；渲染展示 → glb / 3mf）。
- FreeCAD 文档是工作单元：一个零件一个文档。
- **完成判据**：用户确认了任务卡——名称 / 尺寸 / 用途 / 导出格式都定下来。

### 2. 建文档与建模

```
fc_rt_do: FreeCAD.newDocument("part_name")   # 返回体里是"实际"文档名（会被净化/去重），后续都用它
```

建模路线二选一：

- **Part workbench（脚本直造，首选）**：`Part.makeBox/makeCylinder/makeSphere`、布尔 `fuse/cut/common`、
  `shape.makeFillet(r, edges)` / `makeChamfer`。快、稳、可复算。
- **PartDesign（特征树）**：需要草图驱动、后续手工编辑特征时用。约束草图用 `fc_sketch`（画几何 + 加约束 + solve/DoF 全约束校验，见 `references/sketch.md`）；特征树结构化封装用 `fc_partdesign`（见 `references/partdesign.md`）。
- **原生装配（Assembly）**：多零件用关节约束 + 求解 + 驱动 → `fc_assembly`（`create` → `add_part` → `ground` → `add_joint` → `solve` / `drive` / `release`）。显式 JCS（零件局部 point + Z 轴）+ Detach，不走 UI 拾取；细节与实测坑见 `references/assembly.md`。

常用模板——带孔法兰（v2.12.0 起可直接 `fc_partdesign action=template template="flange"`，见 `references/partdesign.md`；下面是等价的 Part 脚本）：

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

- **完成判据**：`doc.recompute()` 无报错，目标对象存在且 Shape 非空。

### 3. 核对

- `fc_rt_see`（view_name=Isometric/Front/Top…）：改一步看一眼。**帧去重**：画面与上次完全相同时不重复附附件（省 token），要重发传 `force=true`。
- 尺寸用数字核对：`fc_rt_do` 里 print `obj.Shape.BoundBox` 与 `Volume`，和任务卡对数。
- 需要精确测距 / 夹角 / 孔径 / 干涉时用 `fc_measure`（只读）：`distance`（对象或 `Object.Face1` / `Edge2` / `Vertex3` 最短距离）、`angle`（边/面夹角 + 锐角）、`diameter`（圆边 / 圆弧 / 圆柱面）、`interference`（a+b 或 `objects` 两两查重叠体积）。干涉命中返回 `ok=false · code=INTERFERENCE_FOUND`。
- **完成判据**：BoundBox / Volume 与任务卡一致，视口核对无明显错误。

### 4. 体检

`fc_audit` → 看 verdict：`solid-ok` 才放行；`shell`/`surface` 说明只有面没有实体（布尔切穿了 / 薄壳）；`invalid` 直接修。

- **完成判据**：verdict = `solid-ok`。

### 5. 导出

`fc_export`：format 按用途选（step=工程 / glb=展示 / stl=打印 / 3mf=现代打印格式 / iges=曲面交换 / brep=OCC 原生实体）。
stl 可用 `linear_deflection` / `angular_deflection` 调网格精度（越小越细，默认 0.1 / 0.5）。
默认**导出后重开文件回读校验**：报 `exists / bytes / valid / solids / faces / volume / bbox`，并与源对象体积 / 包围盒比对；
校验失败返回 `EXPORT_VERIFY_FAILED`（文件已写出，但不要直接交付）。`verify=false` 可跳过，不推荐。
需要 2D 工程图（PDF / SVG，带投影视图 + 尺寸标注）时用 `fc_techdraw_export` / `fc_techdraw_dimension`（见下节；走 GUI 通道，无头通道不能出图）。

- **完成判据**：回执含 path + md5 且回读校验通过（`verify: ✓ ...`），path 已报给用户（md5 留作交付凭证）。

### 6. 存盘

```python
doc.saveAs(r"C:\path\to\part.FCStd")   # fc_rt_do 里执行
```

## 结构化对象操作（fc_obj_create / fc_obj_edit / fc_obj_get / fc_obj_delete）

建 / 改"单个对象"优先用这四个工具，而不是裸 `fc_rt_do`：事务回滚、建后有效性校验、受限模式策略校验，回执带 mutation_outcome，成败一目了然。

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
  **References**（圆角/倒角/拔模的拓扑引用 `[{"object_name":"Box","face":"Face1"}]`）、ShapeColor（RGB/RGBA 数组）。
- FEM 类型（Fem::*）传 `analysis`（Fem::AnalysisPython 容器对象名），完整配方见 `references/fem-simulation.md`。
- Draft 类型（Draft::Circle/Rectangle/Polygon/Wire、Part::Tube）走 Python 工厂；未注册类型（Draft::Ellipse/BSpline 等）回执会提示改用 execute_code 里对应的 Draft.make_*。
- 失败时 mutation 说明结局：`rolled_back`（无残留）/ `retained_invalid`（无效对象保留，用 fc_obj_get / fc_audit 查看后处理）/ `cleanup_incomplete`（列出残留对象，先 fc_scene_info 检查再重试）。

## 备份与回滚：fc_snapshot / fc_restore

risky 改动（大布尔、删对象、参数大改）前先打快照，出问题一条命令回滚：

```
fc_snapshot: doc=flange, label="before_fillet"   # 回执 path + bytes + md5
fc_restore: snapshot_path="<回执 path>"           # 自动先做 pre_restore 安全快照，再关当前文档、重开快照
```

- 已存盘文档：saveCopy 保存当前内存状态，不改文档的文件关联。
- 未存盘文档：saveAs 到快照路径（回执 note 说明，doc.FileName 从此指向快照文件）。
- 恢复后文档名 = 快照文件名干（如 `flange_20261218-204500`），后续调用都用新名；恢复前的状态在 `*_pre_restore_*` 安全快照里，丢不了。
- 快照目录默认 `~/Documents/freecad-snapshots`。

## 无头通道：fc_headless（v2.9.0）

批处理 / CI / 没有桌面会话（RDP 断开、会话锁定）时，GUI 通道不可用——用 `fc_headless`
spawn 独立的 **freecadcmd** 进程跑脚本。通道与 GUI 分开，能力面更窄，**别假装无头能截图 / 选择**：

```
fc_headless: code="import FreeCAD as App, Part\nb = Part.makeBox(10,10,10)\nfc_hl_emit({'ok': True, 'result': {'volume': b.Volume}})"
fc_headless: script="D:\\jobs\\batch-export.py", doc="D:\\parts\\flange.FCStd", timeout=600
```

- **code 与 script 二选一**；script 是 .py 文件绝对路径（读入走同一 harness）。
- **doc 可选** .FCStd 绝对路径：freecadcmd 先打开文档再跑脚本（批处理改既有文件的入口）。
  ⚠ 探针实测：文件参数打开的文档名 = **文件名干**（`flange.FCStd` → `App.getDocument("flange")`），不是文件内部 Name。
- 脚本里要**自己 import** FreeCAD / Part 等；调 `fc_hl_emit({...})` 回结构化结果（不调则 stdout 尾部随回执带回）。
- **失败检测只认 `FC_HL_JSON` 标记**：freecadcmd 未捕获异常 exit code 仍是 0（实测）；harness 已内置
  try/except，脚本异常折成 `ok:false` 带 traceback（`SCRIPT_FAILED`）。传输层失败按 kind 分支：
  `HEADLESS_CHANNEL`（freecadcmd 没找到 → 设 config.freecadCmdExe）/ `HEADLESS_TIMEOUT` / `HEADLESS_NO_RESULT`。
- **无头不可用**：视口截图 / 选择读取 / ShapeColor 等 ViewObject 属性（无头 ViewObject 恒为 None，
  ShapeColor 直接 AttributeError）；glb 导出（ImportGui 报 "Cannot load Gui module in console application"）。
  stl / 3mf 是网格格式，`Part.export` 不支持——走 `MeshPart.meshFromShape` + `Mesh` 写（与 GUI 通道 fc_export 同款）。
- **不经 addon**，不受 access_policy 限制——写权限自己负责；独立进程可并行（isConcurrencySafe=true）。
- 完整契约与探针结论见 `references/headless.md`。

## TechDraw 工程图：fc_techdraw_export / fc_techdraw_dimension（v2.10.0 恢复）

需要 2D 工程图（PDF/SVG，给人看 / 签审）时用（走 GUI 通道，`fc_headless` 不能出图）：

```
fc_techdraw_export: doc_name=flange, objects=Flange, views="front,top", format="pdf", title="法兰盘"
fc_techdraw_dimension: doc_name=flange, page=Page_…, view=View_front_…, type=DistanceX, refs="Vertex0,Vertex2"
fc_techdraw_export: doc_name=flange, page=Page_…, format="pdf"   # 复导出带尺寸的页面
```

- `views`：front/back/top/bottom/left/right/iso（逗号分隔，默认 front），按象限铺开；`scale` 不给 = 自动；`objects` 不给 = 全部带 Shape 对象。
- 默认 ISO A4 横版模板（带图框 + 标题栏），自动回填标题栏 FC-Title / FC-Date / FC-SC；`template` 可换模板；`page` 给定时复导出已有页面。
- 尺寸标注 `type`：Distance / DistanceX / DistanceY / Radius / Diameter / Angle / Angle3Pt；`refs` 是 **0 基**子元素名（`Edge0` / `Vertex0,Vertex2`）；`x` / `y` 不给 = 自动放在尺寸几何旁。
- `format` 只支持 pdf / svg；`timeout` 默认 300s / 上限 1800s；只做投影视图 + 尺寸标注 + PDF/SVG 页面。
- 实测坑：导出前必须 `doubleClicked()` + `updateGui()`；导出后自动切回 3D 视图；标题栏 EditableTexts 只写不读；`getRawValue()` mm / `getText()` 文字。
- 完整配方与坑见 `references/techdraw.md`。

## CAM 平面立铣：fc_cam（v2.15.0）

2.5D 平底立铣刀平面立铣用 `fc_cam`（`face` 面铣 / `pocket` 型腔铣 / `profile` 轮廓铣；stock = model 包围盒）：

```
fc_cam: op="pocket", doc_name="part", model="Part", depth=5, tool_dia=6, stepover=50, gcode_path="D:\\cam\\pocket.ngc"
```

- 质量门 compute / bounds / post；任一门不过 → `CAM_FAILED`（`error.details.stage` ∈ doc / model / geometry / compute / bounds / post / script）。
- pocket 自动选 Z = stock_top − depth 的水平面当 pocket 底面（`faces` 可覆盖）；profile 自动选全高竖直面（`side` outside / inside）。
- 「只关注平面立铣」：不做 3D 曲面 / 钻孔 / 螺纹 / 多轴 / 刀路仿真（GUI 能力）。

## 人机协同与任务环

- **fc_selection**：用户在 FreeCAD 窗口里选中对象/面/边/点，AI 读选择锚点（object_name + subelement + position + 几何签名），对"用户选中的那个东西"操作。没选择时回执会提示用户先选。
- **fc_task_status**：`fc_rt_do` 超时后（回执带 task_id、mutation=still_running）用本工具带 task_id 读最终结果——state=done 时 result 带完整 exec 回执，不必重跑。不给 task_id 则列出最近全部任务。

## FreeCAD 特有的坑

- **FreeCAD 没开**：先 `fc_launch` 诊断（端口通不通、FreeCAD.exe / addon 装没装到）；确需启动再显式传 `launch=true`（默认只诊断、绝不 spawn）。拉起的进程不受插件管理，插件卸载不会 kill 它。
- **RPC 前提**：FreeCAD 启动 + FreeCADMCP addon（`auto_start_rpc` 配置已就位）。addon 装在**版本化**配置目录 `%APPDATA%\FreeCAD\v26-3\Mod\FreeCADMCP`——根目录 `FreeCAD\Mod` 不会被扫描。
- **GUI 线程约束**：`execute_code` 同步占 GUI 线程，FreeCAD 窗口卡住是正常现象——此时等它跑完，别反复重试堆积任务。超时后任务可能还在跑：回执带 task_id 与 mutation=still_running，先 `fc_health` 看 quiescent 再动，重活直接改 `fc_rt_do_async`。
- **可选 timeout（v2.7.0）**：`fc_sketch` / `fc_spreadsheet` / `fc_partdesign` / `fc_enclosure` 可传 `timeout` 秒（默认 300，上限 1800），重活调大；`still_running` 回执保留 `task_id`（`TIMEOUT_STILL_RUNNING`），先 `fc_task_status` 取结果，别重发。
- **命名空间持久**：`_EXEC_NAMESPACE` 是 addon 模块级字典，跨所有 `fc_rt_do`/`fc_rt_do_async` 调用存活——变量不用每次重取；给变量加任务前缀（如 `flange_shape`），避免短名字覆盖别的任务的变量。
- **文档名净化**：`newDocument("My Doc")` 实际叫 `My_Doc`；重名自动加后缀。一切后续调用用返回体里的实际名。
- **rollback 的边界**：`fc_rt_do rollback=true` 只恢复 undo 可记录的改动；Boolean / 删面这类拓扑改动回不去。risky 操作前先 `fc_rt_see` 截图存证 / `fc_snapshot`。
- **STL 导出是网格化**：LinearDeflection=0.1mm 默认精度，打印够用；要更细用 fc_export 的 linear_deflection / angular_deflection（默认 0.1 / 0.5）。
- **截图需要可见视口**：FreeCAD 最小化到无显示时 `fc_rt_see` 会返回空。活动子窗口不是 3D 视图（图纸页 / 表格页 / Start 页）时也会空——v0.10.1 起 reload 后自动切回 3D 视图，`fc_rt_see` 空回执也会自动 heal 重试一次。
- **删除对象后注释被挡（FreeCAD 26.3 实测）**：事务外裸 `removeObject()` 留下粘性 `HasPendingTransaction`（commit/abort 清不掉），之后 `fc_comment_*` 全报 "Finish the current document transaction"。本地 addon 已补丁根治（删除包事务，2026-12-20）；若仍遇到（旧 addon / 状态已产生），`fc_reload_document` 重开文档即恢复。

## 工具速查

| 工具 | 用途 | 读/写 |
|---|---|---|
| `fc_health` | RPC/addon/Python 健康检查 + **能力矩阵**（每类能力 / 每工具 ok·degraded·unavailable·unknown，缺失给 detail+fix） | 读 |
| `fc_launch` | 诊断 FreeCAD 开没开 / addon RPC 通不通 + FreeCAD.exe 探测；显式 `launch=true` 拉起 GUI（进程不受插件管理） | 读 |
| `fc_scene_info` | 文档与对象清单 | 读 |
| `fc_rt_do` | GUI 线程执行 Python | 写 |
| `fc_rt_see` | 视口截图回传（帧去重，force=true 强制） | 读 |
| `fc_audit` | 几何体检（verdict 三态） | 读 |
| `fc_measure` | 测量 / 干涉检查（distance / angle / diameter / interference） | 读 |
| `fc_export` | glb/step/stl/3mf/iges/brep 导出 + md5 回执 + **默认回读校验**（STL 精度可调；iges 曲面制豁免实体体积） | 写 |
| `fc_deliver` | 交付包编排：`fc_audit`（须 AUDIT_PASS）→ `fc_audit_mesh`（逐对象 MESH_PASS）→ `step` / `stl` 导出（verify=true 回读）→ `<name>.manifest.json`（@2：requested_formats / params / 每件 sha256）；任一步失败短路，manifest 仍落盘 `status=failed` + `failure`；`cleanup_on_failure` 默认 false，true 只删本次新建文件；`formats` 只支持 step/stl，其他格式用 `fc_export` | 写 |
| `fc_deliver_verify` | 只读校验 `fc_deliver` 的 manifest 与落盘文件：schema @1/@2、status=delivered、exports 非空、文件存在、bytes / md5 / sha256；不重新体检、不导出、不发 RPC；`strict` 默认 true | 读 |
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
| `fc_audit_mesh` | 网格体检（solid / 非流形 / 自交 / 非法点 / 朝向 → PASS/FAIL；object 或 STL path） | 读 |
| `fc_mesh_repair` | 网格修复（补洞 / 去重 / 法线 → 新 Mesh::Feature） | 写 |
| `fc_sketch` | Sketcher 约束草图（create / add 几何·约束 / set_datum / delete_constraint / status → solve 码 + DoF + FullyConstrained + 冲突索引 + 面积；`dry_run=true` 预检回滚） | 写 |
| `fc_spreadsheet` | Spreadsheet 参数表（create / set cells+alias+公式 / status / bind 对象属性←表达式 / unbind → 每格值 + state + errors + 引用清单；`dry_run=true` 预检回滚） | 写 |
| `fc_partdesign` | PartDesign 特征树（create_body / add_feature pad·pocket·fillet·chamfer·pattern / template flange·bracket / status → valid·solids·volume·area·bbox·tip·group；pattern 支持 `pattern_kind=linear`（间距）与 `polar`（PolarPattern 圆周阵列：angle 默认 360 + occurrences）；失败事务回滚无残留；`dry_run=true` 预检回滚） | 写 |
| `fc_assembly` | 原生装配 Assembly（create / add_part / ground / add_joint 显式 JCS / solve / status / drive / release / suppress / delete / explode / resume → solve 返回码 + components + joints；drive 按关节局部轴量转角（components 带 quaternion / axis_angle）；写操作事务化（失败回滚 + rolled_back）；自动 heal 重开后的关节 Proxy；`dry_run=true` 预检回滚） | 写 |
| `fc_enclosure` | 外壳生成契约 op：板子尺寸 → 自动出盒 + 卡扣，一次调用自带五关验收判据（fit / holes 实测孔距 / snap 抬盖测试 / audit / mesh）；board 预设名（rpi4b / rpi5 / zero2w，预设带 cav_z）或 board_w/h + mount_pitch + ports（含 usb_stack / mini_hdmi / micro_usb）；closure: snap（悬臂卡扣，45° lead-in 斜坡 + undercut 卡肩）/ press（压合唇）；内建 z 带避让（实际开孔包络，腔高不够报错）；v2.6.0 造型：接口按真实高度独立开窗（port_clearance / port_fillet / port_chamfer）、外竖边 corner_radius + 接缝 seam_chamfer + 底/顶倒角、默认双卡扣（snap_sides=auto）+ 无卡扣边指槽（finger_notch）；v2.7.0 host 参数校验（数值有限为正 / ports 形状·边界·重叠 / snap 带冲突 → INVALID_ARGS）+ timeout 可选（默认 300s / 上限 1800s）；`dry_run=true` 预检回滚 | 写 |
| `fc_headless` | 无头通道：spawn 独立 freecadcmd 进程跑脚本（code 内联或 script 文件，二选一；doc 可选 .FCStd 先开文档）。无 GUI / 无视口 / 不占 GUI 线程——批处理 / CI / 无桌面会话；`fc_hl_emit({...})` 回结构化结果，异常折成 ok:false 带 traceback（exit code 不可信，只认 FC_HL_JSON 标记）；截图 / 选择 / ShapeColor / glb 无头不可用；不经 addon 不受 access_policy 限制；timeout 默认 300s / 上限 1800s | 写 |
| `fc_techdraw_export` | TechDraw 工程图（v2.10.0 恢复，GUI 通道）：建页（默认 ISO A4 横版模板 + 标题栏）+ 投影视图（front/back/top/bottom/left/right/iso，按象限铺开）→ PDF/SVG；自动回填标题栏（图名 / 日期 / 比例）；`page` 复导出已有页面；`format` 只支持 pdf/svg；timeout 默认 300s / 上限 1800s | 写 |
| `fc_techdraw_dimension` | TechDraw 尺寸标注（v2.10.0 恢复，GUI 通道）：给已有页面的投影视图加 `DrawViewDimension`——Distance / DistanceX / DistanceY / Radius / Diameter / Angle / Angle3Pt；`refs` 0 基子元素名（`Edge0` / `Vertex0,Vertex2`）；`page` / `view` 缺省自动选；`x` / `y` 不给自动；`format` / `measure_type` / `label`；加完用 `fc_techdraw_export(page=…)` 复导出 | 写 |

## 深水参考（随包 references/，按分支取读）

本技能随包一个 `references/` 目录。**走到对应分支再读相应文件**，其余时候不必读（省上下文）：

- **FEM 仿真**——做结构仿真（应力 / 位移），`fc_fem_run` CalculiX 求解 → `references/fem-simulation.md`：完整配方（试件 → 分析 → 材料 → 网格 → 约束 → 求解）+ ConstraintForce 三件套 + 单位字符串 + Face 编号。
- **空间注释**——模型里做标记（干涉 / 待修），`fc_comment_*` → `references/spatial-comments.md`：锚点四种给法 + open→proposed→resolved 生命周期 + confirm 留给用户。
- **异步执行**——重活超出 GUI 耐心或 `fc_rt_do` 已超时，`fc_rt_do_async` + `fc_rt_job` → `references/async-execution.md`：`commit(fn)` 线程安全契约 + 持久命名空间 + SOP。
- **无头通道**——批处理 / CI / 无桌面会话，`fc_headless` → `references/headless.md`：FC_HL_JSON 标记协议 + harness（gbk→utf-8 / base64 内嵌 / 异常兜底）+ freecadcmd 探针结论（exit code 不可信 / glb·截图 GUI-only / stl·3mf 走网格路径 / 文档名=文件名干）+ 批量配方。
- **网格体检 + 修复**——3D 打印前（导出 STL 前）跑网格质量门 → `references/mesh-audit.md`：`fc_audit_mesh`（solid / 非流形 / 自交 → PASS/FAIL）+ `fc_mesh_repair`（补洞 / 去重 / 法线）。
- **Sketcher 约束草图**——画几何 + 加约束 + 全约束校验 → `references/sketch.md`：矩形 4 线 + 11 约束的完整配方、几何 / 约束写法、solve 码 / DoF / 冲突索引、set_datum 改值 + 面积断言、实测坑。
- **Spreadsheet 参数表**——改一张表驱动整个模型 → `references/spreadsheet.md`：create/set/bind 配方、alias + 公式、表达式绑定对象属性、改单元格重算、errors / Invalid 排错、实测坑。
- **PartDesign 特征树**——草图驱动的实体建模（Pad / Pocket / Fillet / Chamfer / Pattern 线性 + 圆周 / template 法兰盘·L 形支架）→ `references/partdesign.md`：Body + 草图 + 特征配方、模板参数与体积公式、Pocket 方向坑、Fillet/Chamfer 边引用、Pattern（linear / polar）、事务回滚、实测坑。
- **原生装配**——多零件关节约束 + 求解 + 驱动（曲柄滑块 / 四连杆 / 机构）→ `references/assembly.md`：create / add_part / ground / add_joint（显式 JCS）/ solve / drive / release / explode、solve 返回码、驱动符号约定、重开后 ViewObject.Proxy 损坏的 heal、实测坑。
- **TechDraw 工程图**——出 2D 工程图（PDF/SVG）+ 尺寸标注 → `references/techdraw.md`：fc_techdraw_export 建页 / 投影视图 / 标题栏回填 / page 复导出、fc_techdraw_dimension 的 7 种 type + 0 基 refs、自动定位、实测坑（doubleClicked + updateGui / 切回 3D / EditableTexts 只写不读）。
- **外壳生成**——板子尺寸 → 自动出盒 + 卡扣（rpi4b / rpi5 / zero2w 或自定义）→ `references/enclosure.md`：board 预设 / ports / closure snap·press / 五关判据（fit / holes / snap / audit / mesh）/ z 带避让 / 造型参数 / dry_run / 实测坑。
- **交付包**——体检通过后一次落盘制造文件与回执，再用只读校验确认 → `references/deliver.md`：`fc_deliver` 的 audit → 逐对象 mesh → step/stl 导出 → `<name>.manifest.json`（@2 / sha256）、失败短路码与保留现场、`cleanup_on_failure` 清理范围、`fc_deliver_verify` 的 strict 校验与失败分支、实测坑。
- **零件库**——浏览 / 插入标准件与自建件，`fc_parts_list` / `fc_part_insert` → `references/parts-library.md`：库目录与递归大写 `.FCStd` 语义、建库三条路（社区全量 / sparse / 自建）、库即代码构建器约定、实测坑（小写扩展名不列出 / headless 重 stdout 标记丢失）。

## 发布与部署（v3.0.0）

- **安装诊断**：`npm run setup:check`——10 项只读检查（Node / bundle / 版本一致性 / FreeCAD.exe / freecadcmd / Python / addon / RPC / exportsDir / git），每个 FAIL / WARN 带 `fix`；`--json` 机器可读；`DSH_*` 环境变量覆盖。不下载、不安装、不访问外网。
- **发布门禁**：`npm run release:check`（版本三处一致 → `docs:check` → unit / host / docs）；`scripts/pack-check.mjs` 是 npm pack 内容门。
- **发布**：GitHub Actions → Release → Run workflow（仅手动触发；`publish` 需 `npm-release` 环境人工审批）。升级 / 迁移 / 发布步骤见 `docs/MIGRATION.md`。
