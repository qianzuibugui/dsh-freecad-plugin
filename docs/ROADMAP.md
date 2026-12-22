# dsh-freecad-plugin · 开发指南与路线图

面向**继续开发本插件的人**（包括 AI agent）。回答五个问题：大方向是什么、已经做了什么、接下来做什么、做的时候要注意什么、怎么开发测试。

相关文档分工：

- 用户向使用说明 → [`README.md`](../README.md)、[`docs/DETAIL.md`](DETAIL.md)
- 最新开发计划（v3.0.0 发布与部署，已交付） → [`docs/PLAN-v3.0.md`](PLAN-v3.0.md)
- 历史开发计划（v0.11 → v1.0） → [`docs/PLAN.md`](PLAN.md)
- 建模 / 交付 SOP → [`skills/freecad-modeling/SKILL.md`](../skills/freecad-modeling/SKILL.md)
- 逐版变更 → [`CHANGELOG.md`](../CHANGELOG.md)
- 测试覆盖追溯 → [`tests/BEHAVIOR_MATRIX.md`](../tests/BEHAVIOR_MATRIX.md)

---

## 一、项目定位与大方向

**一句话**：让 AI agent 直接驱动本机 FreeCAD，走通「参数化建模 → 核对 → 几何体检 → 仿真 → 3D 工程交付」的完整闭环；体验对齐 `dsh-blender-plugin`。

**为什么是 FreeCAD**（差异化价值，也是路线图的依据）：

- 参数化 + 特征树（Part / PartDesign / Sketcher / Spreadsheet）——可复算。
- **FEM 仿真**（CalculiX，FreeCAD 自带 `ccx` / `gmsh`）——多数轻量 CAD 桥没有。
- **工程图**（TechDraw，PDF / SVG）——工程交付的 2D 一环；v2.0.0 曾移除，**v2.10.0 已恢复**（`fc_techdraw_export` / `fc_techdraw_dimension`）。
- 零件库、Mesh 修复、CAM、Assembly、BIM——制造链路全。
- 开源免费、Python 脚本驱动、XML-RPC 可直连。

### 长远目标（North Star）

**让 AI 从一句需求出发，独立交付一个可制造、可复算的机械零件工程包。**

判据不是「工具能跑」，而是**端到端交付包能过**（v1.0 验收场景：法兰盘；v2.2.0 工具面 33 个）：

1. **参数化建模**：Sketcher 约束草图 + PartDesign 特征（Pad / Pocket）或 Spreadsheet 参数表驱动；
   改一个参数 → 重算 → 体积 / bbox 断言一致（可复算）。
2. **质量门**：`fc_audit` solid-ok；网格体检（自交 / 非流形 / 薄壁）PASS。
3. **制造文件**：STEP + STL 两件套，回执含 path / bytes / md5。
4. **一条 e2e 断言覆盖整个场景，全绿**；`BEHAVIOR_MATRIX` 无未覆盖工具。

> v1.0 时判据还有「工程图：TechDraw PDF + 尺寸标注」与「DXF」；v2.0.0 移除 TechDraw/DXF 工具（见 CHANGELOG 2.0.0）；v2.10.0 恢复 TechDraw 投影 + 尺寸标注（PDF/SVG），DXF 仍不承诺。

**工程底线**（贯穿始终，不是一次性工作）：

- **结构化**：操作带事务回滚 / 有效性校验 / 受限模式策略，而不是裸脚本。
- **安全**：受限模式 + IP 过滤；写操作可追溯（快照 / 回滚 / 空间注释）。
- **质量门**：导出前体检、e2e 全绿、行为矩阵追溯。
- **打通制造**：网格修复、FEM、CAM（2D 工程图 v2.10.0 恢复；DXF 已移除）。

**里程碑阶梯**（按 §三 路线图的 ★ 优先级推进）：

网格体检修复 → Sketcher / Spreadsheet / PartDesign → Assembly →
**v1.0 端到端交付包验收 + npm 发布** → **v2.0.0 移除 TechDraw/DXF + 新增 fc_launch（31 工具）**。
→ **v2.1.0 导出回读校验 + 能力矩阵 + fc_measure + dry_run 预检（32 工具）**。
→ **v2.1.1 daemon 看护误杀长任务修复（有在途请求时跳过探活）**。
→ **v2.2.0 原生装配 fc_assembly（显式 JCS 关节 / solve / drive / explode，33 工具）**。
→ **v2.2.1 修 fc_assembly drive 的 Revolute 角度回绕误判（按模 360 比较 achieved）**。
→ **v2.2.2 修 fc_assembly 关节引用（补全 element+vertex，消除重开文档 invalid-reference 警告）**。
→ **v2.3.0 新增外壳生成契约 op fc_enclosure（板子尺寸 → 自动出盒 + 卡扣，五关验收判据，34 工具）**。
→ **v2.4.0 新增 `BOARD_PRESETS.rpi5`（官方 STEP 实测接口布局）+ `usb_stack` 开孔 + 接口带计入板厚 + 修 rpi4b 左右镜像**。
→ **v2.5.0 新增 `BOARD_PRESETS.zero2w`（Raspberry Pi Zero 2 W：65×30、孔距 58×23、板厚 1.6）+ `mini_hdmi` / `micro_usb` 开孔**。
→ **v2.6.0 外壳造型优化：接口独立开窗（真实高度 + 圆角 + 外口倒角）+ 外圆角/接缝倒角 + 默认双卡扣 + 指槽**。
→ **v2.6.1 质量门 / 诊断 / 事务纠偏：fc_enclosure 判据改用真实几何、fc_assembly drive 按关节局部轴量转角、写操作统一事务回滚、fc_health 能力矩阵与 addon 探测修正**。
→ **v2.7.0 参数可靠性：fc_enclosure host 层参数校验 + 统一 INVALID_ARGS；fc_enclosure / fc_sketch / fc_spreadsheet / fc_partdesign 可选 timeout + still_running 保留 task_id；RPC UTF-8 增量解码**。
→ **v2.8.0 常用建模能力补齐：fc_partdesign PolarPattern（pattern_kind=polar）；fc_export iges / brep；fc_assembly 9 种关节全 e2e smoke（Parallel 标 experimental）**。
→ **v2.9.0 无头通道：fc_headless + lib/headless.js + e2e-headless（35 工具）**。
→ **v2.10.0 恢复 TechDraw 工程图：fc_techdraw_export + fc_techdraw_dimension（37 工具）**。
→ **v2.11.0 契约收敛：显式 code + 拆单体 + 文档生成 + CI 无头 e2e + P2 收口（37 工具，不加新工具）**。
→ **v2.12.0 交付与模板：fc_deliver 交付包编排 + fc_partdesign template 参数化模板 + DSH 配置页（38 工具）**。
→ **v2.13.0 交付校验：manifest @2 + 只读 fc_deliver_verify + cleanup_on_failure（39 工具）**。
→ **v2.14.0 工程图并入交付 + 模板库 2.0：fc_deliver 可选 drawing（pdf/svg/both）+ plate / standoff 模板（39 工具）**。
→ **v2.15.0 CAM 平面立铣（P2）：fc_cam（face / pocket / profile + G-code 后处理）（40 工具）**。

**非目标**：不做 FreeCAD 全 API 的机械封装（按场景挑工具）；不做没有真实场景的 BIM / CAM 深水；
不为「看起来全」堆工具。

**当前状态**：**v3.1.1** · 40 个工具 · **North Star 验收通过**——一条 e2e（法兰盘）跑通：参数化建模（Spreadsheet 驱动 PartDesign + 改参数重算体积断言）→ 质量门（fc_audit solid-ok + 网格体检 PASS）→ 制造文件（STEP + STL 两件套，默认回读校验）→ e2e 全绿 + BEHAVIOR_MATRIX 无未覆盖。**v2.0.0 移除 TechDraw / DXF，v2.10.0 恢复 TechDraw 工程图（`fc_techdraw_export` / `fc_techdraw_dimension`），DXF 仍不在工具面**；v2.1.0 新增导出回读、`fc_health` 能力矩阵、`fc_measure` 测量/干涉、写工具 `dry_run` 预检。闭环：3D（GLB / STEP / STL / 3MF）；网格体检 + 修复；Sketcher 约束草图；Spreadsheet 参数表；PartDesign 特征树；**原生装配 `fc_assembly`（v2.2.0：create / add_part / ground / add_joint 显式 JCS / solve / drive / release / suppress / delete / explode / resume）**；FEM；空间注释；工程加固（返回出口门 + daemon 看护 + 注册隔离）；v2.1.1 修复 daemon 看护误杀长任务（有在途请求时跳过探活）；v2.2.1 修 `fc_assembly drive` 的 Revolute 角度回绕误判；v2.5.0 新增 `BOARD_PRESETS.zero2w`（Raspberry Pi Zero 2 W：65×30、58×23 孔距、板厚 1.6、cav_z 16 → 外形 70.8×35.8×18.4）+ `mini_hdmi` / `micro_usb` 开孔；v2.6.0 外壳造型优化：接口按真实高度独立开窗（圆角 + 外口倒角）、外竖边圆角 + 接缝/底边/顶边倒角、默认双卡扣 + 无卡扣边指槽；v2.6.1 质量门 / 诊断 / 事务纠偏；v2.7.0 参数可靠性：`fc_enclosure` host 层参数校验 + `INVALID_ARGS`，`fc_sketch` / `fc_spreadsheet` / `fc_partdesign` / `fc_enclosure` 可选 `timeout`（默认 300s / 上限 1800s）并保留 `still_running` 的 `task_id`，RPC UTF-8 增量解码；v2.8.0 常用建模能力补齐：`fc_partdesign` PolarPattern（`pattern_kind=polar`，法兰螺栓孔走工具层）、`fc_export` iges / brep、`fc_assembly` 9 种关节全 e2e smoke（Parallel 标 experimental）；v2.9.0 无头通道：`fc_headless` spawn 独立 freecadcmd 进程跑脚本（批处理 / CI / 无桌面会话；FC_HL_JSON 标记协议 + harness gbk→utf-8 / base64 内嵌 / 异常兜底；stl·3mf 走网格路径；glb / 截图 / 选择仍 GUI-only；不经 addon 不受 access_policy 限制；fc_health 加 headless 行 + config.freecadCmdExe）；v2.10.0 恢复 TechDraw 工程图：`fc_techdraw_export` 建页 + 投影视图 → PDF/SVG（标题栏回填 / `page` 复导出）、`fc_techdraw_dimension` 加 DrawViewDimension（7 种 type，0 基子元素 refs）；走 GUI 通道；DXF 仍不在工具面（见 §二）；v2.12.0 新增 `fc_deliver` 交付包编排、`fc_partdesign action=template` 模板（法兰盘 / L 形支架）与 DSH 设置页配置卡片；v2.13.0 交付校验：`fc_deliver` manifest 升级 `@2`（`requested_formats` / `params` / 每件 `sha256`），新增只读 `fc_deliver_verify` 校验文件存在与 bytes / md5 / sha256，`cleanup_on_failure` 可选清理本次新建文件（默认保留现场）。

---

## 二、已完成（v0.1.0 → v3.1.1）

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
| v2.0.0 | **彻底移除 TechDraw 工程图导出 / 尺寸标注 / DXF 导出**（33 → 30 工具）+ **新增 fc_launch 启动诊断 / 拉起**（30 → 31）；补工具面注册测试 + 文档一致性测试 + 生成脚本 py_compile 门；restore/reload 数据安全；pattern spacing 修正；losslessSanitize 共享引用修复；超时预算对齐；sketch/spreadsheet 事务化；统一 capText；P2 清理 | 31 |
| v2.1.0 | **导出回读校验**（STEP/STL/3MF/GLB 重开并比对）+ **fc_health 能力矩阵** + **fc_measure 测量/干涉** + 写工具 **dry_run 预检**（在临时文档副本执行，原文档不动）；工具面 31 → 32（13 读 + 19 写） | 32 |
| v2.1.1 | 修复 daemon 看护误杀长任务：`pingDaemons()` 在有在途请求（`pending.size > 0`）时跳过探活，探活期间变 busy 也不退役；空闲超时退役语义不变；补 3 条单测（104 → 107）。同场景补强：`fc_measure` 加 `timeout` 参数（默认 300s / 上限 1800s），宿主 `T.measure=HOST_MAX`——45 对干涉实测 121s 不再被 90s 预算截断；单测 108 / host 15 | 32 |
| v2.2.0 | **原生装配 `fc_assembly`**（第 33 个工具，写）：create / add_part（移入或 App::Link）/ ground / add_joint（9 种关节，显式 JCS：point + Z 轴 + 可选 x_axis，ref 默认 Face1）/ solve / status / drive（Revolute deg · Slider mm）/ release / suppress / delete / explode / resume；自动 heal 重开文档后损坏的关节 ViewObject.Proxy；驱动走「Fixed + 直接放到目标位形 + 小扰动重解」；新码 ASSEMBLY_FAILED / ASSEMBLY_SOLVE_FAILED / ASSEMBLY_DRIVE_FAILED；单测 116 / host 16 / 新 e2e-assembly | 33 |
| v2.2.1 | 修 `fc_assembly drive` 的 Revolute 角度回绕误判：yaw 折到 (−180, 180]，drive 195° 读回 −165° 被误判 ASSEMBLY_DRIVE_FAILED → 新增 `_asm_err()` 按模 360 取最短差，`achieved` 报等价角；单测 116 → 117 | 33 |
| v2.2.2 | 修 `fc_assembly` 关节引用只 1 子元素、重开文档刷 "invalid reference" 警告：`migrationScript4` 按 (element, vertex) 访问引用，`ref[1][1]` 越界 → 补全为两截，vertex 取离 JCS 点最近者（局部点先经 `obj.Placement` 转全局再比距）；单测 117 → 118 | 33 |
| v2.3.0 | **新增外壳生成契约 op `fc_enclosure`**（第 34 个工具，写）：板子尺寸 → 自动出盒 + 卡扣，一次调用自带五关验收判据（fit / holes 实测孔距 / snap 抬盖测试 / audit / mesh）；board 预设（rpi4b）或 board_w/h + mount_pitch + ports；closure: snap（悬臂卡扣，45° lead-in 斜坡 + undercut 卡肩）/ press（压合唇）；内建 z 带避让（接口带与卡扣窗口带自动错开）；新码 ENCLOSURE_PASS / ENCLOSURE_FIT_FAILED / SNAP_NOT_ENGAGED / ENCLOSURE_AUDIT_FAILED / ENCLOSURE_MESH_FAILED；单测 118 → 126 / host 17 → 19 / 新 e2e-enclosure | 34 |
| v2.4.0 | **新增 `BOARD_PRESETS.rpi5`**（官方 STEP 实测：front USB-C 11.2 / micro HDMI 25.8、39.2；right eth 10.2 / USB 3.0 叠层 29.05 / USB 2.0 叠层 47.0；cav_z 27.0 → 外形 90.8×61.8×29.4）；新增 `PORT_SIZES.usb_stack`（15.0×16.5）；预设可给 cav_z；接口带高计入板厚（`want = board_t + max_h + 1.0`）且腔高不够直接报错（不再静默截断）；修 rpi4b 预设左右镜像（USB/网口在 right）与坐标；回执 `dims.port_band`；单测 126 → 128 / host 19 → 20 / e2e-enclosure 加 D 段（rpi5 + 实体探针）；工具数仍 34 | 34 |
| v2.5.0 | **新增 `BOARD_PRESETS.zero2w`**（Raspberry Pi Zero 2 W，官方机械图 RP-008358-DS + STEP 实测：65×30、板厚 1.6、孔距 58×23、Ø2.7；front 长边 mini HDMI 12.4 / micro USB 41.4（OTG）/ 54.0（PWR）；cav_z 16.0 → 外形 70.8×35.8×18.4、接口带 [6.4,13.0]）；新增 `PORT_SIZES.mini_hdmi`（12.0×4.0）与 `micro_usb`（8.8×3.2）；单测 128 → 129 / host 20 → 21 / e2e-enclosure 加 E 段（zero2w + 实体探针）；工具数仍 34 | 34 |
| v2.6.0 | **`fc_enclosure` 造型优化**：接口按真实高度独立开窗（`port_clearance` 0.4 / `port_fillet` 0.8 / `port_chamfer` 0.4）；外竖边 `corner_radius` 2.4 + 接缝 `seam_chamfer` 0.5 + 底/顶倒角；默认只保留对边 2 个卡扣（`snap_sides=auto`）+ 无卡扣边 8×1.2 指槽；`dims.port_band` 改为实际开孔包络（rpi4b/rpi5 [8.5,25.4]、zero2w [8.6,13.0]）；回执加 `dims.ports` / `dims.style`；单测 129 → 132 / host 21 / e2e-enclosure 更新 D/E 段；工具数仍 34 | 34 |
| v2.6.1 | **质量门 / 诊断 / 事务纠偏**：`fc_enclosure` 五关判据改用真实几何（fit 板实体 common + 包络 + 四边实测间隙 + z 净空；holes n==4 且中心位置对；snap 逐边咬合；mesh 纳入 self_int / invalid_points / corrupted_facets；audit 体积 > 0）；`fc_assembly drive` 按关节 JCS 局部 Z（四元数）量转角，X / Y / 斜轴 e2e 60° 通过，components 加 quaternion / axis_angle；`fc_health` restricted 下所有写工具 degraded、RPC down 时 fc_launch 不再 unavailable、detectAddonDir 版本化目录优先 + 根目录 fallback 标注；`fc_enclosure` / `fc_assembly` 全部 mutating action / `fc_partdesign create_body` 事务化（solve≠0 / drive_mismatch / 异常 → abort + rolled_back，回执带实际对象名）；docs 由 VERSION + manifest 推导 + market-entry.json 同步；单测 132 → 141 / host 21 / docs 13 → 16；工具数仍 34 | 34 |
| v2.7.0 | **参数可靠性**：新增 `lib/enclosure-args.js` host 层校验（数值有限为正 / 0 仅限明确关闭项 / pilot_dia < standoff_od / 安装孔与接口开窗不越板边 / 同边接口窗口不重叠 / ports 形状 / snap_sides 合法 / snap 窗口带与接口带冲突）→ 统一 `INVALID_ARGS`（不发起 RPC）；`fc_enclosure` / `fc_sketch` / `fc_spreadsheet` / `fc_partdesign` 新增可选 `timeout` 秒（默认 300s，上限 1800s，RPC 预算 = timeout + 15s，`T.model = HOST_MAX` 覆盖最坏值）；execute_code 返回 `still_running` 时保留 `task_id` + `TIMEOUT_STILL_RUNNING` 指引用 `fc_task_status`，不落「无回执」；RPC 子进程 stdout/stderr 改用 `StringDecoder` 增量解码，修复多字节 UTF-8 跨 chunk 截断（`createUtf8Stream`）；单测 141 → 158 / host 21 → 25 / e2e-enclosure 加 F 段 host INVALID_ARGS 负向 + timeout 冒烟；工具数仍 34 | 34 |
| v2.8.0 | **常用建模能力补齐**：`fc_partdesign` 新增 `pattern_kind=polar`（PolarPattern 圆周阵列：angle 总角度默认 360 + occurrences，默认轴 Body Z_Axis；FreeCAD 26.3 实测 Angle=360 按 occurrences 均布、部分角度 Angle/(occ−1) 含两端点），法兰螺栓孔不再需要 `fc_rt_do` 裸写（e2e 法兰段已切到工具层）；`fc_export` 新增 iges / brep（`Part.export` + 回读 `Part.read`——IGES 曲面制豁免实体体积同 glb、BREP 严格体积同 step）；`fc_assembly` 其余 7 种关节（Fixed / Cylindrical / Ball / Distance / Angle / Perpendicular / Parallel）全部 e2e smoke + 几何不变量断言，Parallel 标 experimental（强制力依赖初始位形）、Perpendicular 注明两 JCS 平行初始位形限制（JointObject.preventParallel）；单测 158 → 161 / host 25 → 28 / e2e 六格式导出 + 9m-3 polar + D 段关节 smoke；工具数仍 34 | 34 |
| v2.9.0 | **无头通道**：新增 `fc_headless`（第 35 个工具，写）——spawn 独立 freecadcmd 进程跑 Python（code 内联或 script 文件，二选一；doc 可选 .FCStd 先开文档再跑），批处理 / CI / 无桌面会话；新增 `lib/headless.js`（候选探测 config → FC_FREECAD_CMD → freecadExe 同目录 → 安装目录扫描 / `FC_HL_JSON` 标记解析 / base64 内嵌 harness / one-shot 进程管理）；探针实测（FreeCAD 26.3）：stdout 默认 gbk 且 PYTHONIOENCODING 无效（harness 脚本内 reconfigure + ensure_ascii=True）、未捕获异常 exit code 仍是 0（失败检测只认结果标记）、`doc.FCStd script.py` 文档名 = 文件名干、PartDesign / Assembly 求解 / 事务 / 存盘重开无头可用、glb（ImportGui）/ 截图 / 选择 / ShapeColor GUI-only、stl·3mf 走 MeshPart 网格路径；fc_health 能力矩阵加 headless 行 + `freecadCmdExe` 配置 + references/headless.md（第 9 份）+ e2e-headless 七段（全程不需要 GUI）；单测 161 → 172 / host 28 → 32 | 35 |
| v2.10.0 | **恢复 TechDraw 工程图**（GUI 通道，v2.0.0 曾移除）：新增 `fc_techdraw_export`（建页 + 投影视图 → PDF/SVG，标题栏回填 / `page` 复导出）与 `fc_techdraw_dimension`（DrawViewDimension：Distance / DistanceX / DistanceY / Radius / Diameter / Angle / Angle3Pt，`refs` 0 基子元素名）；`timeout` 可选（默认 300s / 上限 1800s）；DXF 仍不在工具面；references/techdraw.md（第 10 份）+ e2e TechDraw 段；单测 172 → 177 / host 32 → 37 / docs 16 | 37 |
| v2.11.0 | **契约收敛**（不加新工具）：P0 码表 / skill 每次读盘 / LIMITATIONS 纠偏；P1 信封显式化（`lib/receipt.js` 的 ok/fail，37 工具全显式 ok·code）、拆单体（`lib/tools/*` + `lib/scripts/*`）、`lib/manifest.js` + `docs:gen`（4 份文档工具表生成 + docs:check）、description ≤250 字符（14,340 → 6,693）、`fc_health` 降本（T.health 60s / FEM 探测 TTL 5min / GUI 忙跳过）、restricted 能力矩阵同口径、CI 加 `e2e-headless` + `nightly-gui.yml`；P2 TechDraw 页面尺寸按模板推导（A3 420×297 e2e）、`T.asyncLaunch` / `ADDON_WRITE_TOOLS` 改名、fc_headless 同文档并发回执 ⚠、`npm run clean:out`（按时间戳保留最近 N 次）；单测 177 → 189 / host 37 → 40 / docs 17 → 19 | 37 |
| v2.12.0 | **交付与模板**：新增 `fc_deliver`（第 38 个工具，写）——`fc_audit`（须 AUDIT_PASS）→ `fc_audit_mesh`（逐对象 MESH_PASS）→ `step` / `stl` 导出（verify=true 回读）→ `<name>.manifest.json`（schema / 版本 / 时间 / 文档 / 对象 / 体检回执 / 每件 path+bytes+md5+verify），任一步失败短路且 manifest 落盘 `status=failed` + `failure{code,text,details}`；`fc_partdesign action=template` 内置法兰盘（outer_dia / inner_dia / thickness / bolt_count / bolt_circle_dia / bolt_dia）与 L 形支架（length / width / height / thickness / hole_count / hole_dia）参数化模板，host 先校验 + 脚本再校验 + 事务回滚；`fc_audit` 支持 `doc_name`；`fc_export` 成功与 `EXPORT_VERIFY_FAILED` 都带结构化 `result` + `verify`；修复 `fc_audit` 失败路径变量遮蔽与 `fc_launch` 缺 import；新增 DSH 设置页配置卡片（6 字段，volatile 即时生效）；references/deliver.md（第 12 份）；单测 189 → 194 / host 40 → 50 / docs 19 | 38 |
| v2.13.0 | **交付校验**：新增只读 `fc_deliver_verify`（第 39 个工具，14 读 + 25 写）；`fc_deliver` manifest 升级 `deliver-manifest@2`（`freecad_version` / `requested_formats` / `params` / 每件 `sha256`），保持 step/stl 双件套，非法格式指引 `fc_export`；`cleanup_on_failure` 默认 false，true 时目标已存在前置 `INVALID_ARGS`、失败仅删本次新建导出文件且 manifest 保留；`lib/deliver-integrity.js` 校验 schema @1/@2 / status / exports / 文件存在 / bytes / md5 / sha256；单测 194 → 199 / host 50 → 57 / docs 19 | 39 |
| v2.14.0 | **工程图并入交付 + 模板库 2.0**：`fc_deliver` 新增可选 `drawing_format`（none / pdf / svg / both，GUI-only TechDraw）+ `drawing_views` / `drawing_title` / `drawing_scale` / `drawing_template`，manifest `drawing[]`（与 exports 同构，verify=null），失败 `DELIVER_DRAWING_FAILED`；`fc_partdesign action=template` 新增 `plate`（矩形安装板，四角孔 + 可选中心孔）与 `standoff`（圆柱隔柱，实心 / 通孔），host + 脚本双层校验；`fc_techdraw_export` 成功回执带结构化 `result`；`verifyManifest` 扩展校验 `drawing[]`；工具数仍 39（不新增工具）；单测 199 → 203 / host 57 → 64 / docs 19 | 39 |
| v2.15.0 | **CAM 平面立铣（P2）**：新增 `fc_cam`（第 40 个工具，写）——2.5D 平底立铣刀：`face` 面铣 / `pocket` 型腔铣 / `profile` 轮廓铣；stock = model 包围盒；一次调用建 Path Job + 平底刀 ToolController + op + 重算 + 质量门（compute / bounds / post）+ 可选 G-code 后处理落盘（`post` 默认 generic）；新码 `CAM_PASS` / `CAM_FAILED`（stage ∈ doc / model / geometry / compute / bounds / post / script）；「只关注平面立铣」——不做 3D 曲面 / 钻孔 / 螺纹 / 多轴 / 转台 / 槽铣；单测 203 → 206 / host 64 → 68 / docs 19 | 40 |

**通道架构**（贯穿各版本）：

```
DSH host（Node，index.js）
  → lib/rpc.js（持久 daemon 优先，一次性 spawn 回退）
  → runtime/fc_rpc_daemon.py（行 JSON 协议，纯 stdlib xmlrpc）
  → XML-RPC 127.0.0.1:9875
  → FreeCADMCP addon（FreeCAD 26.x 内，GUI 线程分发）
```

**40 个工具**（按读 / 写）：

- **只读（14）**：`fc_health` · `fc_launch` · `fc_scene_info` · `fc_rt_see` · `fc_audit` · `fc_audit_mesh` · `fc_measure` · `fc_obj_get` · `fc_selection` · `fc_task_status` · `fc_rt_job` · `fc_parts_list` · `fc_comment_list` · `fc_deliver_verify`
- **写（26）**：`fc_rt_do` · `fc_rt_do_async` · `fc_obj_create` · `fc_obj_edit` · `fc_obj_delete` · `fc_export` · `fc_snapshot` · `fc_restore` · `fc_fem_run` · `fc_part_insert` · `fc_reload_document` · `fc_comment_create` · `fc_comment_update` · `fc_comment_delete` · `fc_comment_confirm` · `fc_mesh_repair` · `fc_sketch` · `fc_spreadsheet` · `fc_partdesign` · `fc_assembly` · `fc_enclosure` · `fc_cam` · `fc_headless` · `fc_techdraw_export` · `fc_techdraw_dimension` · `fc_deliver`

---

## 三、路线图（接下来做什么）

> 下一阶段执行计划（v2.13 → v3.0.0，交付物 / 验收判据 / 规模 / 依赖）见 [`PLAN-v2.13.md`](PLAN-v2.13.md)；v0.11 → v1.0 历史计划见 [`PLAN.md`](PLAN.md)。

按「价值 / 可行性」排序，★★★ 最该先做。可行性依据是 FreeCAD 26.3 实装的工作台（`Assembly` `BIM` `CAM` `Sketcher` `Spreadsheet` `PartDesign` `Mesh` `MeshPart` `TechDraw` `FEM` …，见安装目录 `Mod\`）。

> 已完成：v2.3.0 `fc_enclosure` 外壳生成契约 op · v2.4.0 rpi5 预设 · v2.5.0 zero2w 预设 · v2.6.0 外壳造型优化 · **v2.6.1 质量门 / 诊断 / 事务纠偏** · **v2.7.0 参数可靠性** · **v2.8.0 常用建模能力补齐（PolarPattern / iges·brep / 关节 smoke）** · **v2.9.0 无头通道（`fc_headless`）** · **v2.10.0 恢复 TechDraw 工程图（`fc_techdraw_export` / `fc_techdraw_dimension`）**。**Assembly 装配已于 v2.2.0 完成**（`fc_assembly`，见 §二）。

### ★★★ v2.13.0 已完成：交付包 2.0（可验证、可清理）

- **已完成**：`fc_deliver` 保持 `step / stl` 双件套（`3mf / glb / iges / brep` 继续走 `fc_export`，不把六格式塞进交付包）、manifest `@2`（新增 `requested_formats` / `params` / 每件 `sha256` / `freecad_version`，保留旧字段）、只读交付校验器 `fc_deliver_verify`（第 39 个工具，读）、可选 `cleanup_on_failure`（默认 `false`，只删本次调用新建的文件）。
- **验收结果**：host fake RPC 覆盖 step/stl / 非法格式指引 `fc_export` / manifest @2 / 校验器各失败分支 / 清理范围；真实 GUI e2e 用 flange 模板 step/stl 交付 → `DELIVER_PASS` → verify pass → 篡改副本失败；工具面 39 = 14 读 + 25 写；单测 199 / host 57 / docs 19。
- **依赖**：无前置依赖；已交付。详见 [`PLAN-v2.13.md`](PLAN-v2.13.md) §2。

### ★★★ v2.15.0 已完成：CAM 平面立铣（P2）

- **已完成**：新增 `fc_cam`（第 40 个工具，写）——2.5D 平底立铣刀平面立铣：`face` 面铣 / `pocket` 型腔铣 / `profile` 轮廓铣；stock = model 包围盒；一次调用建 Path Job + 平底刀 ToolController（直径 / 进给 / 转速）+ op（MillFacing / Pocket / Profile）+ 重算 + 质量门（compute / bounds / post）+ 可选 G-code 后处理落盘（`post` 默认 generic，`gcode_path` 相对路径按 config.exportsDir 解析）；新码 `CAM_PASS` / `CAM_FAILED`（`error.details.stage`）。
- **验收结果**：host fake RPC 覆盖三种 op 成功 / `FC_CAM_ERR` 分阶段 / 非法参数 `INVALID_ARGS` 不发 RPC / still_running；真实 GUI e2e：face / pocket / profile + G-code 落盘 + 几何门负向（pocket depth 15 → 无水平面 → `CAM_FAILED(geometry)`）；freecadcmd 探针沉淀深度语义（MillFacing StartDepth / FinalDepth 绝对 Z + StepDown 分层、PassExtension 清零；Pocket Base = pocket 底面；Profile FinalDepth + Side ∈ Outside / Inside）；unit 206 / host 68 / docs 19。
- **依赖**：无前置依赖；已交付。详见 [`PLAN-v2.15.md`](PLAN-v2.15.md)。「只关注平面立铣」：3D 曲面 / 钻孔 / 螺纹 / 多轴 / 刀路仿真不在工具面；原「v3.0.0 发布与部署」顺延 P3。

### ★★ v2.14.0 已完成：工程图并入交付 + 模板库 2.0

- **已完成**：`fc_deliver` 增加默认关闭的 `drawing_format`（none / pdf / svg / both，TechDraw PDF / SVG，GUI-only，失败 `DELIVER_DRAWING_FAILED` 并短路）+ `drawing_views` / `drawing_title` / `drawing_scale` / `drawing_template`；manifest `drawing[]`（与 exports 同构，verify=null，完整性由 sha256 + `fc_deliver_verify` 负责）；新增 `plate`（矩形安装板，四角孔 + 可选中心孔）与 `standoff`（圆柱隔柱，实心 / 通孔）模板，host + 脚本双层校验 + 事务；`fc_techdraw_export` 成功回执带结构化 `result`；`verifyManifest` 扩展校验 `drawing[]`。
- **验收结果**：drawing 参数校验与失败短路；plate / standoff 非法参数 `INVALID_ARGS` 不发起 RPC、合法模板 1 solid 且体积与解析公式误差 < 0.01 mm³（plate 28121.416 / 带中心孔 34466.9028，standoff 通孔 791.6813 / 实心 942.4778）；真实 GUI e2e 法兰交付 PDF/SVG 进入 manifest 且 verify pass；不启用 drawing 时 v2.13 行为不变；工具数仍 39；单测 203 / host 64 / docs 19。
- **依赖**：基于 v2.13 的 manifest @2 与校验器；已交付。详见 [`PLAN-v2.13.md`](PLAN-v2.13.md) §3。

### ★★★ v3.0.0 已完成的发布与部署（P3）

- `npm run setup:check`（`lib/setup-doctor.js` 纯逻辑 `diagnoseSetup` + `scripts/setup-doctor.mjs` CLI）：10 项只读检查（Node——基线取 `engines.node` 单一真源 / bundle / 版本一致性 / FreeCAD.exe / freecadcmd / Python / addon 目录含 legacy 提醒 / RPC 端口 + addon 应答 / exportsDir / git），FAIL / WARN 各带可执行 fix；`--json`；`DSH_*` 环境变量覆盖；退出码 0 / 1 / 2。不下载、不安装、不改 profile、不访问外网。
- `npm run release:check` 发布门禁（版本三处一致 → `docs:check` → unit / host / docs）+ `scripts/pack-check.mjs`（npm pack 内容门）+ `scripts/changelog-notes.mjs`（发布说明提取）。
- `.github/workflows/release.yml`：仅 `workflow_dispatch`（version 可选 / publish 默认 false）；gates 出 tarball 工件；publish 挂 `npm-release` environment 人工审批 + npm publish + gh release。**绝不因 push / tag 自动发布。**
- `docs/MIGRATION.md`（semver / 升级 / manifest @1→@2 / 发布流程）+ INTEGRATION「GUI nightly 与发布运行手册」+ `docs/PLAN-v3.0.md` 存档。
- **验收结果**：本机 setup:check 9 ok / 1 warn（git 未 push，提醒性质）/ 0 fail；伪造 exportsDir 缺失 → warn、RPC 端口错 → fail + fix + exit 1；`--json` 可解析；release:check 全绿；工具面保持 40；单测 206 → 211 / host 68 / docs 19。已交付。详见 [`PLAN-v3.0.md`](PLAN-v3.0.md)。

### ★★★ v2.12.0 已完成的交付与模板

- `fc_deliver`：一条命令串起几何体检 → 逐对象网格体检 → step/stl 导出（默认两件套，`verify=true` 回读）→ `<name>.manifest.json`；任一步失败短路，manifest 仍落盘 `status=failed` + `failure{code,text,details}`；依赖工具抛异常也折算为失败回执并落盘。
- `fc_partdesign action=template`：`flange`（法兰盘：外径 / 内孔 / 厚度 / 均布螺栓孔）与 `bracket`（L 形支架：底板 / 立壁 / 安装孔）；host 先校验尺寸 / 数量 / 孔位关系，脚本端再校验并包事务，非法参数不发起 RPC 或整笔回滚；回执带 `template` / `params`。
- `fc_audit` 新增 `doc_name` 限定文档；`fc_export` 成功与 `EXPORT_VERIFY_FAILED` 都带结构化 `result` + `verify`；修复 `fc_audit` 失败路径变量遮蔽（失败时不再误报 `TOOL_INTERNAL_ERROR`）与 `fc_launch` 缺 import。
- DSH 设置页配置卡片：6 个字段（freecadExe / freecadCmdExe / python / exportsDir / rpcHost / rpcPort）可编辑，保存后 volatile 即时生效。
- 测试：单测 189 → 194（模板脚本 / formatter / docName / fc_deliver fake RPC 编排 / 失败短路 / manifest / 参数校验）；host 40 → 50（template 参数校验与脚本透传 / fc_deliver 编排与失败路径 / fc_export 结构化 result）。

### ★★★ v2.6.1 已完成的纠偏（质量门先可信）

- `fc_enclosure` 五关判据：fit 用真实几何（板实体 common / 包络 / 四边实测间隙 / z 净空）、holes 要 4 孔且中心对、snap 逐边咬合、mesh 纳入自交 / 非法点 / 坏面、audit 要体积 > 0。
- `fc_assembly drive` 按关节 JCS 局部 Z（四元数）量转角，X / Y / 斜轴 e2e 60° 通过；components 带 quaternion / axis_angle，yaw 保留兼容。
- `fc_health`：restricted 下所有写工具（含 `fc_enclosure` / `fc_export` / `fc_fem_run` / `fc_part_insert`）都 degraded；RPC down 时 `fc_launch` 不再 unavailable；`detectAddonDir` 版本化目录优先，根目录 fallback 明确标注。
- 写操作事务：`fc_enclosure` 建 Base/Lid、`fc_assembly` 各 mutating action、`fc_partdesign create_body` 都包事务；solve≠0 / drive_mismatch / 异常 → abort 回滚，回执带 `rolled_back` / 实际对象名。
- 文档与测试计数同步；`tests/docs.mjs` 从 VERSION + manifest 推导当前状态，并检查 `market-entry.json`。

### ★★ v2.7.0 已完成的参数可靠性

- `fc_enclosure` host 层参数校验：数值有限且为正、ports 形状 / 边界 / 重叠、`snap_sides` 合法、snap 窗口带与接口带冲突 → 统一 `INVALID_ARGS`，非法参数不进入 FreeCAD。
- `fc_enclosure` / `fc_sketch` / `fc_spreadsheet` / `fc_partdesign` 可选 `timeout`（默认 300s / 上限 1800s）；`still_running` 回执保留 `task_id` + `TIMEOUT_STILL_RUNNING`，指引 `fc_task_status`。
- RPC 子进程 stdout/stderr 改用 `StringDecoder` 增量解码，多字节 UTF-8 跨 chunk 不再截坏。
- 覆盖：unit 158 / host 25 / docs 16；e2e-enclosure 加 F 段 host `INVALID_ARGS` 负向；工具数仍 34。

### ★★ v2.8.0 已完成的常用建模能力补齐

- `fc_partdesign` 增加 PolarPattern（`pattern_kind=polar`）：法兰螺栓孔 / 圆周阵列走工具层，不再 `fc_rt_do` 裸写；e2e 法兰段（段 12 ①-7）已切到工具层并保留解析体积断言。
- 其余 7 种关节的 e2e smoke（`tests/e2e-assembly.mjs` D 段）：Fixed / Cylindrical / Ball / Distance / Angle 断言几何不变量；Perpendicular 用非平行初始位形（求解器限制：两 JCS 平行时不收敛，JointObject.preventParallel 记载）；Parallel 标 **experimental**（强制力依赖初始位形：两 JCS 恰垂直且共轴时返回 0 但不挪零件），e2e 用一般 45° 初始位形断言 Z 轴平行收敛。
- `fc_export` 可选 IGES / BREP：与 step 同走 `Part.export`，回读 `Part.read`；IGES 曲面制（solids=0）豁免实体体积校验（同 glb），BREP 保留实体（严格体积，同 step）。

### ★★ v2.9.0 已完成的无头通道

- `fc_headless`（第 35 个工具）：spawn 独立 freecadcmd 进程跑 Python——批处理 / CI / 无桌面会话。code 内联或 script 文件路径（二选一），doc 可选 .FCStd 先开文档再跑（`freecadcmd doc.FCStd script.py`，文档名 = 文件名干）。`fc_hl_emit({...})` 回结构化结果；timeout 默认 300s / 上限 1800s。
- `lib/headless.js`：候选探测（config.freecadCmdExe → FC_FREECAD_CMD → freecadExe 同目录推导 → 安装目录扫描，只缓存命中）+ `FC_HL_JSON` 标记解析（取最后一个）+ base64 内嵌 harness + one-shot 进程管理（StringDecoder UTF-8 / 超时 kill / 临时脚本即删 / 不抛异常折回执）。
- 探针实测沉淀（FreeCAD 26.3，写进 references/headless.md）：stdout 默认 **gbk** 且 PYTHONIOENCODING 无效（harness 脚本内 reconfigure utf-8 + 标记 ensure_ascii=True）；**未捕获异常 exit code 仍是 0**（失败检测只认结果标记）；⚠ 用户源码不能走「JSON 字面量 + json.loads」（Python 解析期还原 \n 破坏编码）——base64 内嵌；PartDesign（Origin + Z_Axis + PolarPattern）/ Assembly 求解（Fixed 关节 JCS 重合挪件）/ 事务 / 存盘重开 / step·brep·iges 无头可用；glb（ImportGui "Cannot load Gui module"）/ 截图 / 选择 / ShapeColor（ViewObject 恒 None，AttributeError）GUI-only；stl·3mf 走 MeshPart 网格路径（Part.export 报 File format not supported）。
- 通道分离的诚实边界：fc_health 能力矩阵加 headless 行（只 existsSync 探测不 spawn）；fc_headless 工具状态只看 headless 探测（RPC 挂了它照样能用）；不经 addon 不受 access_policy 限制（LIMITATIONS 安全边界已注）。
- 覆盖：单测 161 → 172 / host 28 → 32（headlessImpl 注入）/ e2e-headless 七段（Part 布尔 / 异常兜底 / 导出回读含 glb 边界 / PartDesign 解析体积 / Assembly 求解挪件 / doc 生命周期 / ViewObject 边界，**全程不需要 GUI**；freecadcmd 探测不到时 SKIP）；references 第 9 份 headless.md。

### ★★ v2.10.0 已完成的 TechDraw 工程图恢复

- `fc_techdraw_export`（第 36 个工具，写）：建页（默认 ISO A4 横版模板，带图框 + 标题栏）+ 投影视图 → PDF/SVG；views = front/back/top/bottom/left/right/iso（按象限铺开）；自动回填标题栏 FC-Title / FC-Date / FC-SC；`page` 给定时复导出已有页面（忽略 objects/views/scale/title/template）；`format` 只支持 pdf/svg；`timeout` 可选（默认 300s / 上限 1800s）。
- `fc_techdraw_dimension`（第 37 个工具，写）：给已有页面的投影视图加 `DrawViewDimension`——Distance / DistanceX / DistanceY / Radius / Diameter / Angle / Angle3Pt；`refs` 0 基子元素名；`page` / `view` 缺省自动选；`x` / `y` 不给自动放在尺寸几何旁（DistanceX 上移 / DistanceY 右移 / 半径·直径斜向外）；`format` / `measure_type` / `label`。
- 恢复自 v0.9.0 / v0.11.0（v2.0.0 曾随 DXF 一起移除）；**DXF 不恢复**。走 GUI 通道（TechDrawGui 导出）——无头通道不能出工程图。
- 实测坑（FreeCAD 26.3，写进 references/techdraw.md）：导出前必须 `doubleClicked()` + `updateGui()`（否则 PDF Access violation / SVG DrawingContent 为空）；导出后 `activateView("Gui::View3DInventor", False)` 切回 3D；视图 X/Y 在 addView 之后设；标题栏 EditableTexts 只写不读；`getRawValue()` mm、`getText()` 文字；dim.X/Y 页面坐标 vs getLinearPoints() 视图局部坐标；view.X 是 Quantity 取 .Value；`getVisibleEdges()` 需页面已在 GUI 打开。
- 覆盖：单测 172 → 177 / host 32 → 37（含注入 rpc 的回执解析 / timeout 透传 / still_running）/ e2e 新增 TechDraw 段（PDF + 双视图 SVG + 标题栏回填 + 截图恢复 + DistanceX=20 + page 复导出 SVG 文本 "20"）；references 第 10 份 techdraw.md。

### ★★ v2.8.0 待做（等稳定后再评估）

- 事务模板（法兰 / 支架 / 外壳）——等 PolarPattern / 关节 smoke 在真实场景跑稳后再做。

### ★ v3.0.0 部署与自动化（探索，L）

- ~~可选无头通道（`freecadcmd`）用于批处理 / CI；与 GUI 通道分开，不能假装无头也能截图 / 选择。~~ **v2.9.0 已完成**（`fc_headless` + `lib/headless.js` + e2e-headless；通道分离与能力面见 references/headless.md）。
- 配置 schema / 设置页卡片；`freecadExe` 等配置项在 AI-INSTALL 中补全。
- CI 的 Windows self-hosted runner / nightly e2e（无头通道已就位，e2e-headless 不需要 GUI——runner 装 FreeCAD 即可跑）。
- TechDraw 已于 v2.10.0 恢复（`fc_techdraw_export` / `fc_techdraw_dimension`）；DXF 仍不在工具面（v2.0.0 移除），除非用户明确要求，否则不建议在 v2.x 恢复；先把 3D 质量门做可信。

### 工程效率（按需）

- **事务模板**——常用零件（法兰 / 支架 / 外壳）一键起步。
- **配置 schema 校验**——需 contract 层。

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
- `setDatum(index, value)` 接受索引或名字；float 线性尺寸按 mm、角度按 rad；也可传 `FreeCAD.Units.Quantity("30 mm")` / `"45 deg"`。

**PartDesign 特征树（v0.16.0，FreeCAD 26.3 实测）**

- 建 Body：`doc.addObject("PartDesign::Body", name)` → `body.addObject(sketch)` → `PartDesign::Pad`（`Profile` + `Length`）；
  `body.Tip` 跟随最后一个特征，`body.Group` 是特征链。空 Body 的 `Shape.isNull()` 为 True（回执标「空 Body」，不是错误）。
- **Pocket 方向**：XY（底面）草图 + 材料在上方 → 要 `Reversed=True` 才切进材料（ThroughAll 否则切空气 / 切离材料，体积不变或切穿）。
- **Fillet / Chamfer**：`Base = (feature, ["Edge1", …])` 或 `UseAllEdges = True`（不给 base）；边名在**上一个特征**的 Shape 上。
- **LinearPattern**：`Originals = [features]`、`Direction = (axisObj, [""])`、`Occurrences`；
  `Mode="Spacing"` 时 `Spacings = [间距] * (occurrences - 1)`（推荐，语义 = 相邻副本间距）；
  默认 `Mode="Extent"` 时 `Length` 是**总跨度**（实测 Length=30 / Occurrences=4 → Offset=10），不是间距。
  阵列的副本落在实体外时是 no-op（valid、体积不变）——预期行为，不是 bug。
- **事务回滚**：`doc.openTransaction()` → 建特征 → 失败 `doc.abortTransaction()` + `doc.recompute()`；
  失败特征对象被移除、体积 / Tip 不变。前置检查失败（profile 不存在 / 参数缺）在开事务**之前**抛。
- **空 Shape 的 BoundBox 是 ±Infinity** → JSON 不接受，回执折成 `null`。
- **宿主把 `json` 型数组参数（`originals` / `base`）传成 JSON 字符串**（不是真数组）→ `index.js` 先折成数组再给脚本
  （否则 `json.loads` 双重编码成字符串）。

**删除对象与空间注释（v2.0.1，FreeCAD 26.3 实测，探针 9a/9b/10）**

- **事务外裸 `removeObject()` 留下粘性 `HasPendingTransaction=True`**（文档有已提交事务历史时）：
  `commitTransaction()` / `abortTransaction()` 都清不掉（abort 也不恢复对象），之后 addon `_apply_markers`
  检查该标志拒写 → `fc_comment_create/update/delete` 全报 "Finish the current document transaction"。
  唯一可靠恢复 = `fc_reload_document` 重开文档。裸删 + 无先前事务时不触发（探针 5/7/8）。
- **根治**：addon `_delete_object_gui` 删除包事务（open → removeObject → recompute → commit；失败 abort +
  recompute；UndoMode 临时启用并恢复——对齐 create/edit 路径）。状态不再产生，删除成为单条干净 undo 条目
  （探针 9b 实测 HasPending=False）。三份副本同步：`%APPDATA%\FreeCAD\v26-3\Mod`（实际加载）/ 根 `Mod`
  （不被扫描，同步防分叉）/ 源码树 `freecad-mcp-main/addon`。
- **e2e 教训**：旧注释段的删除与注释创建之间隔着 5 个 FEM 对象创建 + 求解，恰好冲掉粘性态——
  「删除后立刻注释」这条真实失败邻接没被覆盖。测试要覆盖**真实调用邻接**，不只是各步功能。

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

⚠ 两个本机实测的坑（2026-12-20）：

- **按名字装会装到 npm 上的旧版**：`install_bundle target=dsh-freecad-plugin` 解析的是 registry（当时是 1.0.0，缺 `@deepseek-ai/dsh-tools`）→ 必须传**本目录绝对路径**才是 `link:` 源。
- **remove_bundle 留下 junction → 下次 install EPERM**：`node_modules\dsh-freecad-plugin` 是指向本目录的 junction，remove 后残留，pnpm 重命名覆盖失败。确认 `LinkType=Junction` 且 Target 是本目录后，用 `cmd /c rmdir <junction>` 只删链接（不动源码），再 install。

**四层验证**（任何断言失败 `exit 1`，绿灯 = 全链路绿）：

- `tests/unit.mjs`——**纯函数层**（无需 FreeCAD，秒级）：`lib/scripts.js` 各脚本生成器的字符串正确性 + skill frontmatter 解析 + 出口消毒门 + 生成脚本 `python -m py_compile` 语法门 + 导出回读 / dry_run / 测量 / 能力矩阵 + daemon 看护 + fc_assembly（JCS / 驱动 / heal / 回执 / 新码）+ fc_enclosure 判据与 v2.6.1 纠偏 + v2.7.0 host 参数校验 / timeout 预算 / still_running / UTF-8 增量解码 + v2.8.0 PolarPattern / IGES·BREP 导出分支 + v2.9.0 headless 通道（标记解析 / base64 内嵌往返 / 候选优先级 / 缓存 / 假 spawn 三路径）+ v2.10.0 TechDraw 工程图（建页 / 视图 / 导出 / 切回 3D / 尺寸标注脚本）+ v2.11.0 P2（ADDON_WRITE_TOOLS 口径 / headless 同文档并发 warning / clean:out 规划与执行）+ v2.12.0 fc_deliver 编排（fake RPC 成功 / 失败短路 / 异常落盘 / 参数校验）、模板脚本与 formatter、fc_audit docName 过滤、fc_export 结构化 result + v2.13.0 deliver-integrity（sha256 / md5 / verifyManifest 失败分支）+ v2.14.0 plate / standoff 模板脚本 + verifyManifest drawing[] + v2.15.0 fc_cam 参数校验 / camScript / CAM 码表 + v3.0.0 setup doctor（diagnoseSetup 合成 facts），219 断言。
- `tests/host.mjs`——**工具面层**（无需 FreeCAD）：`createToolSpecs` 的 40 个工具注册契约、参数校验、超时预算 + v2.7.0 timeout / INVALID_ARGS 契约 + v2.8.0 pattern_kind / iges / brep 契约 + v2.9.0 fc_headless 参数校验 / 回执折算（注入 headlessImpl）+ v2.10.0 fc_techdraw_export / fc_techdraw_dimension 参数校验 / 回执解析 / timeout 透传 + v2.11.0 描述 ≤250 字符 / 全工具显式 ok·code / fc_health FEM 缓存 + v2.12.0 template 参数校验 / fc_deliver 编排 / 失败短路 / manifest / fc_export result + v2.13.0 fc_deliver_verify 校验 / cleanup_on_failure 清理范围 / 格式边界 + v2.14.0 drawing 正负向 / plate·standoff 参数校验 / fc_techdraw_export result + v2.15.0 fc_cam 成功 / FC_CAM_ERR 分阶段 / 非法参数 / still_running，69 断言。
- `tests/docs.mjs`——**文档一致性**（无需 FreeCAD）：README / SKILL / locale / package / 矩阵与工具面一致，并从 VERSION + manifest 推导当前状态（含 market-entry.json），v2.11.0 加 manifest 一致性 + docs:gen 无漂移，19 断言。
- `tests/e2e.mjs`——**通道 + 脚本层**（需 FreeCAD + addon RPC，约 2–4 分钟含 FEM 求解）：建模 / 体检 / 六格式导出（含回读校验，v2.8.0 加 iges / brep）/ 测量 / 异步 / 结构化对象 / FEM / 快照-恢复 / 零件库 / 重载 / 注释 / 网格体检修复 / 草图 / 参数表 / 特征树（含 pattern 间距 / PolarPattern / chamfer）/ 法兰盘整包验收（走工具层，圆周阵列已走 fc_partdesign polar）的端到端行为。
- `tests/e2e-assembly.mjs`——**装配层**（需 FreeCAD + addon RPC）：create → add_part → ground → add_joint（Revolute）→ solve → drive → release → suppress → explode → resume → delete，断言 solve 0、yaw、滑块销 x 解析值、回执码 + v2.8.0 D 段其余 7 种关节 smoke（几何不变量）。

**跑法**（本机无 node on PATH，用 DSH 捆绑 node）：

```powershell
$node = "C:\Users\wy\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\node\bin\node.exe"
$base = "<本目录绝对路径>"
& $node "$base\tests\unit.mjs"   # 纯函数单测
& $node "$base\tests\host.mjs"   # 工具面注册 / 参数 / 超时预算
& $node "$base\tests\docs.mjs"   # 文档与工具清单一致性
& $node "$base\tests\e2e.mjs"    # 端到端联调（需 FreeCAD 启动）
```

也可以用 `npm test`（unit + host + docs，无需 FreeCAD）和 `npm run test:e2e`（端到端）；CI 见 `.github/workflows/ci.yml`。

**加新工具的套路**（对齐现有 38 个）：

1. 脚本生成器进 `lib/scripts.js`（结果用 `FC_XXX_JSON` / `FC_XXX_ERR` 标记行回传）。
2. 工具规格进 `lib/tool-specs.js`（`reg` + `output.render` + 超时表 `T`；`index.js` 负责 `defineTool` / `ctx.tools.register`）。
3. `tests/host.mjs` 更新工具 manifest（数量 / 名称 / 参数 / 超时预算）；e2e 加一段断言；`tests/BEHAVIOR_MATRIX.md` 加一行追溯。
4. 同步 `README.md` / `README.en.md` / `docs/DETAIL.md` / `docs/LIMITATIONS.md` / `CHANGELOG.md` / `locale/zh+en.json` / `SKILL.md` / `docs/ROADMAP.md` 的工具数与清单（`tests/docs.mjs` 会校验）。

**工程纪律**（借鉴 [mattpocock/skills](https://github.com/mattpocock/skills)，在本插件实测有效）：

- **TDD 接缝**（加新工具 / 修 bug）：先在工具接缝（e2e 的断言段）写一条**会红的** e2e → 再写 `lib/scripts.js` 脚本 → 变绿。一次一个垂直切片，别先写全测试再批量实现；期望值要来自独立真源（已知正确的字面量 / 规格），别让断言用和代码相同的方式重算（同义反复测试）。
- **调试环**（遇到 FreeCAD 坑 / 回归）：先建一个**能变红的紧反馈环**（一条命令：一段 e2e、或一次 `fc_rt_do` 调用，断言到具体症状）——**环没红之前不提假设**。红了再最小化到最小复现；列 3–5 个可证伪假设并排序；一次只改一个变量；调试日志打 `[DEBUG-xxx]` 标签便于 grep 清理；修复前先用回归测试锁住。FreeCAD 的很多坑就是这样挖出来的。
- **双轴评审**（push / 发布前）：并行开两个子代理审 fixed point 以来的 diff——一轴 **Standards**（仓库规范 + Fowler 异味基线），一轴 **Spec**（是否忠实于 ROADMAP / issue 的意图）。两轴分开报，不混排（一轴过不代表另一轴过）。

**前置条件**（e2e 需要）：FreeCAD 26.x 启动 + FreeCADMCP addon RPC 在 9875（`auto_start_rpc`）+ Python 3.10+。`fc_health` 一次定位是哪层断了。

---

*最后更新：2026-12-22 · v3.1.1 · 40 工具*
