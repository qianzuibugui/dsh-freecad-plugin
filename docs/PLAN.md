# dsh-freecad-plugin · 开发计划（v0.11 → v1.0）

依据 [`ROADMAP.md`](ROADMAP.md) 的「长远目标（North Star）」与 §三 路线图。
把「接下来做什么」变成可执行的分阶段计划：每阶段有目标、交付物、**机器可验的验收判据**、规模、依赖。

> **最新计划（v3.0.0 发布与部署，已交付）见 [`PLAN-v3.0.md`](PLAN-v3.0.md)**；本文件保留 v0.11 → v1.0 的历史计划与逐版更新记录。

> **v2.0.0 更新（2026-12-19）**：TechDraw 工程图导出 / 尺寸标注 / DXF 导出已彻底移除（P1、P2 下线），
> 工具面 33 → 30，并新增 fc_launch 启动诊断 / 拉起（→ 31）。本文件保留 v0.11 → v1.0 的历史计划；当前状态见 README / ROADMAP。
>
> **v2.1.0 更新（2026-12-20）**：新增导出回读校验、`fc_health` 能力矩阵、`fc_measure` 测量/干涉、写工具 `dry_run` 预检；
> 工具面 31 → 32（13 读 + 19 写）。
>
> **v2.1.1 更新（2026-12-20）**：修复 daemon 看护误杀长任务——有在途请求时跳过 30s 探活；补 3 条单测（104 → 107）。
> 同场景补强：`fc_measure` 加 `timeout` 参数（默认 300s / 上限 1800s）、宿主 `T.measure=HOST_MAX`——45 对干涉实测 121s 不再被 90s 预算截断；单测 108 / host 15。
>
> **v2.2.0 更新（2026-12-20）**：新增原生装配 `fc_assembly`（第 33 个工具，写）——create / add_part / ground / add_joint（9 种关节，显式 JCS）/ solve / status / drive / release / suppress / delete / explode / resume；自动 heal 重开后损坏的关节 ViewObject.Proxy；工具面 32 → 33（13 读 + 20 写）；单测 116 / host 17 / docs 13 / 新增 `tests/e2e-assembly.mjs`。
>
> **v2.2.1 更新（2026-12-20）**：修 `fc_assembly drive` 的 Revolute 角度回绕误判（yaw ∈ (−180, 180]，drive 195° 读回 −165° 被误判失败）——`_asm_err()` 按模 360 取最短差，`achieved` 报等价角；单测 117。
>
> **v2.2.2 更新（2026-12-21）**：修 `fc_assembly` 关节引用只 1 子元素、重开文档刷 invalid-reference 警告——补全为 (element, vertex)，vertex 取离 JCS 点最近者（局部点先经 `obj.Placement` 转全局再比距）；单测 118。
>
> **v2.3.0 更新（2026-12-21）**：新增外壳生成契约 op `fc_enclosure`（第 34 个工具，写）——板子尺寸 → 自动出盒 + 卡扣，一次调用自带五关验收判据（fit / holes 实测孔距 / snap 抬盖测试 / audit / mesh）；closure: snap（悬臂卡扣，45° lead-in 斜坡 + undercut 卡肩）/ press（压合唇）；内建 z 带避让（接口带与卡扣窗口带自动错开）；board 预设 rpi4b；单测 126 / host 19 / docs 13 / 新增 `tests/e2e-enclosure.mjs`。
>
> **v2.4.0 更新（2026-12-21）**：新增 `BOARD_PRESETS.rpi5`（官方 STEP 实测：front USB-C 11.2 / micro HDMI 25.8、39.2；right 网口 10.2 / USB 3.0 叠层 29.05 / USB 2.0 叠层 47.0；cav_z 27.0 → 外形 90.8×61.8×29.4）；新增 `PORT_SIZES.usb_stack`（15.0×16.5）；预设可给 cav_z；接口带高度计入板厚（`want = board_t + max_h + 1.0`）且腔高不够直接报错；修 rpi4b 预设左右镜像（USB/网口在 right）与坐标；回执加 `dims.port_band`；单测 128 / host 20 / e2e-enclosure 加 D 段（rpi5 + 实体探针）；工具数仍 34。
>
> **v2.5.0 更新（2026-12-21）**：新增 `BOARD_PRESETS.zero2w`（Raspberry Pi Zero 2 W，官方机械图 RP-008358-DS + STEP 实测：65×30、板厚 1.6、孔距 58×23、Ø2.7；front 长边 mini HDMI 12.4 / micro USB 41.4（OTG）/ micro USB 54.0（PWR）；cav_z 16.0 → 外形 70.8×35.8×18.4、接口带 [6.4,13.0]）；新增 `PORT_SIZES.mini_hdmi`（12.0×4.0）与 `micro_usb`（8.8×3.2）；单测 129 / host 21 / e2e-enclosure 加 E 段（zero2w + 实体探针）；工具数仍 34。
>
> **v2.6.0 更新（2026-12-21）**：`fc_enclosure` 造型优化——接口按真实高度独立开窗（`port_clearance` 0.4 / `port_fillet` 0.8 / `port_chamfer` 0.4），外竖边 `corner_radius` 2.4 + 接缝 `seam_chamfer` 0.5 + 底/顶倒角，默认只保留对边 2 个卡扣（`snap_sides=auto` 选端口最少的对边）并在无卡扣边做 8×1.2 指槽（`finger_notch`）；回执加 `dims.ports` / `dims.style` 与「造型 / 卡扣 / 指槽」行；`dims.port_band` 改为实际开孔包络（rpi4b/rpi5 [8.5,25.4]、zero2w [8.6,13.0]）；单测 132 / host 21 / e2e-enclosure 更新 D/E 段（实际孔高 + 双卡扣 + 指槽 + 圆角/倒角探针）；工具数仍 34。
>
> **v2.6.1 更新（2026-12-21）**：质量门 / 诊断 / 事务纠偏——`fc_enclosure` 五关判据改用真实几何（fit 板实体 common + 包络 + 四边实测间隙 + z 净空；holes n==4 且中心位置对；snap 逐边咬合；mesh 纳入 self_int / invalid_points / corrupted_facets；audit 体积 > 0）；`fc_assembly drive` 按关节 JCS 局部 Z（四元数）量转角（components 加 quaternion / axis_angle，yaw 保留）；写操作统一事务回滚（fc_enclosure / fc_assembly / fc_partdesign create_body，失败 abort + rolled_back + 实际对象名）；`fc_health` restricted 下所有写工具 degraded、RPC down 时 fc_launch 不再 unavailable、detectAddonDir 版本化目录优先；单测 141 / host 21 / docs 16；工具数仍 34。
>
> **v2.7.0 更新（2026-12-21）**：参数可靠性——新增 `lib/enclosure-args.js` 做 `fc_enclosure` host 层校验（有限正数 / ports 形状·边界·重叠 / snap_sides 合法 / snap 带冲突 → `INVALID_ARGS`，不进入 FreeCAD）；`fc_enclosure` / `fc_sketch` / `fc_spreadsheet` / `fc_partdesign` 可选 `timeout`（默认 300s / 上限 1800s，RPC 预算 +15s，`T.model=HOST_MAX`），`still_running` 回执保留 `task_id`（`TIMEOUT_STILL_RUNNING`）并指引 `fc_task_status`；RPC 子进程 stdout/stderr 改用 `StringDecoder` 增量解码（`createUtf8Stream`）修复多字节 UTF-8 跨 chunk 截断；单测 158 / host 25 / docs 16；工具数仍 34。
>
> **v2.8.0 更新（2026-12-21）**：常用建模能力补齐——`fc_partdesign` 新增 `pattern_kind=polar`（PolarPattern 圆周阵列：`angle` 总角度默认 360 + `occurrences`，默认轴 Body Z_Axis；FreeCAD 26.3 实测 Angle=360 按 occurrences 均布、部分角度 Angle/(occ−1) 含两端点），法兰螺栓孔不再需要 `fc_rt_do` 裸写（e2e 法兰段已切到工具层并保留解析体积断言）；`fc_export` 新增 iges / brep（`Part.export` + 回读 `Part.read`——IGES 曲面制豁免实体体积同 glb、BREP 严格体积同 step）；`fc_assembly` 其余 7 种关节全部 e2e smoke + 几何不变量断言（Parallel 标 experimental：强制力依赖初始位形；Perpendicular 两 JCS 平行初始位形限制，JointObject.preventParallel）；单测 161 / host 28 / docs 16；工具数仍 34。
>
> **v2.9.0 更新（2026-12-21）**：无头通道——新增 `fc_headless`（第 35 个工具，写）+ `lib/headless.js`：spawn 独立 freecadcmd 进程跑脚本（code 内联或 script 文件，二选一；doc 可选 .FCStd 先开文档再跑）——批处理 / CI / 无桌面会话；`FC_HL_JSON` 标记协议 + harness（gbk→utf-8 reconfigure / base64 内嵌 / 异常兜底——freecadcmd 未捕获异常 exit code 仍是 0，失败检测只认结果标记）；探针结论：PartDesign（Origin + Z_Axis + PolarPattern）/ Assembly 求解 / 事务 / 存盘重开 / step·brep·iges 无头可用，glb / 截图 / 选择 / ShapeColor GUI-only，stl·3mf 走 MeshPart 网格路径；fc_health 能力矩阵加 headless 行 + config.freecadCmdExe；单测 161 → 172 / host 28 → 32 / docs 16 / 新增 `tests/e2e-headless.mjs`（全程不需要 GUI）；工具数 34 → 35（13 读 + 22 写）。
>
> **v2.10.0 更新（2026-12-22）**：恢复 TechDraw 工程图（GUI 通道）——新增 `fc_techdraw_export`（建页 + 投影视图 → PDF/SVG，标题栏回填 / `page` 复导出）与 `fc_techdraw_dimension`（DrawViewDimension：Distance / DistanceX / DistanceY / Radius / Diameter / Angle / Angle3Pt，`refs` 0 基子元素名）；`timeout` 默认 300s / 上限 1800s；DXF 仍不在工具面；单测 172 → 177 / host 32 → 37 / docs 16；工具数 35 → 37（13 读 + 24 写）；e2e 补 TechDraw 段。
>
> **v2.11.0 更新（2026-12-22）**：契约收敛（不加新工具）——P0 码表补齐 / skill 每次读盘 / LIMITATIONS 纠偏；P1 信封显式化（`lib/receipt.js` 的 ok/fail，37 工具全显式 ok·code）、拆单体（`lib/tools/*` + `lib/scripts/*`）、`lib/manifest.js` + `npm run docs:gen` / `docs:check`（4 份文档工具表生成 + 无漂移断言）、description ≤250 字符（14,340 → 6,693）、`fc_health` 降本（T.health 60s / FEM 探测 TTL 5min / GUI 忙跳过）、restricted 能力矩阵同口径、CI 加 `e2e-headless` + `nightly-gui.yml`；P2 TechDraw 页面尺寸按模板推导（A3 420×297 e2e）、`T.asyncLaunch` / `ADDON_WRITE_TOOLS` 改名、fc_headless 同文档并发回执 ⚠、`npm run clean:out`（按时间戳保留最近 N 次）；单测 177 → 189 / host 37 → 40 / docs 17 → 19；工具数仍 37（13 读 + 24 写）。
>
> **v2.12.0 更新（2026-12-22）**：交付与模板——新增 `fc_deliver`（第 38 个工具，写）：`fc_audit`（须 AUDIT_PASS）→ `fc_audit_mesh`（逐对象 MESH_PASS）→ `step` / `stl` 导出（verify=true 回读）→ `<name>.manifest.json`（版本 / 时间 / 文档 / 对象 / 体检回执 / 每件 path+bytes+md5+verify），任一步失败短路且 manifest 落盘 `status=failed` + `failure`；`fc_partdesign action=template` 内置法兰盘 / L 形支架参数化模板（host 校验 + 脚本再校验 + 事务回滚）；`fc_audit` 支持 `doc_name`；`fc_export` 成功与 `EXPORT_VERIFY_FAILED` 都带结构化 `result` + `verify`；修复 `fc_audit` 失败路径变量遮蔽与 `fc_launch` 缺 import；DSH 设置页配置卡片（6 字段，volatile 即时生效）；单测 189 → 194 / host 40 → 50 / docs 19；工具数 37 → 38（13 读 + 25 写）。
>
> **v2.13.0 更新（2026-12-22）**：交付校验——`fc_deliver` 保持 step/stl 双件套，manifest 升级 `deliver-manifest@2`（`freecad_version` / `requested_formats` / `params` / 每件 `sha256`）；新增只读 `fc_deliver_verify`（第 39 个工具，读）校验 manifest 与文件存在、bytes / md5 / sha256，不重新体检、不导出、不发 RPC；`cleanup_on_failure` 默认 false，true 时目标已存在前置 `INVALID_ARGS`、失败仅删本次新建导出文件且 manifest 保留；非法格式指引 `fc_export`；单测 194 → 199 / host 50 → 57 / docs 19；工具数 38 → 39（14 读 + 25 写）。
>
> **v2.14.0 更新（2026-12-22）**：工程图并入交付 + 模板库 2.0——`fc_deliver` 新增可选 `drawing_format`（none / pdf / svg / both，GUI-only TechDraw）+ `drawing_views` / `drawing_title` / `drawing_scale` / `drawing_template`，manifest `drawing[]`（与 exports 同构，verify=null），失败 `DELIVER_DRAWING_FAILED`；`fc_partdesign action=template` 新增 `plate`（矩形安装板，四角孔 + 可选中心孔）与 `standoff`（圆柱隔柱，实心 / 通孔），host + 脚本双层校验；`fc_techdraw_export` 成功回执带结构化 `result`；`verifyManifest` 扩展校验 `drawing[]`；单测 199 → 203 / host 57 → 64 / docs 19；工具数仍 39（不新增工具）。
>
> **v3.1.1 更新（2026-12-22）**：headless 标记双通道（result 文件恢复重 stdout 丢标记缺陷）+ 零件库 reference（references 13 份）+ PartsLibrary.FCMacro 安装；单测 217 → 219。详见 CHANGELOG [3.1.1]。——修复 fc_obj_get 静默失败 / downHint RPC 失败路径 / addon 目录版本排序 / 码表语义错位；marker 提取与超时解析收敛；fcPrelude 公共前导（5 家族接入）；partdesign-args 与 deliver stage 拆分；CI SHA pin + FreeCAD 缓存 + 超时/并发。详见 CHANGELOG [3.1.0]。——`npm run setup:check` 安装诊断（10 项只读检查 + fix）、`npm run release:check` 发布门禁、仅手动触发的 `release.yml`（npm-release 环境审批）、`docs/MIGRATION.md`；工具面保持 40，单测 206 → 211。

> **v2.15.0 更新（2026-12-22）**：CAM 平面立铣（P2）——新增 `fc_cam`（第 40 个工具，写）：2.5D 平底立铣刀 face / pocket / profile + 质量门（compute / bounds / post）+ 可选 G-code 后处理落盘；新码 `CAM_PASS` / `CAM_FAILED`；「只关注平面立铣」，不做 3D 曲面 / 钻孔 / 螺纹 / 多轴；原「v3.0.0 发布与部署」顺延 P3。执行计划见 [`PLAN-v2.15.md`](PLAN-v2.15.md)；单测 203 → 206 / host 64 → 68 / docs 19；工具数 39 → 40（14 读 + 26 写）。

---

## 0. 总目标

**让 AI 从一句需求出发，独立交付一个可制造、可复算的机械零件工程包。**（v1.0 验收场景：法兰盘）

判据（ROADMAP §一，5 条）：

1. 参数化建模——Sketcher 约束草图 + PartDesign 特征或 Spreadsheet 参数表驱动；改一个参数重算，体积 / bbox 断言一致
2. 质量门——`fc_audit` solid-ok + 网格体检 PASS
3. 工程图——带尺寸标注 + 标题栏的 PDF
4. 制造文件——STEP + STL 两件套（v1.0 当时含 DXF；v2.0.0 起移除 DXF）
5. 一条 e2e 覆盖整个场景，全绿；`BEHAVIOR_MATRIX` 无未覆盖工具

---

## 1. 阶段总览

| 阶段 | 版本 | 主题 | 路线图 | 规模 | 依赖 |
|---|---|---|---|---|---|
| P1 | v0.11 | TechDraw 尺寸标注 | ★★★ | M | — |
| P2 | v0.12 | DXF 导出（先 spike） | ★★★ | M | — |
| P3 | v0.13 | 网格体检 + 修复 | ★★★ | M | — |
| P4 | v0.14 | Sketcher 约束草图 | ★★ | L | — |
| P5 | v0.15 | Spreadsheet 参数表 | ★★ | S | — |
| P6 | v0.16 | PartDesign 特征树 | ★★ | L | P4 |
| P7 | v0.17 | Assembly 装配（可选） | ★ | L | — |
| P8 | v1.0 | 端到端交付包验收 + npm 发布 | — | M | P1–P6 |

规模：**S** = 一个会话内；**M** = 1–2 个会话；**L** = 2–3 个会话（参考：v0.9.0 的 TechDraw 导出 + 标题栏 ≈ 一个会话）。

> 每完成一个阶段：把 ROADMAP §三 的对应项挪进「已完成」，更新 CHANGELOG，发一个 minor 版本（v0.x.0），commit + push。

不在 v1.0 计划内（★ / 按需，见 ROADMAP §三）：CAM / Path、FEM 扩展（要改 addon）、事务模板、配置 schema 校验。

---

## 2. 阶段详情

### P1 · v0.11 · TechDraw 尺寸标注

**状态**：✅ 已恢复（v2.10.0；v2.0.0 曾移除 TechDraw 工具，历史实现见 v0.11.0）

**目标**：工程图从「能看」到「能用」——给投影视图加尺寸标注（距离 / 半径 / 直径 / 角度）。

**交付物**
- 新工具（暂定 `fc_techdraw_dimension`）：给页面的某个投影视图加 `DrawViewDimension`（类型 / 引用边 / 文字位置）。
- `lib/scripts.js` 尺寸标注脚本生成器。
- unit + e2e 断言；文档同步。

**任务**
1. **spike**：用 `fc_rt_do` 探 FreeCAD 26.3 的 `DrawViewDimension`：`Type`（Distance / DistanceX / DistanceY / Radius / Diameter / Angle）、`References2D` 的形态（视图 + 边名）、测量值怎么读。
2. 写 e2e（红）：20×30×40 长方体 → front 视图加 Distance 尺寸 → 断言尺寸对象存在且测量值 = 30（±0.01）。
3. 实现工具 + 脚本（规则件为主；复杂件 best-effort + 可读失败回执）。
4. 文档：SKILL（techdraw 参考）、README / DETAIL 工具表、CHANGELOG、BEHAVIOR_MATRIX。

**验收**
- e2e：`DrawViewDimension` 对象存在；测量值与真实几何一致（误差 < 0.01 mm）。
- 导出 PDF 含该尺寸（文本层断言，或 SVG 里出现尺寸文字）。
- 失败路径：不支持的引用 → 可读错误，不静默。
- unit + e2e 全绿。

**风险**：`References2D` 的边编号（Edge1…）对复杂件不稳定 → 规则件为准；先在 e2e 固化。

### P2 · v0.12 · DXF 导出（先 spike）

**状态**：⛔ 已下线（v2.0.0 移除 DXF 工具；历史实现见 v0.12.0）

**目标**：制造 / CAM 要的 DXF。

**任务**
1. **spike 先行**：探 FreeCAD 26.3 的 DXF 路径（TechDraw 的 DXF 接口 / Draft.importDXF / 投影后自写 DXF）。
2. 结论写进 ROADMAP（可行 / 不可行 + 依据）。
3. 可行 → 新工具（暂定 `fc_export_dxf`）；不可行 → 记录结论并跳过。

**验收**
- 导出的 DXF bytes > 0、可被解析（文本结构断言：ENTITIES / LINE 等）。
- 或：spike 结论有据（探针输出），已写进 ROADMAP。

### P3 · v0.13 · 网格体检 + 修复

**状态**：✅ 已完成（v0.13.0）

**目标**：3D 打印交付前补一道网格质量门（自交 / 非流形 / 薄壁）+ 修复。

**交付物**
- `fc_audit_mesh`（读）：对 Shape 网格化 / 已导出的 STL 做体检 → verdict。
- `fc_mesh_repair`（写，可选）：Mesh 工作台修复（补洞 / 去重 / 法线）。

**验收**
- 正常件：`fc_audit_mesh` → PASS（watertight、无自交、无非流形）。
- 造一个坏网格（删一面）→ 检出（non-manifold / open edges > 0）。
- 修复后 → PASS。
- e2e 断言可复现。

### P4 · v0.14 · Sketcher 约束草图

**状态**：✅ 已完成（v0.14.0）

**目标**：`fc_sketch`——画几何 + 加约束 + 全约束校验。

**验收**
- 矩形草图（4 线 + 约束）→ `solve()` → 0 DoF（全约束）。
- 改一个约束值 → 重算 → 面积断言（如 20×30 = 600 mm²）。
- 欠约束 / 过约束 → 可读回执。

### P5 · v0.15 · Spreadsheet 参数表

**状态**：✅ 已完成（v0.15.0）

**目标**：cells + 公式 + alias，数据驱动参数化。

**验收**
- 建表 + alias（如 width=20）→ 模型引用 alias → 改单元格 → recompute → 体积变化断言。
- e2e 可复现。

### P6 · v0.16 · PartDesign 特征树

**状态**：✅ 已完成（v0.16.0）

**目标**：Pad / Pocket / Fillet / Chamfer / Pattern 结构化封装（事务回滚）。

**依赖**：P4（Sketcher）。

**验收**
- 草图 → Pad → Pocket → Fillet → solid-ok + 体积断言。
- 失败回滚（事务）。

### P7 · v0.17 · Assembly 装配（可选）

**目标**：多零件装配（关节 / 配合）。

**验收**：两个零件 + 一个配合 → 重算 → 位置断言。
（★ 优先级；v1.0 非必需。）

### P8 · v1.0 · 端到端交付包验收 + npm 发布

**状态**：✅ 已完成（v1.0.0）——法兰盘端到端 e2e（段 12）全绿；**npm 已发布**（`dsh-freecad-plugin@1.0.0`，2026-12-19）。

**验收**（= ROADMAP §一 的 5 条）：
- 法兰盘任务卡 → 参数化建模 → 改参数重算断言 → `fc_audit` solid-ok + 网格体检 PASS → STEP + STL → 一条 e2e 全绿、BEHAVIOR_MATRIX 无未覆盖（v1.0 当时还含 TechDraw PDF / DXF，v2.0.0 已移除）。
- 文档：README / DETAIL / SKILL / ROADMAP / CHANGELOG 同步，version = 1.0.0。
- ~~npm 发布（需用户确认）~~ → ✅ 已发布（`dsh-freecad-plugin@1.0.0`）。

---

## 3. 每个阶段的 Definition of Done（通用）

- [ ] 先写会红的 e2e 断言 → 实现 → 变绿（TDD 接缝）
- [ ] unit 全绿（新纯函数有断言）
- [ ] e2e 全绿
- [ ] `tests/BEHAVIOR_MATRIX.md` 加行（工具 → addon 方法 → 覆盖）
- [ ] README / DETAIL / SKILL / CHANGELOG / ROADMAP 同步（工具数、版本、坑）
- [ ] remove_bundle → install_bundle 重载 → `fc_health` 验证
- [ ] commit + push（不擅自 npm 发布，除 v1.0 经用户确认）

---

## 4. 工作方式（沿用已定的工程纪律）

- 一次一个阶段（垂直切片）；做完把 ROADMAP §三 的该项挪进「已完成」。
- 不确定的 API 先用 `fc_rt_do` 探针（spike），结论写进 ROADMAP，再投入。
- 不新增依赖（保持零依赖；Python 侧只用 FreeCAD 自带 + stdlib）。
- 每个新工具走「加新工具四步套路」（ROADMAP §五）。

---

## 5. 风险与依赖

| 风险 | 影响 | 缓解 |
|---|---|---|
| `References2D` 边编号对复杂件不稳 | 尺寸标注 best-effort | 规则件为准；可读失败回执；e2e 固化 |
| DXF 无官方导出接口 | 可能做不了 | 先 spike；结论落 ROADMAP |
| Sketcher / PartDesign 脚本 API 复杂 | 工期 | 先探针验证最小配方；分阶段 |
| addon 是上游快照（0.1.34，不在本仓库） | 需改 addon 的项难做 | 优先插件侧实现；FEM 扩展（要改 addon）保持 ★ 低优先级 |
| 每个新工具要同步 6 处文档 / 清单 | 遗漏 | 走四步套路 + Definition of Done 清单 |

---

## 6. 状态跟踪

| 阶段 | 状态 |
|---|---|
| P1 TechDraw 尺寸标注 | ✅ 已恢复（v2.10.0：`fc_techdraw_export` + `fc_techdraw_dimension`） |
| P2 DXF | ⛔ 已下线（v2.0.0 移除） |
| P3 网格体检 + 修复 | ✅ 已完成（v0.13.0） |
| P4 Sketcher | ✅ 已完成（v0.14.0） |
| P5 Spreadsheet | ✅ 已完成（v0.15.0） |
| P6 PartDesign | ✅ 已完成（v0.16.0） |
| P7 Assembly（可选） | ✅ 已完成（v2.2.0：fc_assembly，9 种关节 + 驱动 + explode；Gears/Belt/RackPinion/Screw 用 fc_rt_do 兜底） |
| P8 v1.0 | ✅ 已完成（v1.0.0；npm 已发布） |

---

*最后更新：2026-12-22 · v3.1.1（headless 双通道 + 零件库）· 历史计划依据 ROADMAP e74e0fd*
