# dsh-freecad-plugin

[English](README.en.md) · 中文

**当前版本：v2.10.0**（37 个工具 · 13 读 + 24 写）

**让 AI 直接操作你电脑上的 FreeCAD，把一句话需求变成可制造、可复算的机械零件工程包。**

不是「AI 写代码、你去运行」的桥接器——AI 自己画草图、加约束、拉伸挖孔、改参数重算、
体检模型、导出加工文件，全程闭环，干砸了能回滚。

```
你说：「做一个 Ø80×10 的法兰盘，中心 Ø20 通孔，4 个 Ø6 螺栓孔分布圆 Ø60。」

AI 依次调用：
  fc_spreadsheet   建参数表（outer_d=80 / thickness=10 / bore_d=20 / pcd=60 / bolt_d=6）
  fc_sketch        画外圆草图（半径绑到 outer_d/2）
  fc_partdesign    Pad 拉伸 10mm → 挖 Ø20 通孔 → 挖 Ø6 螺栓孔
  fc_partdesign    圆周阵列 ×4（pattern_kind=polar → PartDesign::PolarPattern）
  fc_spreadsheet   改 outer_d 80→100 → 重算 → 体积从 45993 变 74267 mm³（参数联动验证）
  fc_audit         solid-ok（是实心实体）
  fc_audit_mesh    PASS（水密、无自交、无非 manifold）
  fc_export        STEP + STL

你拿到：STEP（工程交换）+ STL（3D 打印），每个文件带 path / bytes / md5 校验码。
```

这条链路不是演示脚本——它是 `tests/e2e.mjs` 里一条真实的端到端测试（段 12），
每次发版都跑，全绿才算过。体积断言精确到解析值小数点后两位（π·(R²−r²)·t）。

多零件机构也一样——用 `fc_assembly` 走 FreeCAD 自带 Assembly 工作台（Ondsel 求解器），
关节约束 + 求解 + 驱动，不是手工摆位：

```
你说：「装一个曲柄滑块机构：底板、曲柄、连杆、滑块，铰链处转动副，滑块走滑轨。」

AI 依次调用：
  fc_rt_do         建 4 个零件形状（底板 / 曲柄 / 连杆 / 滑块，带铰链孔）
  fc_assembly      create     → 新建 Assembly + JointGroup
  fc_assembly      add_part ×4 → 把零件移入装配
  fc_assembly      ground     → 固定底板（不固定的话 solve 返回 0 但机构不会动）
  fc_assembly      add_joint ×4 → J1..J3 转动副（铰链）+ J4 滑动副（滑轨），显式给 JCS
  fc_assembly      solve      → 返回码 0，求解器把零件拉到装配位
  fc_assembly      drive      → 驱动 J1 到 60° → 曲柄 yaw 60°、滑块销 x=186.9151（解析式对得上）
  fc_assembly      explode / resume → 爆炸图 → 再 solve 自动装回

你拿到：带关节的装配文档（.FCStd）+ STEP（4 solids，回读校验通过）。
```

这条装配链路也是真测试——`tests/e2e-assembly.mjs` 从零装配曲柄滑块并断言 drive 后的解析值，
任何一条断了都不放行。

---

## 它能帮你做什么

按你想干的事分组，不是按工具名堆砌：

| 你想… | 用这些 |
|---|---|
| **看 FreeCAD 现在什么状态** | `fc_health`（连通性自检）· `fc_scene_info`（开了哪些文档）· `fc_obj_get`（某零件的尺寸）· `fc_selection`（你选中了什么）· `fc_rt_see`（截图看画成什么样） |
| **FreeCAD 没开 / 想让它起来** | `fc_launch`：诊断 RPC 通不通 + FreeCAD.exe 探测；显式 `launch=true` 代为拉起 GUI |
| **画约束草图**（参数化设计的地基） | `fc_sketch`：画几何 + 加约束 + 解算，回执告诉你 DoF / 是否全约束 / 哪几条约束冲突 |
| **建参数表，改一个数驱动整个模型** | `fc_spreadsheet`：cells + alias + 公式，把对象属性绑到表里的别名 |
| **实体建模**（拉伸 / 挖孔 / 圆角 / 倒角 / 线性 + 圆周阵列） | `fc_partdesign`：Pad / Pocket / Fillet / Chamfer / Pattern（linear + polar），失败自动事务回滚不留垃圾 |
| **多零件装配 / 机构驱动**（关节约束 + 求解） | `fc_assembly`：create → add_part → ground → add_joint（显式 JCS）→ solve / drive / release；支持 Fixed / Revolute / Slider 等 9 种关节（Parallel 为 experimental，见 LIMITATIONS） |
| **直接跑 Python**（专用工具覆盖不到的） | `fc_rt_do`（同步）· `fc_rt_do_async`（重活走后台，界面不卡） |
| **批处理 / CI / 没有桌面会话** | `fc_headless`：spawn 独立 freecadcmd 进程跑脚本——无 GUI、无视口、不占 GUI 线程；截图 / 选择仍 GUI-only（通道分开，见 LIMITATIONS） |
| **改单个对象** | `fc_obj_create` / `fc_obj_edit` / `fc_obj_delete`（带事务回滚 + 有效性校验） |
| **检查模型能不能用** | `fc_audit`（BRep 体检：solid-ok / shell / invalid）· `fc_audit_mesh`（网格体检：水密 / 自交 / 非 manifold → PASS/FAIL）· `fc_mesh_repair`（修） |
| **出制造文件** | `fc_export`（STEP/STL/GLB/3MF/IGES/BREP，STL 精度可调） |
| **仿真**（受力会断吗） | `fc_fem_run`（CalculiX 静态结构，FreeCAD 自带求解器） |
| **在模型上留便签**（干涉标记 / 待修项） | `fc_comment_*`：3D 标记 + 生命周期（待处理→已提方案→已解决），**最终确认解决留给你点** |
| **改崩了能回退** | `fc_snapshot`（存档）· `fc_restore`（读档） |

> **安全边界**：`fc_rt_do` / `fc_rt_do_async` 在 FreeCAD 进程内执行**任意 Python**（权限 = 当前用户权限），
> **不是沙箱**；addon XML-RPC（默认 `127.0.0.1:9875`）无认证，`rpcHost` 配成非 loopback 时插件会警告。
> 只应交给可信的 agent / 用户。

---

## 快速上手（3 步）

**1. 装 FreeCAD + addon**

- FreeCAD 26.x 已安装并启动。
- FreeCADMCP addon 装入**版本化**配置目录：`%APPDATA%\FreeCAD\v26-3\Mod\FreeCADMCP`
  （装到根目录 `FreeCAD\Mod` 不会被扫描——踩过的坑）。
- `%APPDATA%\FreeCAD\v26-3\freecad_mcp_settings.json` 里设 `auto_start_rpc: true`。
- 系统里有 Python 3.10+。

> FEM 用的 CalculiX（`ccx.exe`）和 Gmsh（`gmsh.exe`）是 FreeCAD 自带二进制，不用另装。

**2. 装本插件**

```
plugin_manager action=install_bundle target=<本目录绝对路径>
```

（pnpm link 进 profile；改文件后 `remove_bundle` + `install_bundle` 重载。）

**3. 说第一句话**

```
fc_health          # 先自检：RPC 通不通、addon 在不在、Python 找没找到
fc_scene_info      # 看现在开着什么文档
```

之后直接说需求就行。AI 会靠随包的 `freecad-modeling` skill 知道这 37 个工具怎么用、
按什么顺序用、哪里有哪些坑（见下节）。

---

## AI 是怎么学会用这 37 个工具的

插件随包一个 skill：**`freecad-modeling`**。它不是把 37 个工具的说明书全塞给 AI
（那样上下文会爆），而是**渐进披露**：

- **SKILL.md**（常驻）：四条铁律 + 完整流水线 SOP（健康检查 → 任务卡 → mm 单位 →
  建模 → 视口核对 → 体检 → FEM → 导出）+ 工具速查表。
- **references/**（10 份，走到对应分支才读）：
`sketch.md`（约束草图配方）· `spreadsheet.md`（参数表）· `partdesign.md`（特征树）· `assembly.md`（原生装配）·
`fem-simulation.md`（FEM 完整配方）·
  `mesh-audit.md`（网格体检修复）· `spatial-comments.md`（注释生命周期）·
  `async-execution.md`（后台执行契约）· `headless.md`（无头通道契约与探针结论）·
  `techdraw.md`（TechDraw 工程图 + 尺寸标注配方）。

每份 reference 都带**实测坑**——都是真踩出来的，比如：

- `solve()` 返回 0 是「成功」，**不是**「0 个自由度」（DoF 要读 `sk.DoF`）
- 冲突约束的索引是 **1 基**的（插件回执已转成 0 基，跟清单对齐）
- 草图的 Shape 是线框不是面 → `Shape.Area == 0`，面积得 `Part.Face(wire).Area`
- Pocket 草图在底面、材料在上方时要 `Reversed=True`，否则切的是空气
- 空模型的包围盒是 `±Infinity`，JSON 装不下 → 折成 `null`

这些坑写在 `docs/ROADMAP.md` §四，改代码前必读。

---

## 质量与测试（这是它比同类方案可靠的地方）

**四层验证，任何一条断了都不放行：**

| 层 | 文件 | 验证什么 | 要开 FreeCAD？ |
|---|---|---|---|
| 纯函数 | `tests/unit.mjs` | **180 条断言**：脚本生成字符串的正确性（pyLit / 分支 / 精度 / 标记行）+ skill 解析 + 出口消毒门 + 统一回执信封分类 + 生成脚本 py_compile 语法门 + fc_launch 支撑层（探端口 / exe 探测 / 回执格式化）+ 导出回读 / dry_run / 测量 / 能力矩阵 + daemon 看护（busy 跳过 / 不误杀）+ fc_measure timeout 预算 + **fc_assembly**（JCS / 驱动 / heal / 回执 / 新码）+ **fc_enclosure**（预设 / z 带 / 判据 / v2.6.0 接口独立开窗 / 外圆角 / 接缝倒角 / 双卡扣 / 指槽）+ v2.6.1 质量门 / 轴量测 / 事务 / 探测纠偏 + v2.7.0 host 参数校验 / timeout 预算 / still_running / UTF-8 增量解码 + v2.8.0 PolarPattern / IGES·BREP 导出分支 + v2.9.0 **headless 通道**（标记解析 / base64 内嵌往返 / 候选优先级 / 缓存 / 假 spawn 三路径）+ v2.10.0 **TechDraw**（建页 / 视图 / 导出 / 切回 3D / 尺寸标注脚本） | 否，秒级 |
| 工具面 / 文档 | `tests/host.mjs` + `tests/docs.mjs` | **37 + 17 条断言**：37 个工具注册契约 / 参数校验 / 超时预算 / fc_headless 回执折算 / TechDraw 回执解析；README / SKILL / locale / package / 矩阵与工具面一致；VERSION / market-entry.json 当前状态 | 否，秒级 |
| 端到端 | `tests/e2e.mjs` | **全流程**真连 FreeCAD 跑：建模 / 体检 / 六格式导出（含回读校验）/ 测量 / 异步 / 对象 CRUD / FEM / 快照恢复 / 注释 / 网格 / 草图 / 参数表 / 特征树 / pattern+chamfer / **TechDraw 工程图（PDF/SVG + 尺寸标注 + 复导出）** / **法兰盘整包验收（走工具层）** / **装配 e2e（`tests/e2e-assembly.mjs`：create → ground → add_joint → drive → release → explode → resume）** / **无头 e2e（`tests/e2e-headless.mjs`：freecadcmd 子进程七段，全程不需要 GUI）** | 是，2–4 分钟（无头段除外） |
| 行为矩阵 | `tests/BEHAVIOR_MATRIX.md` | 一张表追溯「每个工具 → 底层方法 → 哪些测试覆盖」，**不允许有没覆盖的工具** | — |

**几个工程上的讲究：**

- **统一回执信封（ok / code / error.code）**：每个工具的 `execute` 返回值都有 `ok`（这次调用是否成功）
  和 `code`（稳定的大写蛇形结果码，如 `INVALID_ARGS` / `RPC_UNREACHABLE` / `AUDIT_FAIL`）；
  失败时带 `error: { code, message, details? }`（details 里有 `task_id` / `solve` / `dof` / `mutation_outcome`）。
  `text` 原样保留，`output.render` 会在模型可见文本末尾追加一行 `envelope: ok=… · code=…`——
  **提示词按 code 分支，不用匹配中文文本**。码表在 `lib/envelope.js` 的 `CODES`（成功子状态码如
  `AUDIT_PASS` / `AUDIT_WARN` / `MESH_PASS` / `SKETCH_UNDERCONSTRAINED` / `LAUNCH_READY`）。
  查询类工具报告「被查的东西失败了」时 `ok` 仍为 true（查询成功），结论看 `code` / `text`。
- **出口消毒门**：AI 拿到的回执如果含 `NaN` / `Infinity` / `undefined`，整条通信链路会崩。
  插件在出口统一折成安全值并标注「已消毒」——一个字段写错，不该让整条通道不可用。
- **超时 ≠ 失败**：FreeCAD 运算在 GUI 线程跑、会卡界面（正常）。超时回执明确告诉你
  「任务还在跑，别重发」，避免连发几次把 FreeCAD 卡死。
- **后台线程不碰文档**：重活走 `fc_rt_do_async`，但后台线程直接改文档会跟界面线程打架、
  卡死 FreeCAD。所有写操作必须经 `commit(fn)` 排队到主线程——这条契约写进了代码和文档。
- **事务回滚**：`fc_partdesign` 的每个特征、`fc_obj_*` 的每次改动都包在事务里，
  失败自动 `abortTransaction`，不留半成品垃圾。
- **导出回读校验**：`fc_export` 写完后重开文件（STEP / IGES / BREP 走 `Part.read`，STL/3MF 走 `Mesh.Mesh`，GLB 用临时文档 `Import.insert`），
  报 `exists / bytes / valid / solids / faces / volume / bbox`，并与导出前源对象的体积 / 包围盒比对；
  失败返回 `ok=false` + `EXPORT_VERIFY_FAILED`。`verify=false` 可跳过，但交付默认必须过。
- **能力矩阵**：`fc_health` 不只报 RPC 通不通，还按 `ok / degraded / unavailable / unknown` 报
  rpc / gui_dispatch / sync_exec / async_jobs / viewport / fem / parts / launch / export / access 和每个工具的状态；
  缺失时给 detail + fix，显式说明不支持，而不是跑到一半才失败。
- **dry_run 预检**：`fc_sketch` / `fc_spreadsheet` / `fc_partdesign` / `fc_assembly` 的写 action 可传 `dry_run=true`：
  在文档的临时副本上真实执行并校验，原文档不动；回执标 `dry_run: true · 已回滚`。
- **测量 / 干涉检查**：`fc_measure` 支持 `distance`（对象或 Face/Edge/Vertex 最短距离）、`angle`（边/面夹角）、
  `diameter`（圆边 / 圆弧 / 圆柱面）、`interference`（a+b 或 objects 两两重叠体积）；干涉命中返回 `INTERFERENCE_FOUND`。
  `timeout` 参数（秒）默认 300、上限 1800——45 对齿轮干涉实测 121s，默认 90s 的 addon 超时会截断回执。

---

## 工具一览（37 个 = 13 读 + 24 写）

### 诊断 / 只读（13）

| 工具 | 说明 |
|---|---|
| `fc_health` | RPC 可达性、addon/协议版本、daemon 状态、FEM 工具链、零件库、Python 路径、无头通道（freecadcmd 探测）+ **能力矩阵**（每类能力 / 每工具 ok / degraded / unavailable / unknown，缺失给 detail + fix） |
| `fc_launch` | 诊断 FreeCAD 开没开 / addon RPC 通不通 + FreeCAD.exe 探测；显式 `launch=true` 代为拉起 GUI（进程不受插件管理） |
| `fc_scene_info` | 打开的文档 + 每文档对象数量 / 类型分布 / 前 15 个名字 |
| `fc_rt_see` | 活动视口截图（标准视角 / 对焦对象）→ 图像附件；帧去重 |
| `fc_audit` | 带 Shape 对象体检：valid / 实体 / 体积 / 面积 / 包围盒 / 面数 → solid-ok / shell / invalid |
| `fc_audit_mesh` | 网格体检（3D 打印前质量门）：水密 / 非 manifold / 自交 / 非法点 / 朝向 → PASS / FAIL |
| `fc_measure` | 测量 / 干涉检查：`distance`（对象或 Face/Edge/Vertex 最短距离）· `angle`（边/面夹角 + 锐角）· `diameter`（圆边/圆弧/圆柱面）· `interference`（a+b 或 objects 两两查重叠体积）；`timeout`（秒，默认 300，上限 1800） |
| `fc_obj_get` | 对象完整序列化（全属性 / Placement / Shape / ViewObject） |
| `fc_selection` | 读你在 GUI 里的选择锚点（对象 + 子元素 + 拾取点） |
| `fc_task_status` | 同步 GUI 任务轮询（`fc_rt_do` 超时后按 task_id 取最终结果） |
| `fc_rt_job` | 异步任务状态（running / done / failed + traceback） |
| `fc_parts_list` | 零件库 .FCStd 列表 |
| `fc_comment_list` | 列空间注释（默认不含已解决） |

### 执行 / 写入（24）

| 工具 | 说明 |
|---|---|
| `fc_rt_do` | GUI 线程执行 Python（print 回传；可选 timeout / rollback） |
| `fc_rt_do_async` | 后台线程执行重活（立即返回 job_id；写文档走 `commit(fn)`） |
| `fc_obj_create` / `fc_obj_edit` / `fc_obj_delete` | 结构化建 / 改 / 删对象（事务回滚 + 有效性校验 + 受限模式策略） |
| `fc_export` | glb / step / stl / 3mf / iges / brep 导出（STL 精度可调），回执含 path + bytes + md5；**默认重开文件回读校验**（exists / valid / solids / volume / bbox 与源比对；step / brep 严格体积，iges 曲面制豁免实体体积；失败 `EXPORT_VERIFY_FAILED`） |
| `fc_snapshot` / `fc_restore` | 文档备份点 / 回滚（saveCopy + open） |
| `fc_fem_run` | CalculiX FEM 求解（vonMises / 位移摘要） |
| `fc_part_insert` | 从零件库插入零件 |
| `fc_reload_document` | 重开文档拾取外部改动 |
| `fc_comment_create` / `update` / `delete` / `confirm` | 空间注释：3D 标记 + sidecar 持久化；open → proposed → resolved |
| `fc_mesh_repair` | 网格修复（补洞 / 去重 / 法线 → 新 Mesh::Feature） |
| `fc_sketch` | Sketcher 约束草图：create / add（几何 + 约束）/ set_datum / delete_constraint / status → solve 码 + DoF + 全约束校验 + 面积；`dry_run=true` 预检后回滚 |
| `fc_spreadsheet` | 参数表：create / set（cells + alias + 公式）/ status / bind（对象属性 ← 表达式）/ unbind；`dry_run=true` 预检后回滚 |
| `fc_partdesign` | 特征树：create_body / add_feature（pad / pocket / fillet / chamfer / pattern）/ status；pattern 支持 `pattern_kind=linear`（间距阵列）与 `pattern_kind=polar`（PolarPattern 圆周阵列：angle 总角度默认 360 + occurrences）；失败事务回滚；`dry_run=true` 预检后回滚 |
| `fc_assembly` | 原生装配 Assembly：create / add_part（移入或 App::Link）/ ground / add_joint（Fixed·Revolute·Cylindrical·Slider·Ball·Distance·Parallel·Perpendicular·Angle，显式 JCS：point + Z 轴 + 可选 x_axis）/ solve / status / drive（Revolute 角度 deg · Slider 距离 mm）/ release / suppress / delete / explode / resume → solve 返回码 + components + joints；重开后自动 heal 损坏的关节 ViewObject.Proxy；Parallel 为 experimental（初始位形敏感）、Perpendicular 不能处理两 JCS 平行的初始位形（见 LIMITATIONS）；`dry_run=true` 预检后回滚 |
| `fc_enclosure` | 外壳生成 · 契约 op：板子尺寸 → 自动出盒 + 卡扣，一次调用自带五关验收判据（fit 板装得进 / holes 实测孔距 / snap 抬盖测试锁得住 / audit 实体 / mesh 水密）；给 board 预设名（rpi4b / rpi5 / zero2w，预设带 cav_z）或 board_w/h + mount_pitch_x/y + ports（含 usb_stack 叠层 / mini_hdmi / micro_usb）；closure: snap（悬臂卡扣，45° lead-in 斜坡 + undercut 卡肩）/ press（压合定位唇）；内建 z 带避让（接口开孔带与卡扣窗口带自动错开）；v2.6.0 造型：接口按真实高度独立开窗（圆角 + 外口倒角）、外竖边圆角 + 接缝/底边/顶边倒角、默认双卡扣（auto 选端口最少的对边）+ 无卡扣边指槽；v2.7.0 host 参数校验（数值有限为正 / ports 形状·边界·重叠 / snap 带冲突 → INVALID_ARGS）+ timeout 可选（默认 300s / 上限 1800s）；`dry_run=true` 预检后回滚 |
| `fc_headless` | **无头通道**：spawn 独立 freecadcmd 进程跑 Python（code 内联或 script 文件路径，二选一；doc 可选 .FCStd 先开文档再跑）。无 GUI / 无视口 / 不占 GUI 线程——批处理 / CI / 无桌面会话用；脚本调 `fc_hl_emit({...})` 回结构化结果，异常折成 ok:false 带 traceback（freecadcmd 未捕获异常 exit code 仍是 0，失败检测只认 `FC_HL_JSON` 标记）；截图 / 选择 / ShapeColor 等 GUI-only 能力无头不可用；不经 addon，不受 access_policy 限制；timeout 默认 300s / 上限 1800s |
| `fc_techdraw_export` | **TechDraw 工程图（v2.10.0 恢复，GUI 通道）**：建页（默认 ISO A4 横版模板，带图框 + 标题栏）+ 投影视图（views: front/back/top/bottom/left/right/iso，按象限铺开）→ 导出 PDF/SVG；自动回填标题栏（图名 / 日期 / 比例）；`page` 给定时复导出已有页面（忽略 objects/views/scale/title/template）；`format` 只支持 pdf/svg；`timeout` 默认 300s / 上限 1800s |
| `fc_techdraw_dimension` | **TechDraw 尺寸标注（v2.10.0 恢复，GUI 通道）**：给已有 TechDraw 页面的投影视图加一条 `DrawViewDimension`——`type`: Distance / DistanceX / DistanceY / Radius / Diameter / Angle / Angle3Pt；`refs` 是 0 基子元素名（如 `Edge0`、`Vertex0,Vertex2`、`Edge0,Edge1`）；`page` / `view` 不给 = 最后一个页面 / 页面里唯一的 DrawViewPart；`x` / `y` 文字位置（不给 = 自动）；`format` FormatSpec（默认 `%.2w`）；`measure_type` Projected / True；`label` 新对象名；加完用 `fc_techdraw_export(page=…)` 复导出 |

---

## 配置（cordis.patch.yml 的 config 段，全部可选）

| 键 | 默认 | 说明 |
|---|---|---|
| `rpcHost` | `127.0.0.1` | addon RPC 地址 |
| `rpcPort` | `9875` | addon RPC 端口 |
| `python` | 自动探测 | Python 解释器绝对路径（探测顺序：config.python → FC_PYTHON → 常见安装路径 → PATH） |
| `exportsDir` | `~/Documents/freecad-exports` | `fc_export` 未指定 path 时的落盘目录 |
| `freecadExe` | 自动扫描 | `fc_launch` 拉起用的 FreeCAD.exe 绝对路径（缺省扫 Program Files / Program Files (x86) / `%LOCALAPPDATA%\Programs` 下 `FreeCAD*\bin\FreeCAD.exe`） |
| `freecadCmdExe` | 自动推导 | `fc_headless` 无头通道用的 freecadcmd.exe 绝对路径（缺省：config → `FC_FREECAD_CMD` → freecadExe 同目录 → 安装目录扫描；探测不到时 fc_headless 回 `HEADLESS_CHANNEL` + 修法） |

---

## 文档

| 文件 | 给谁看 |
|---|---|
| [`docs/ROADMAP.md`](docs/ROADMAP.md) | **开发指南与路线图**——大方向、已做什么、接下来做什么、**踩过的坑（§四）**、开发测试流程 |
| [`docs/PLAN.md`](docs/PLAN.md) | 分阶段开发计划（P1–P8）——交付物、验收判据、状态跟踪 |
| [`docs/DETAIL.md`](docs/DETAIL.md) | 架构、前置条件、故障排查、工具与配置 |
| [`docs/INTEGRATION.md`](docs/INTEGRATION.md) | 宿主集成契约（出口消毒门 / daemon 看护 / 注册隔离） |
| [`docs/AI-INSTALL.md`](docs/AI-INSTALL.md) | 给 AI 看的安装指引 |
| [`docs/LIMITATIONS.md`](docs/LIMITATIONS.md) | **已知限制与「它不是什么」**——报 bug / 评估场景前先读 |
| [`CHANGELOG.md`](CHANGELOG.md) | 逐版变更（v0.1.0 → v2.10.0） |
| `skills/freecad-modeling/SKILL.md` | 建模 / FEM / 交付 SOP（AI 的操作手册） |
| `tests/BEHAVIOR_MATRIX.md` | 测试覆盖追溯 |

---

## License

BSD-3-Clause（见 [`LICENSE`](LICENSE)）。
