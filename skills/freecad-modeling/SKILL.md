---
name: freecad-modeling
description: FreeCAD 参数化建模与交付流水线（dsh-freecad-plugin）——健康检查 → 任务卡 → mm 单位 → Part/PartDesign 建模 → 视口核对 → 几何体检 → GLB/STEP/STL 导出。做 3D 打印件、机械零件、参数化模型、尺寸核对、STEP/GLB 交付导出时用。
---

# FreeCAD 建模与交付（dsh-freecad-plugin）

用 8 个 `fc_*` 工具直接驱动本机 FreeCAD。铁律先说：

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

- `fc_rt_see`（view_name=Isometric/Front/Top…）：改一步看一眼。
- 尺寸核对别靠眼：`fc_rt_do` 里 print `obj.Shape.BoundBox` 与 `Volume`，和任务卡对数。

### 4. 体检

`fc_audit` → 看 verdict：solid-ok 才放行；shell/surface 说明只有面没有实体（布尔切穿了/薄壳），invalid 直接修。

### 5. 导出

`fc_export`：format 按用途选（step=工程 / glb=展示 / stl=打印）。
回执里有 path + md5——把 path 报给用户，md5 留作交付凭证。

### 6. 存盘

```python
doc.saveAs(r"C:\path\to\part.FCStd")   # fc_rt_do 里执行
```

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
| `fc_rt_see` | 视口截图回传 | 读 |
| `fc_audit` | 几何体检（verdict 三态） | 读 |
| `fc_export` | glb/step/stl 导出 + md5 回执 | 写 |
| `fc_rt_do_async` | 后台线程执行重活（写文档走 commit） | 写 |
| `fc_rt_job` | 异步任务状态轮询 | 读 |
