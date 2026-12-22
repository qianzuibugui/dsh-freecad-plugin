# dsh-freecad-plugin

[English](README.en.md) · 中文

**当前版本：v3.1.1**（40 个工具 · 14 读 + 26 写）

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

之后直接说需求就行。AI 会靠随包的 `freecad-modeling` skill 知道这 40 个工具怎么用、
按什么顺序用、哪里有哪些坑（见下节）。

---

## AI 是怎么学会用这 40 个工具的

插件随包一个 skill：**`freecad-modeling`**。它不是把 37 个工具的说明书全塞给 AI
（那样上下文会爆），而是**渐进披露**：

- **SKILL.md**（常驻）：四条铁律 + 完整流水线 SOP（健康检查 → 任务卡 → mm 单位 →
  建模 → 视口核对 → 体检 → FEM → 导出）+ 工具速查表。
- **references/**（13 份，走到对应分支才读）：
`sketch.md`（约束草图配方）· `spreadsheet.md`（参数表）· `partdesign.md`（特征树）· `assembly.md`（原生装配）·
`fem-simulation.md`（FEM 完整配方）·
  `mesh-audit.md`（网格体检修复）· `spatial-comments.md`（注释生命周期）·
  `async-execution.md`（后台执行契约）· `headless.md`（无头通道契约与探针结论）·
  `techdraw.md`（TechDraw 工程图 + 尺寸标注配方）· `enclosure.md`（外壳生成契约 op + 五关判据配方）· `deliver.md`（交付包 fc_deliver 编排 / manifest / 失败短路）· `parts-library.md`（零件库建库与插入约定）。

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
| 纯函数 | `tests/unit.mjs` | **219 条断言**：脚本生成字符串的正确性（pyLit / 分支 / 精度 / 标记行）+ skill 解析 + 出口消毒门 + 统一回执信封分类 + 生成脚本 py_compile 语法门 + fc_launch 支撑层（探端口 / exe 探测 / 回执格式化）+ 导出回读 / dry_run / 测量 / 能力矩阵 + daemon 看护（busy 跳过 / 不误杀）+ fc_measure timeout 预算 + **fc_assembly**（JCS / 驱动 / heal / 回执 / 新码）+ **fc_enclosure**（预设 / z 带 / 判据 / v2.6.0 接口独立开窗 / 外圆角 / 接缝倒角 / 双卡扣 / 指槽）+ v2.6.1 质量门 / 轴量测 / 事务 / 探测纠偏 + v2.7.0 host 参数校验 / timeout 预算 / still_running / UTF-8 增量解码 + v2.8.0 PolarPattern / IGES·BREP 导出分支 + v2.9.0 **headless 通道**（标记解析 / base64 内嵌往返 / 候选优先级 / 缓存 / 假 spawn 三路径）+ v2.10.0 **TechDraw**（建页 / 视图 / 导出 / 切回 3D / 尺寸标注脚本）+ v2.12.0 **fc_deliver**（fake RPC 成功 / 失败短路 / manifest）/ 模板脚本 / docName 过滤 / 结构化 result + v2.13.0 **deliver-integrity**（sha256 / md5 / verifyManifest 各失败分支）+ v2.14.0 **plate / standoff 模板脚本 + verifyManifest drawing[]** + v3.0.0 **setup doctor**（diagnoseSetup 10 项判定 / 合成 facts） | 否，秒级 |
| 工具面 / 文档 | `tests/host.mjs` + `tests/docs.mjs` | **69 + 19 条断言**：40 个工具注册契约 / 参数校验 / 超时预算 / fc_headless 回执折算 / TechDraw 回执解析 / fc_deliver 编排 / fc_deliver_verify 校验与清理范围 / drawing 正负向 / plate·standoff 参数校验 / fc_techdraw_export result；README / SKILL / locale / package / 矩阵与工具面一致；VERSION / market-entry.json 当前状态 | 否，秒级 |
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
  v2.11.0 起所有工具的每条返回路径都用 `lib/receipt.js` 的 `ok(code, text, extra)` / `fail(code, text, extra)` 显式声明；`classifyReceipt()` 只在旧工具 / 第三方扩展没声明时兜底。工具清单在 `lib/manifest.js`，`npm run docs:gen` 生成 README / README.en / DETAIL / BEHAVIOR_MATRIX 的工具表（`docs:check` + `tests/docs.mjs` 断言无漂移）。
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
  restricted 下 export / fem / parts 能力行与写工具行统一标 degraded；FEM 探测结果 TTL 缓存 5 分钟，GUI 忙时跳过 `execute_code` 探测（`T.health` 60s）。
- **dry_run 预检**：`fc_sketch` / `fc_spreadsheet` / `fc_partdesign` / `fc_assembly` 的写 action 可传 `dry_run=true`：
  在文档的临时副本上真实执行并校验，原文档不动；回执标 `dry_run: true · 已回滚`。
- **测量 / 干涉检查**：`fc_measure` 支持 `distance`（对象或 Face/Edge/Vertex 最短距离）、`angle`（边/面夹角）、
  `diameter`（圆边 / 圆弧 / 圆柱面）、`interference`（a+b 或 objects 两两重叠体积）；干涉命中返回 `INTERFERENCE_FOUND`。
  `timeout` 参数（秒）默认 300、上限 1800——45 对齿轮干涉实测 121s，默认 90s 的 addon 超时会截断回执。
- **v2.11.0 P2 收口**：TechDraw 页面尺寸从模板推导（A3 横版 420×297 已 e2e，回执带 `page_w / page_h`）；`T.launch → T.asyncLaunch`、`WRITE_TOOLS → ADDON_WRITE_TOOLS`（manifest 24 写 = addon 23 写 + fc_headless）；fc_headless 同文档并发在回执里给 ⚠；`npm run clean:out [-- --keep N] [-- --dry-run]` 按时间戳保留最近 N 次测试产物。
- **v2.12.0 交付与模板**：`fc_deliver` 一条命令跑完 `fc_audit`（须 AUDIT_PASS）→ `fc_audit_mesh`（逐对象 MESH_PASS）→ `step` / `stl` 导出（回读校验）→ `<name>.manifest.json`（版本 / 时间 / 文档 / 对象 / 体检回执 / 每件 path·bytes·md5·verify）；任一步失败短路，manifest 仍落盘 `status=failed` + `failure`。`fc_partdesign action=template` 内置法兰盘（外径 / 内孔 / 厚度 / 均布螺栓孔）与 L 形支架（底板 / 立壁 / 安装孔）参数化模板，非法参数在 host 层 `INVALID_ARGS`，脚本端再校验，失败事务回滚。`fc_audit` 支持 `doc_name` 限定文档；`fc_export` 成功与 `EXPORT_VERIFY_FAILED` 都带结构化 `result` + `verify`；修复 `fc_audit` 失败路径变量遮蔽与 `fc_launch` 缺 import。DSH 设置页配置卡片可编辑 6 项（volatile 即时生效）。
- **v2.13.0 交付校验**：`fc_deliver` 保持 `step` / `stl` 双件套，manifest 升级为 `deliver-manifest@2`，新增 `freecad_version`（拿不到为 null）/ `requested_formats` / `params{linear_deflection, angular_deflection}` / 每件 `sha256`。新增只读 `fc_deliver_verify`（第 39 个工具，14 读 + 25 写）：校验 schema @1/@2、`status=delivered`、exports 非空、文件存在、bytes / md5 / sha256 一致；不重新体检、不导出、不发 RPC。`cleanup_on_failure` 默认 false；为 true 时只删本次新建导出文件，目标已存在则前置 `INVALID_ARGS`，manifest 始终保留。`3mf / glb / iges / brep` 继续用 `fc_export`，`fc_deliver` 的非法格式文案直接指引。
- **CI**：`.github/workflows/ci.yml` 跑 `npm test` + `e2e-headless`（windows-latest 装 FreeCAD，真实 freecadcmd 子进程）；GUI e2e（e2e / assembly / enclosure）走 `.github/workflows/nightly-gui.yml`（self-hosted runner + 可见桌面会话）。

---

<!-- docs:gen:readme-tools:start -->
## 工具一览（40 个 = 14 读 + 26 写）

### 诊断 / 只读（14）

| 工具 | 说明 |
|---|---|
| `fc_health` | RPC 可达性、addon/协议版本、daemon 状态、FEM 工具链、零件库、Python 路径、无头通道 + 能力矩阵（每类能力 / 每工具 ok·degraded·unavailable·unknown，缺失给 detail+fix） |
| `fc_launch` | FreeCAD 启动诊断 / 拉起：探 host:port + ping addon；launch=false 只诊断（FreeCAD.exe + addon 探测），launch=true detached 拉起并等就绪（就绪 / 端口开但 addon 不应答 / 端口没开 三态回执） |
| `fc_scene_info` | 打开的文档 + 每文档对象数量 / 类型分布 / 前 15 个名字 |
| `fc_rt_see` | 活动视口截图（标准视角 / 对焦对象）→ 图像附件；帧去重 |
| `fc_audit` | 带 Shape 对象体检：valid / 实体 / 体积 / 面积 / 包围盒 / 面数 → solid-ok / shell / invalid，总体 PASS / WARN / FAIL；doc_name 给定时只查该文档（不给 = 所有打开文档） |
| `fc_deliver_verify` | 交付包只读校验：读 manifest，校验 schema @1/@2 / status=delivered / exports 非空 / 文件存在 / bytes / md5 / sha256；不重新体检、不导出、不发 RPC |
| `fc_rt_job` | 异步任务状态轮询（running / done / failed + traceback；不给 job_id = 列全部） |
| `fc_obj_get` | 对象完整序列化（全属性 / Placement / Shape / ViewObject；超长自动摘要） |
| `fc_selection` | 读用户 GUI 选择锚点（object_name + subelement + position） |
| `fc_task_status` | 同步 GUI 任务轮询（fc_rt_do 超时后按 task_id 取最终结果） |
| `fc_parts_list` | 零件库 .FCStd 列表（相对路径；未装库返回空） |
| `fc_comment_list` | 列空间注释（默认不含已解决；可按 status / object_name / thread_id 过滤） |
| `fc_audit_mesh` | 网格体检（3D 打印前质量门）：solid / 非流形 / 自交 / 非法点 / 邻接 / 朝向 / 分量 / facets / volume / area → PASS / FAIL |
| `fc_measure` | 测量 / 干涉检查：distance（对象或 Face/Edge/Vertex 最短距离）· angle（边/面夹角 + 锐角）· diameter（圆边/圆弧/圆柱面）· interference（a+b 或 objects 两两查重叠体积）；timeout 秒（默认 300，上限 1800） |

### 执行 / 写入（26）

| 工具 | 说明 |
|---|---|
| `fc_rt_do` | GUI 线程执行 Python（print 回传；可选 timeout / rollback） |
| `fc_export` | glb / step / stl / 3mf / iges / brep 导出（STL 精度可调），回执含 path + bytes + md5；默认回读校验，失败 EXPORT_VERIFY_FAILED |
| `fc_deliver` | 交付包编排：fc_audit（须 AUDIT_PASS）→ fc_audit_mesh（每个目标须 MESH_PASS）→ step/stl 导出（默认两件套，verify=true）+ 可选 TechDraw 工程图（drawing_format pdf/svg/both，GUI-only）→ 写 <name>.manifest.json（schema @2：requested_formats / params / exports[] / drawing[] / 每件 path+bytes+md5+sha256+verify）；任一步失败即停，manifest 保留失败现场 |
| `fc_rt_do_async` | 后台线程执行重 OCCT 活（立即返回 job_id；写文档走 commit(fn)） |
| `fc_obj_create` | 结构化建对象：TypeId + 属性字典（事务回滚 + 有效性校验 + 受限模式策略） |
| `fc_obj_edit` | 结构化改对象属性（单事务，失败整体回滚） |
| `fc_obj_delete` | 删对象（被引用对象会报错） |
| `fc_snapshot` | 文档备份点（saveCopy 存当前状态，path + bytes + md5 回执） |
| `fc_restore` | 从快照回滚（自动 pre_restore 安全快照 → 关文档 → 重开快照） |
| `fc_fem_run` | CalculiX FEM 求解（vonMises / 位移摘要；ccx / gmsh 用 FreeCAD 自带二进制） |
| `fc_part_insert` | 从零件库插入零件（mergeProject；路径越界拒绝） |
| `fc_reload_document` | 重开文档拾取外部改动（重开按文件名干命名） |
| `fc_comment_create` | 建空间注释（3D 标记 + sidecar 持久化；anchor 不传 = 用 GUI 当前选择） |
| `fc_comment_update` | 改注释正文 / 类别 / 状态 / 解决备注（status 只能 open / resolution_proposed） |
| `fc_comment_delete` | 删注释（视口标记 + sidecar 记录一并移除） |
| `fc_comment_confirm` | 确认解决（标记 resolved；须先 resolution_proposed；addon 本意是用户确认） |
| `fc_mesh_repair` | 网格修复：去重去非法点 → removeNonManifolds → fixSelfIntersections → harmonizeNormals → fillupHoles → 新 Mesh::Feature（before / after 体检回执） |
| `fc_sketch` | Sketcher 约束草图：create / add / set_datum / delete_constraint / status → solve 码 + DoF + FullyConstrained + 冲突·冗余索引 + closed + area + bbox；dry_run 预检回滚 |
| `fc_spreadsheet` | Spreadsheet 参数表：create / set（cells + alias + 公式）/ status / bind（对象属性 ← 表达式）/ unbind；dry_run 预检回滚 |
| `fc_partdesign` | PartDesign 特征树：create_body / add_feature（pad / pocket / fillet / chamfer / pattern）/ template（flange 法兰盘 / bracket L 形支架 / plate 矩形安装板 / standoff 圆柱隔柱参数化模板）/ status；pattern 支持 linear 与 polar（PolarPattern 圆周阵列）；失败事务回滚；dry_run 预检 |
| `fc_assembly` | 原生装配 Assembly（Ondsel 求解器）：create / add_part / ground / add_joint（9 种关节，显式 JCS）/ solve / status / drive / release / suppress / delete / explode / resume；失败事务回滚；dry_run 预检 |
| `fc_enclosure` | 外壳生成契约 op：板子尺寸 → 自动出盒 + 卡扣，一次调用自带五关验收判据（fit / holes / snap / audit / mesh）；board 预设 rpi4b / rpi5 / zero2w 或 board_w/h + ports；closure snap / press；dry_run 预检 |
| `fc_cam` | CAM 平面立铣契约 op（2.5D 平底立铣刀）：face 面铣 / pocket 型腔铣 / profile 轮廓铣；stock = model 包围盒；一次调用建 Job + ToolController + op + 重算 + 质量门（compute / bounds / post）+ 可选 G-code 后处理落盘（post 默认 generic） |
| `fc_headless` | 无头通道：spawn 独立 freecadcmd 进程跑 Python（code 内联或 script 文件；doc 可选 .FCStd 先开）。无 GUI / 无视口 / 不占 GUI 线程；失败按 kind 分码（HEADLESS_CHANNEL / TIMEOUT / NO_RESULT / SPAWN） |
| `fc_techdraw_export` | TechDraw 工程图导出（GUI 通道）：建页（默认 ISO A4 横版模板 + 标题栏）+ 投影视图（views: front/back/top/bottom/left/right/iso）→ PDF/SVG；自动回填标题栏；page 复导出已有页面；format 只支持 pdf/svg |
| `fc_techdraw_dimension` | TechDraw 尺寸标注（GUI 通道）：给已有页面的投影视图加 DrawViewDimension——Distance / DistanceX / DistanceY / Radius / Diameter / Angle / Angle3Pt；refs 0 基子元素名；page / view 缺省自动；x / y 文字位置 |
<!-- docs:gen:readme-tools:end -->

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

> 以上 6 项也可在 **DSH 设置 → 插件管理 → dsh-freecad-plugin** 的配置卡片里编辑（保存后 volatile 立即生效，无需重启）；`cordis.patch.yml` 仍可用。

---

## 文档

| 文件 | 给谁看 |
|---|---|
| [`docs/ROADMAP.md`](docs/ROADMAP.md) | **开发指南与路线图**——大方向、已做什么、接下来做什么、**踩过的坑（§四）**、开发测试流程 |
| [`docs/PLAN-v3.0.md`](docs/PLAN-v3.0.md) | **最新开发计划（v3.0.0 发布与部署，已交付）**——setup doctor / 发布门禁 / release workflow / 迁移手册；验收记录 |
| [`docs/PLAN-v2.13.md`](docs/PLAN-v2.13.md) | 开发计划（v2.13 → v3.0.0，已全部交付）——交付包 2.0、工程图与模板、发布与部署 |
| [`docs/MIGRATION.md`](docs/MIGRATION.md) | **升级与发布手册**——semver 规则、升级步骤、manifest @1→@2、setup:check / release:check / 发布流程 |
| [`docs/PLAN.md`](docs/PLAN.md) | 历史开发计划（v0.11 → v1.0，P1–P8）——交付物、验收判据、状态跟踪 |
| [`docs/DETAIL.md`](docs/DETAIL.md) | 架构、前置条件、故障排查、工具与配置 |
| [`docs/INTEGRATION.md`](docs/INTEGRATION.md) | 宿主集成契约（出口消毒门 / daemon 看护 / 注册隔离） |
| [`docs/AI-INSTALL.md`](docs/AI-INSTALL.md) | 给 AI 看的安装指引 |
| [`docs/LIMITATIONS.md`](docs/LIMITATIONS.md) | **已知限制与「它不是什么」**——报 bug / 评估场景前先读 |
| [`CHANGELOG.md`](CHANGELOG.md) | 逐版变更（v0.1.0 → v3.1.0） |
| `skills/freecad-modeling/SKILL.md` | 建模 / FEM / 交付 SOP（AI 的操作手册） |
| `tests/BEHAVIOR_MATRIX.md` | 测试覆盖追溯 |

---

## License

BSD-3-Clause（见 [`LICENSE`](LICENSE)）。
