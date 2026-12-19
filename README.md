# dsh-freecad-plugin

[English](README.en.md) · 中文

**让 AI 直接操作你电脑上的 FreeCAD，把一句话需求变成可制造、可复算的机械零件工程包。**

不是「AI 写代码、你去运行」的桥接器——AI 自己画草图、加约束、拉伸挖孔、改参数重算、
体检模型、导出加工文件，全程闭环，干砸了能回滚。

```
你说：「做一个 Ø80×10 的法兰盘，中心 Ø20 通孔，4 个 Ø6 螺栓孔分布圆 Ø60。」

AI 依次调用：
  fc_spreadsheet   建参数表（outer_d=80 / thickness=10 / bore_d=20 / pcd=60 / bolt_d=6）
  fc_sketch        画外圆草图（半径绑到 outer_d/2）
  fc_partdesign    Pad 拉伸 10mm → 挖 Ø20 通孔 → 挖 Ø6 螺栓孔
  fc_rt_do         圆周阵列 ×4（PartDesign::PolarPattern）
  fc_spreadsheet   改 outer_d 80→100 → 重算 → 体积从 45993 变 74267 mm³（参数联动验证）
  fc_audit         solid-ok（是实心实体）
  fc_audit_mesh    PASS（水密、无自交、无非 manifold）
  fc_export        STEP + STL

你拿到：STEP（工程交换）+ STL（3D 打印），每个文件带 path / bytes / md5 校验码。
```

这条链路不是演示脚本——它是 `tests/e2e.mjs` 里一条真实的端到端测试（段 12），
每次发版都跑，全绿才算过。体积断言精确到解析值小数点后两位（π·(R²−r²)·t）。

---

## 它能帮你做什么

按你想干的事分组，不是按工具名堆砌：

| 你想… | 用这些 |
|---|---|
| **看 FreeCAD 现在什么状态** | `fc_health`（连通性自检）· `fc_scene_info`（开了哪些文档）· `fc_obj_get`（某零件的尺寸）· `fc_selection`（你选中了什么）· `fc_rt_see`（截图看画成什么样） |
| **画约束草图**（参数化设计的地基） | `fc_sketch`：画几何 + 加约束 + 解算，回执告诉你 DoF / 是否全约束 / 哪几条约束冲突 |
| **建参数表，改一个数驱动整个模型** | `fc_spreadsheet`：cells + alias + 公式，把对象属性绑到表里的别名 |
| **实体建模**（拉伸 / 挖孔 / 圆角 / 倒角 / 阵列） | `fc_partdesign`：Pad / Pocket / Fillet / Chamfer / Pattern，失败自动事务回滚不留垃圾 |
| **直接跑 Python**（专用工具覆盖不到的） | `fc_rt_do`（同步）· `fc_rt_do_async`（重活走后台，界面不卡） |
| **改单个对象** | `fc_obj_create` / `fc_obj_edit` / `fc_obj_delete`（带事务回滚 + 有效性校验） |
| **检查模型能不能用** | `fc_audit`（BRep 体检：solid-ok / shell / invalid）· `fc_audit_mesh`（网格体检：水密 / 自交 / 非 manifold → PASS/FAIL）· `fc_mesh_repair`（修） |
| **出制造文件** | `fc_export`（STEP/STL/GLB/3MF，STL 精度可调） |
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

之后直接说需求就行。AI 会靠随包的 `freecad-modeling` skill 知道这 30 个工具怎么用、
按什么顺序用、哪里有哪些坑（见下节）。

---

## AI 是怎么学会用这 30 个工具的

插件随包一个 skill：**`freecad-modeling`**。它不是把 30 个工具的说明书全塞给 AI
（那样上下文会爆），而是**渐进披露**：

- **SKILL.md**（常驻）：四条铁律 + 完整流水线 SOP（健康检查 → 任务卡 → mm 单位 →
  建模 → 视口核对 → 体检 → FEM → 导出）+ 工具速查表。
- **references/**（8 份，走到对应分支才读）：
`sketch.md`（约束草图配方）· `spreadsheet.md`（参数表）· `partdesign.md`（特征树）·
`fem-simulation.md`（FEM 完整配方）·
  `mesh-audit.md`（网格体检修复）· `spatial-comments.md`（注释生命周期）·
  `async-execution.md`（后台执行契约）。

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
| 纯函数 | `tests/unit.mjs` | **78 条断言**：脚本生成字符串的正确性（pyLit / 分支 / 精度 / 标记行）+ skill 解析 + 出口消毒门 + 生成脚本 py_compile 语法门 | 否，秒级 |
| 工具面 / 文档 | `tests/host.mjs` + `tests/docs.mjs` | **11 + 11 条断言**：30 个工具注册契约 / 参数校验 / 超时预算；README / SKILL / locale / package / 矩阵与工具面一致 | 否，秒级 |
| 端到端 | `tests/e2e.mjs` | **全流程**真连 FreeCAD 跑：建模 / 体检 / 四格式导出 / 异步 / 对象 CRUD / FEM / 快照恢复 / 注释 / 网格 / 草图 / 参数表 / 特征树 / pattern+chamfer / **法兰盘整包验收（走工具层）** | 是，2–4 分钟 |
| 行为矩阵 | `tests/BEHAVIOR_MATRIX.md` | 一张表追溯「每个工具 → 底层方法 → 哪些测试覆盖」，**不允许有没覆盖的工具** | — |

**几个工程上的讲究：**

- **出口消毒门**：AI 拿到的回执如果含 `NaN` / `Infinity` / `undefined`，整条通信链路会崩。
  插件在出口统一折成安全值并标注「已消毒」——一个字段写错，不该让整条通道不可用。
- **超时 ≠ 失败**：FreeCAD 运算在 GUI 线程跑、会卡界面（正常）。超时回执明确告诉你
  「任务还在跑，别重发」，避免连发几次把 FreeCAD 卡死。
- **后台线程不碰文档**：重活走 `fc_rt_do_async`，但后台线程直接改文档会跟界面线程打架、
  卡死 FreeCAD。所有写操作必须经 `commit(fn)` 排队到主线程——这条契约写进了代码和文档。
- **事务回滚**：`fc_partdesign` 的每个特征、`fc_obj_*` 的每次改动都包在事务里，
  失败自动 `abortTransaction`，不留半成品垃圾。

---

## 工具一览（30 个 = 11 读 + 19 写）

### 诊断 / 只读（11）

| 工具 | 说明 |
|---|---|
| `fc_health` | RPC 可达性、addon/协议版本、daemon 状态、FEM 工具链、零件库、Python 路径——一次定位哪层断了 |
| `fc_scene_info` | 打开的文档 + 每文档对象数量 / 类型分布 / 前 15 个名字 |
| `fc_rt_see` | 活动视口截图（标准视角 / 对焦对象）→ 图像附件；帧去重 |
| `fc_audit` | 带 Shape 对象体检：valid / 实体 / 体积 / 面积 / 包围盒 / 面数 → solid-ok / shell / invalid |
| `fc_audit_mesh` | 网格体检（3D 打印前质量门）：水密 / 非 manifold / 自交 / 非法点 / 朝向 → PASS / FAIL |
| `fc_obj_get` | 对象完整序列化（全属性 / Placement / Shape / ViewObject） |
| `fc_selection` | 读你在 GUI 里的选择锚点（对象 + 子元素 + 拾取点） |
| `fc_task_status` | 同步 GUI 任务轮询（`fc_rt_do` 超时后按 task_id 取最终结果） |
| `fc_rt_job` | 异步任务状态（running / done / failed + traceback） |
| `fc_parts_list` | 零件库 .FCStd 列表 |
| `fc_comment_list` | 列空间注释（默认不含已解决） |

### 执行 / 写入（19）

| 工具 | 说明 |
|---|---|
| `fc_rt_do` | GUI 线程执行 Python（print 回传；可选 timeout / rollback） |
| `fc_rt_do_async` | 后台线程执行重活（立即返回 job_id；写文档走 `commit(fn)`） |
| `fc_obj_create` / `fc_obj_edit` / `fc_obj_delete` | 结构化建 / 改 / 删对象（事务回滚 + 有效性校验 + 受限模式策略） |
| `fc_export` | glb / step / stl / 3mf 导出（STL 精度可调），回执含 path + bytes + md5 |
| `fc_snapshot` / `fc_restore` | 文档备份点 / 回滚（saveCopy + open） |
| `fc_fem_run` | CalculiX FEM 求解（vonMises / 位移摘要） |
| `fc_part_insert` | 从零件库插入零件 |
| `fc_reload_document` | 重开文档拾取外部改动 |
| `fc_comment_create` / `update` / `delete` / `confirm` | 空间注释：3D 标记 + sidecar 持久化；open → proposed → resolved |
| `fc_mesh_repair` | 网格修复（补洞 / 去重 / 法线 → 新 Mesh::Feature） |
| `fc_sketch` | Sketcher 约束草图：create / add（几何 + 约束）/ set_datum / delete_constraint / status → solve 码 + DoF + 全约束校验 + 面积 |
| `fc_spreadsheet` | 参数表：create / set（cells + alias + 公式）/ status / bind（对象属性 ← 表达式）/ unbind |
| `fc_partdesign` | 特征树：create_body / add_feature（pad / pocket / fillet / chamfer / pattern）/ status；失败事务回滚 |

---

## 配置（cordis.patch.yml 的 config 段，全部可选）

| 键 | 默认 | 说明 |
|---|---|---|
| `rpcHost` | `127.0.0.1` | addon RPC 地址 |
| `rpcPort` | `9875` | addon RPC 端口 |
| `python` | 自动探测 | Python 解释器绝对路径（探测顺序：config.python → FC_PYTHON → 常见安装路径 → PATH） |
| `exportsDir` | `~/Documents/freecad-exports` | `fc_export` 未指定 path 时的落盘目录 |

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
| [`CHANGELOG.md`](CHANGELOG.md) | 逐版变更（v0.1.0 → v2.0.0） |
| `skills/freecad-modeling/SKILL.md` | 建模 / FEM / 交付 SOP（AI 的操作手册） |
| `tests/BEHAVIOR_MATRIX.md` | 测试覆盖追溯 |

---

## License

BSD-3-Clause（见 [`LICENSE`](LICENSE)）。
