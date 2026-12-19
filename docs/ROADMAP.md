# dsh-freecad-plugin · 开发指南与路线图

面向**继续开发本插件的人**（包括 AI agent）。回答五个问题：大方向是什么、已经做了什么、接下来做什么、做的时候要注意什么、怎么开发测试。

相关文档分工：

- 用户向使用说明 → [`README.md`](../README.md)、[`docs/DETAIL.md`](DETAIL.md)
- 分阶段开发计划（v0.11 → v1.0） → [`docs/PLAN.md`](PLAN.md)
- 建模 / 交付 SOP → [`skills/freecad-modeling/SKILL.md`](../skills/freecad-modeling/SKILL.md)
- 逐版变更 → [`CHANGELOG.md`](../CHANGELOG.md)
- 测试覆盖追溯 → [`tests/BEHAVIOR_MATRIX.md`](../tests/BEHAVIOR_MATRIX.md)

---

## 一、项目定位与大方向

**一句话**：让 AI agent 直接驱动本机 FreeCAD，走通「参数化建模 → 核对 → 几何体检 → 仿真 → 3D/2D 工程交付」的完整闭环；体验对齐 `dsh-blender-plugin`。

**为什么是 FreeCAD**（差异化价值，也是路线图的依据）：

- 参数化 + 特征树（Part / PartDesign / Sketcher / Spreadsheet）——可复算。
- **FEM 仿真**（CalculiX，FreeCAD 自带 `ccx` / `gmsh`）——多数轻量 CAD 桥没有。
- **TechDraw 工程图**（PDF / SVG）——工程交付的 2D 一环。
- 零件库、Mesh 修复、CAM、Assembly、BIM——制造链路全。
- 开源免费、Python 脚本驱动、XML-RPC 可直连。

### 长远目标（North Star）

**让 AI 从一句需求出发，独立交付一个可制造、可复算的机械零件工程包。**

判据不是「工具能跑」，而是**端到端交付包能过**（v1.0 验收场景：法兰盘）：

1. **参数化建模**：Sketcher 约束草图 + PartDesign 特征（Pad / Pocket）或 Spreadsheet 参数表驱动；
   改一个参数 → 重算 → 体积 / bbox 断言一致（可复算）。
2. **质量门**：`fc_audit` solid-ok；网格体检（自交 / 非流形 / 薄壁）PASS。
3. **工程图**：`fc_techdraw_export` 产出带尺寸标注 + 标题栏的 PDF。
4. **制造文件**：STEP + DXF + STL 三件套，回执含 path / bytes / md5。
5. **一条 e2e 断言覆盖整个场景，全绿**；`BEHAVIOR_MATRIX` 无未覆盖工具。

**工程底线**（贯穿始终，不是一次性工作）：

- **结构化**：操作带事务回滚 / 有效性校验 / 受限模式策略，而不是裸脚本。
- **安全**：受限模式 + IP 过滤；写操作可追溯（快照 / 回滚 / 空间注释）。
- **质量门**：导出前体检、e2e 全绿、行为矩阵追溯。
- **打通制造**：2D 工程图、DXF、网格修复、FEM、CAM。

**里程碑阶梯**（按 §三 路线图的 ★ 优先级推进）：

TechDraw 尺寸标注 → DXF / 网格体检修复 → Sketcher / Spreadsheet / PartDesign →
Assembly → **v1.0 端到端交付包验收 + npm 发布**。

**非目标**：不做 FreeCAD 全 API 的机械封装（按场景挑工具）；不做没有真实场景的 BIM / CAM 深水；
不为「看起来全」堆工具。

**当前状态**：**v1.0.0** · 33 个工具 · **North Star 验收通过**——一条 e2e（法兰盘）跑通 5 条判据：参数化建模（Spreadsheet 驱动 PartDesign + 改参数重算体积断言）→ 质量门（fc_audit solid-ok + 网格体检 PASS）→ 工程图（TechDraw PDF + 尺寸标注 + 标题栏）→ 制造文件（STEP + DXF + STL 三件套）→ e2e 全绿 + BEHAVIOR_MATRIX 无未覆盖。闭环：3D（GLB / STEP / STL / 3MF）；2D（带标题栏 + 尺寸标注的 PDF / SVG 工程图；DXF）；网格体检 + 修复；Sketcher 约束草图；Spreadsheet 参数表；PartDesign 特征树；FEM；空间注释；工程加固（返回出口门 + daemon 看护 + 注册隔离）。

---

## 二、已完成（v0.1.0 → v1.0.0）

逐版细节见 [`CHANGELOG.md`](../CHANGELOG.md)，这里只列能力里程碑：

| 版本 | 里程碑 | 工具数 |
|---|---|---|
| v0.1.x | 6 个基础工具（健康 / 场景 / 执行 / 截图 / 体检 / 导出）+ 通道 + freecad-modeling skill | 6 |
| v0.2.0 | 后台异步执行（`fc_rt_do_async` / `fc_rt_job`）+ `commit(fn)` 线程安全写 | 8 |
| v0.3.0 | 结构化对象 CRUD（`fc_obj_*`）+ 选择读取 + 同步任务轮询 | 14 |
| v0.4.0 | 持久 daemon 通道 + 文档快照 / 回滚（`fc_snapshot` / `fc_restore`） | 16 |
| v0.5.0 | CalculiX FEM 求解（`fc_fem_run`） | 17 |
| v0.6.0 | daemon 并发 + `fc_health` 增强 + 截图帧去重 | 17 |
| v0.7.0 | 零件库（`fc_parts_list` / `fc_part_insert`）+ 文档重载 + 导出 3mf / STL 精度 | 20 |
| v0.8.0 | 空间注释 5 工具（`fc_comment_*`） | 25 |
| v0.9.0 | TechDraw 工程图导出（`fc_techdraw_export`）+ ISO 模板 + 标题栏自动回填 | 26 |
| v0.10.0 | 工程加固（返回出口门 + daemon 看护 + 注册隔离 + 测试接缝）+ skill 渐进披露 | 26 |
| v0.10.1 | 修复 TechDraw 导出 / reload 后 `fc_rt_see` 空回执：自动切回 3D 视图 + heal 重试 + 明确文案 | 26 |
| v0.11.0 | TechDraw 尺寸标注（`fc_techdraw_dimension`）+ `fc_techdraw_export` 的 `page` 复导出 | 27 |
| v0.12.0 | DXF 导出（`fc_export_dxf`）：对象 Shape 边 / TechDraw 视图 2D 可见边 → DXF（AC1014） | 28 |
| v0.13.0 | 网格体检 + 修复：`fc_audit_mesh`（solid / 非流形 / 自交 → PASS/FAIL）+ `fc_mesh_repair`（补洞 / 去重 / 法线 → 新 Mesh::Feature） | 30 |
| v0.14.0 | Sketcher 约束草图：`fc_sketch`（create / add 几何·约束 / set_datum / delete_constraint / status → solve 码 + DoF + FullyConstrained + 冲突·冗余索引 + 面积） | 31 |
| v0.15.0 | Spreadsheet 参数表：`fc_spreadsheet`（create / set cells+alias+公式 / status / bind 对象属性←表达式 / unbind → 每格值 + state + errors + 引用清单） | 32 |
| v0.16.0 | PartDesign 特征树：`fc_partdesign`（create_body / add_feature pad·pocket·fillet·chamfer·pattern / status → valid·solids·volume·area·bbox·tip·group；失败事务回滚无残留） | 33 |
| v1.0.0 | **端到端交付包验收**：法兰盘任务卡 → Spreadsheet 驱动 PartDesign 参数化建模 → 改参数重算体积断言 → fc_audit solid-ok + 网格体检 PASS → TechDraw PDF（尺寸标注 + 标题栏）→ STEP + DXF + STL 三件套 → 一条 e2e 全绿（段 12）。不新增工具。 | 33 |

**通道架构**（贯穿各版本）：

```
DSH host（Node，index.js）
  → lib/rpc.js（持久 daemon 优先，一次性 spawn 回退）
  → runtime/fc_rpc_daemon.py（行 JSON 协议，纯 stdlib xmlrpc）
  → XML-RPC 127.0.0.1:9875
  → FreeCADMCP addon（FreeCAD 26.x 内，GUI 线程分发）
```

**33 个工具**（按读 / 写）：

- **只读（11）**：`fc_health` · `fc_scene_info` · `fc_rt_see` · `fc_audit` · `fc_audit_mesh` · `fc_obj_get` · `fc_selection` · `fc_task_status` · `fc_rt_job` · `fc_parts_list` · `fc_comment_list`
- **写（22）**：`fc_rt_do` · `fc_rt_do_async` · `fc_obj_create` · `fc_obj_edit` · `fc_obj_delete` · `fc_export` · `fc_snapshot` · `fc_restore` · `fc_fem_run` · `fc_part_insert` · `fc_reload_document` · `fc_comment_create` · `fc_comment_update` · `fc_comment_delete` · `fc_comment_confirm` · `fc_techdraw_export` · `fc_techdraw_dimension` · `fc_export_dxf` · `fc_mesh_repair` · `fc_sketch` · `fc_spreadsheet` · `fc_partdesign`

---

## 三、路线图（接下来做什么）

> 分阶段执行计划（交付物 / 验收判据 / 规模 / 依赖）见 [`PLAN.md`](PLAN.md)。

按「价值 / 可行性」排序，★★★ 最该先做。可行性依据是 FreeCAD 26.3 实装的工作台（`Assembly` `BIM` `CAM` `Sketcher` `Spreadsheet` `PartDesign` `Mesh` `MeshPart` `TechDraw` `FEM` …，见安装目录 `Mod\`）。

> v0.11.0 已完成 **TechDraw 尺寸标注**（`fc_techdraw_dimension`）；v0.12.0 已完成 **DXF 导出**（`fc_export_dxf`，走 `Import.writeDXFShape`）；v0.13.0 已完成 **网格体检 + 修复**（`fc_audit_mesh` / `fc_mesh_repair`）；v0.14.0 已完成 **Sketcher 约束草图**（`fc_sketch`）；v0.15.0 已完成 **Spreadsheet 参数表**（`fc_spreadsheet`）；v0.16.0 已完成 **PartDesign 特征树**（`fc_partdesign`）。已从下面列表移入 §二。

### ★★★ 交付闭环补强（已完成）

- v0.11.0 尺寸标注 · v0.12.0 DXF · v0.13.0 网格体检 + 修复 · v0.14.0 Sketcher 约束草图 · v0.15.0 Spreadsheet 参数表 · v0.16.0 PartDesign 特征树 —— 六项均已完成，见 §二。

### ★★ 参数化建模入口（让 AI 建复杂模型，不只素几何）

（v0.16.0 已完成 PartDesign 特征树 `fc_partdesign`——见 §二。参数化建模入口的三件套 Sketcher / Spreadsheet / PartDesign 已齐。）

### ★ 装配与制造 / 仿真扩展

1. **Assembly 装配**——26.3 有 Assembly 工作台（关节 / 配合）；多零件装配是机械核心场景。
2. **CAM / Path 加工**——G-code 生成（制造闭环），依赖后置处理器配置，受众较窄。
3. **FEM 扩展**——现在只有 CalculiX **静态结构**（`fem_executor.py` 强制 `SolverCcxTools`）。热分析 / 模态 / 非线性要别的求解器路径，需改 addon，不是插件单方能补。

### 工程效率（按需）

4. **事务模板**——常用零件（法兰 / 支架 / 外壳）一键起步。
5. **配置 schema 校验**——需 contract 层。

> 路线是活的：做完一项就回来更新这里（把「接下来」挪进「已完成」），并同步 `CHANGELOG.md` 与 `docs/DETAIL.md` 的路线图段。

---

## 四、开发注意事项（踩过的坑，别重踩）

实测攒出来的，改代码 / 加功能前必读。详细 SOP 见 [`SKILL.md`](../skills/freecad-modeling/SKILL.md)。

**单位与线程**

- **FreeCAD 内部单位永远是 mm**——API（`Part.makeBox` 等）一律毫米，别被文档单位显示骗了；用户说 cm 就 ×10。
- **`execute_code` 同步占 GUI 线程**——会卡 FreeCAD 界面，是正常现象。重活（大布尔 / 放样 / 大装配）拆小步、显式给 `timeout`，或走 `fc_rt_do_async`（后台线程）。
- **超时别盲目重试**——`fc_rt_do` 超时回执带 `task_id` + `mutation=still_running`（任务其实还在跑）。先 `fc_health` 看 `quiescent`，别重发堆积任务卡死 GUI。

**异步写的唯一正确姿势**

- 后台线程**不得直接碰文档 / 视图**——赋 `obj.Shape`、`doc.recompute()`、`addObject`、`save`、`ViewObject` 都会与 GUI 线程竞争。写文档唯一正确方式是注入的 `commit(fn)`（`fn` 跑在 GUI 线程）。违反会卡死 FreeCAD、RPC 随之失联。

**TechDraw 三坑**（v0.9.0 实测）

- 导出前必须在 GUI 里打开页（`ViewObject.doubleClicked()`）+ `Gui.updateGui()` 刷场景——否则 **PDF 报 `OSError Access violation`、SVG 的 `DrawingContent` 为空**。
- 视图 `X` / `Y` 要在 `addView` **之后**设——否则所有视图叠在页面中心。
- 标题栏 `EditableTexts` **读取**报 `UnicodeError UTF8 conversion failure`（这批 ISO 模板的坑），但**赋值可用**——直接赋 FC-Title / FC-Date / FC-SC，不读。
- **导出后活动子窗口停在图纸页**（`TechDrawGui::MDIViewPage`，无 `saveImage`）→ `fc_rt_see` 空回执。
  v0.10.1 已修：导出 / reload 后 `FreeCADGui.activateView("Gui::View3DInventor", False)` 切回 3D；
  `fc_rt_see` 空回执时也会自动 heal 重试一次。reload 同样会恢复上次的活动页（同源问题）。

**DXF 导出（v0.12.0 spike 结论，FreeCAD 26.3 实测）**

- `TechDrawGui` **没有** DXF 导出（只有 `exportPageAsPdf` / `exportPageAsSvg`）。
- `Import.export(objs, "x.dxf")` → `FileNotFoundError`（走外部转换器，不可用）。
- 可用：`Import.writeDXFShape(shapes, path, 14, usePolyline)` → AC1014 DXF；**只接受位置参数**（关键字 `usePolyline=` 会 `TypeError: takes no keyword arguments`）。
  3D：传对象的 Shape；2D：传 TechDraw 视图的 `getVisibleEdges()`（页面需在 GUI 打开）。`Import.writeDXFObject(objs, path)` 也可用。
- `usePolyline=True` 时连续边写 LWPOLYLINE，默认 LINE。

**网格体检（v0.13.0，FreeCAD 26.3 实测）**

- `MeshPart.meshFromShape(Shape=…, LinearDeflection=0.1, AngularDeflection=0.5, Relative=False)` 返回 `Mesh.MeshObject`。
- 检查：`isSolid()`（watertight）/ `hasNonManifolds()` / `hasSelfIntersections()` / `hasInvalidPoints()` / `hasCorruptedFacets()` / `hasInvalidNeighbourhood()` / `hasNonUniformOrientedFacets()` / `countComponents()`；计数 `CountFacets` / `CountPoints` / `CountEdges`；`Volume` / `Area`。
- 坏网格复现：`mesh.removeFacets([0])` → `isSolid()` False、facets 11；`fillupHoles(1000, 0)` → 12 面、isSolid True。
- `Mesh::Feature` 只有 `.Mesh`（没有 `.Shape`）；Part 对象有 `.Shape`。读 STL：`Mesh.Mesh(path)`。
- 薄壁没有可靠的自动检测：`avg_wall_mm = 2V/A` 只是启发式（仅供参考，不进 verdict）。

**Sketcher 约束草图（v0.14.0，FreeCAD 26.3 实测）**

- 建草图：`doc.addObject("Sketcher::SketchObject", name)` → `sk.addGeometry(Part.LineSegment(...), False)`（第二参 = construction）。
  几何可用：`Part.LineSegment` / `Part.Circle` / `Part.ArcOfCircle(Part.Circle(center, normal, r), a1, a2)`（弧度）/ `Part.Point`。
- 约束：`sk.addConstraint(Sketcher.Constraint("Coincident", 0, 2, 1, 1))`（角点）；`Horizontal`/`Vertical` 传几何索引；
  `DistanceX(geo, pos, value)` / `DistanceY(geo, pos, value)` 是「点的坐标」型尺寸（0 基几何索引，pos 1=起点 2=终点）；
  原点 = `Coincident(geo, pos, -1, 1)`。`sk.addConstraint(list)` 也收数组；`sk.renameConstraint(i, name)` 命名后可 `setDatum(name, value)`。
- **`sk.solve()` 的返回值不是 DoF**：0 成功 / -1 求解错误 / -2 冗余 / -3 冲突 / -4 过约束 / -5 畸形（文档顺序）。
  DoF 读 `sk.DoF`，全约束 = `sk.FullyConstrained`（= solve 0 且 DoF 0）。**删约束后 DoF 可能是 stale，要先 `solve()` 再读**。
- **`sk.ConflictingConstraints` / `RedundantConstraints` 是 1 基索引**（实测：冲突时返回 [10,12]，实际 0 基是 #9/#11；
  删 0 基 #11 即恢复 solve 0）→ 插件回执已 `-1` 转成 0 基，与 constraints 清单对齐。
- **`sk.Shape` 是 Wire 不是 Face** → `Shape.Area == 0`；面积要 `Part.Face(wire).Area`（对每条闭合 wire 求和）。
  `addGeometry`/`addConstraint` 之后要 `doc.recompute()` 才拿到 `Shape`（否则 isNull）。
- 空草图：solve 0 / DoF 0 / FullyConstrained True（回执单独标「空草图」）。
- `setDatum(index, value)` 接受索引或名字；float 线性尺寸按 mm、角度按 rad；也可传 `App.Units.Quantity("30 mm")` / `"45 deg"`。

**PartDesign 特征树（v0.16.0，FreeCAD 26.3 实测）**

- 建 Body：`doc.addObject("PartDesign::Body", name)` → `body.addObject(sketch)` → `PartDesign::Pad`（`Profile` + `Length`）；
  `body.Tip` 跟随最后一个特征，`body.Group` 是特征链。空 Body 的 `Shape.isNull()` 为 True（回执标「空 Body」，不是错误）。
- **Pocket 方向**：XY（底面）草图 + 材料在上方 → 要 `Reversed=True` 才切进材料（ThroughAll 否则切空气 / 切离材料，体积不变或切穿）。
- **Fillet / Chamfer**：`Base = (feature, ["Edge1", …])` 或 `UseAllEdges = True`（不给 base）；边名在**上一个特征**的 Shape 上。
- **LinearPattern**：`Originals = [features]`、`Direction = (axisObj, [""])`、`Length` = 间距、`Occurrences`。
  阵列的副本落在实体外时是 no-op（valid、体积不变）——预期行为，不是 bug。
- **事务回滚**：`doc.openTransaction()` → 建特征 → 失败 `doc.abortTransaction()` + `doc.recompute()`；
  失败特征对象被移除、体积 / Tip 不变。前置检查失败（profile 不存在 / 参数缺）在开事务**之前**抛。
- **空 Shape 的 BoundBox 是 ±Infinity** → JSON 不接受，回执折成 `null`。
- **宿主把 `json` 型数组参数（`originals` / `base`）传成 JSON 字符串**（不是真数组）→ `index.js` 先折成数组再给脚本
  （否则 `json.loads` 双重编码成字符串）。

**命名与状态**

- **`_EXEC_NAMESPACE` 持久**——所有 `fc_rt_do` / `fc_rt_do_async` 共享同一模块级命名空间，变量跨调用存活。别用短名字（`doc` / `shape`）覆盖别的任务的变量。
- **文档名净化**——`newDocument("My Doc")` 实际叫 `My_Doc`；重名自动加后缀。一切后续调用用回执里的**实际名**。
- **`rollback` 的边界**——`fc_rt_do rollback=true` 只恢复 undo 可记录的改动；Boolean / 删面这类**拓扑改动回不去**。risky 操作前先 `fc_rt_see` 截图存证 / `fc_snapshot`。

**环境与打包**

- **addon 装在版本化配置目录** `%APPDATA%\FreeCAD\v26-3\Mod\FreeCADMCP`——根目录 `FreeCAD\Mod` 不会被扫描（踩过的坑）。
- **`fc_rt_see` 需可见视口**——FreeCAD 最小化 / 无显示时截图返回空，这是 addon 行为不是 bug。
- **npm `files[]` 存在时不读 `.gitignore`**——打包白名单要显式写（`!**/*.pyc` + `!**/__pycache__/**`），别指望 `.gitignore`。
- **FEM `ConstraintForce` 三件套缺一不可**——`Force`（带单位）+ `References`（施力面）+ `Direction`（方向参考）。缺 References 前置检查报 "has empty references"。

---

## 五、开发与测试流程

**改代码后必须重载**（bundle 是 `link:` 源，宿主进程不会自动热加载）：

```
plugin_manager action=remove_bundle  target=dsh-freecad-plugin
plugin_manager action=install_bundle target=<本目录绝对路径>
```

`application: applied` = 生效，无需重启 DSH。

**两套互补测试**（任何断言失败 `exit 1`，绿灯 = 全链路绿）：

- `tests/unit.mjs`——**纯函数层**（无需 FreeCAD，秒级）：`lib/scripts.js` 各脚本生成器的字符串正确性 + skill frontmatter 解析。
- `tests/e2e.mjs`——**通道 + 脚本层**（需 FreeCAD + addon RPC，约 2–4 分钟含 FEM 求解）：建模 / 体检 / 四格式导出 / 异步 / 结构化对象 / FEM / 快照-恢复 / 零件库 / 重载 / 注释 / TechDraw / DXF / 网格体检修复 / 草图的端到端行为。

**跑法**（本机无 node on PATH，用 DSH 捆绑 node）：

```powershell
$node = "C:\Users\wy\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\node\bin\node.exe"
$base = "<本目录绝对路径>"
& $node "$base\tests\unit.mjs"   # 纯函数单测
& $node "$base\tests\e2e.mjs"    # 端到端联调（需 FreeCAD 启动）
```

**加新工具的套路**（对齐现有 33 个）：

1. 脚本生成器进 `lib/scripts.js`（结果用 `FC_XXX_JSON` / `FC_XXX_ERR` 标记行回传）。
2. 工具注册进 `index.js`（`defineTool` + `output.render` + 超时表 `T`）。
3. e2e 加一段断言；`tests/BEHAVIOR_MATRIX.md` 加一行追溯。
4. 同步 `README.md` / `docs/DETAIL.md` / `CHANGELOG.md` / `locale/zh+en.json` / `SKILL.md` 的工具数与清单。

**工程纪律**（借鉴 [mattpocock/skills](https://github.com/mattpocock/skills)，在本插件实测有效）：

- **TDD 接缝**（加新工具 / 修 bug）：先在工具接缝（e2e 的断言段）写一条**会红的** e2e → 再写 `lib/scripts.js` 脚本 → 变绿。一次一个垂直切片，别先写全测试再批量实现；期望值要来自独立真源（已知正确的字面量 / 规格），别让断言用和代码相同的方式重算（同义反复测试）。
- **调试环**（遇到 FreeCAD 坑 / 回归）：先建一个**能变红的紧反馈环**（一条命令：一段 e2e、或一次 `fc_rt_do` 调用，断言到具体症状）——**环没红之前不提假设**。红了再最小化到最小复现；列 3–5 个可证伪假设并排序；一次只改一个变量；调试日志打 `[DEBUG-xxx]` 标签便于 grep 清理；修复前先用回归测试锁住。TechDraw 三坑就是这样挖出来的。
- **双轴评审**（push / 发布前）：并行开两个子代理审 fixed point 以来的 diff——一轴 **Standards**（仓库规范 + Fowler 异味基线），一轴 **Spec**（是否忠实于 ROADMAP / issue 的意图）。两轴分开报，不混排（一轴过不代表另一轴过）。

**前置条件**（e2e 需要）：FreeCAD 26.x 启动 + FreeCADMCP addon RPC 在 9875（`auto_start_rpc`）+ Python 3.10+。`fc_health` 一次定位是哪层断了。

---

*最后更新：2026-12-19 · v1.0.0 · 33 工具*
