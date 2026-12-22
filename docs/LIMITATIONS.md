# 已知限制（LIMITATIONS）

> 报 bug、决定要不要把图纸下厂、评估能不能用于你的场景之前，先读这份。
> 内容全部是实测事实（Windows 11 + FreeCAD 26.3），不是推测。

## 它是什么，不是什么

**是**：让 AI 直接操作本机 FreeCAD 的直连桥接 + 工程交付助手——
真 GUI 实时交互（视口截图 / 选择锚点 / 3D 空间注释）、失败可回滚、数据全留本机。

**不是**：

- **不是全能出图工具。** v2.10.0 恢复了 TechDraw 投影视图 + 尺寸标注 → PDF/SVG；
  **不做 DXF 导出**，也不做剖视 / 局部放大 / 形位公差 / 尺寸链 / BOM。
- **不是 CAD 内核。** 所有几何都靠 FreeCAD 算；FreeCAD 打不开的文件，这里也打不开。
- **GUI 工具不是无头服务。** 截图 / 选择 / GUI 线程执行依赖可见的 FreeCAD GUI（需要 GUI 正在运行；`fc_launch`（launch=true）可代为拉起并等 addon 就绪）。v2.9.0 起有**可选的无头通道**（`fc_headless` → freecadcmd 独立进程）用于批处理 / CI / 无桌面会话——但能力面更窄：无截图 / 选择 / ShapeColor / glb 导出，且**不经 addon、不受 access_policy 限制**。交互建模仍走 GUI 通道；无头通道的探针结论与配方见 `skills/freecad-modeling/references/headless.md`。

## 前提与环境

- GUI 通道：FreeCAD 26.x（26.3 实测）已安装**并正在运行**，FreeCADMCP addon 已配置
  `auto_start_rpc: true`（没运行时 `fc_launch` 可帮助诊断并拉起）。addon 必须装在**版本化**配置目录
  `%APPDATA%\FreeCAD\v26-3\Mod\FreeCADMCP`——装到根目录 `FreeCAD\Mod` 不会被扫描。
  无头通道（`fc_headless`）只要求 FreeCAD **已安装**（freecadcmd.exe 可探测；不需要 GUI 运行）。
- 已验证组合：Windows 11 + FreeCAD 26.3 + DSH Desktop。其他系统 / 版本未验证。
- RPC 是 `127.0.0.1:9875` 单实例；改端口需 addon 与插件两边配置一致。
- `fc_rt_see` 需要可见视口：FreeCAD 最小化到无显示时返回空（会自动重试一次）。

## 执行模型

- `fc_rt_do` 同步占 GUI 线程——执行期间 FreeCAD 窗口卡住是**正常现象**。
  超时回执带 `task_id`（任务可能还在跑），**不要重发**；用 `fc_task_status` 轮询结果。
- **rollback 的边界**：`fc_rt_do rollback=true` 只恢复 undo 可记录的改动；
  Boolean / 删面这类拓扑改动回不去。risky 操作前先 `fc_snapshot`。
- 执行命名空间跨调用持久（变量不用每次重取）——给变量加任务前缀，避免互相覆盖。
- 文档名会净化 / 去重（`My Doc` → `My_Doc`，重名加后缀），后续调用一律用回执里的实际名。

## 导出

- `fc_export` 支持 **glb / step / stl / 3mf / iges / brep** 六种（v2.8.0 加 iges / brep）；2D 工程图走 `fc_techdraw_export`（PDF/SVG，见下节）；DXF 不在当前工具面内。
- STL 是网格化导出（默认线性偏差 0.1 mm / 角度 0.5 rad，可调）；glb 面向展示；iges 是曲面交换（BRep 实体转曲面制）。
- 导出回执含 path / bytes / md5，并**默认重开文件回读校验**：STEP / IGES / BREP 走 `Part.read`，STL / 3MF 走 `Mesh.Mesh`，
  GLB 用临时文档 `Import.insert`；报 exists / bytes / valid / solids / faces / volume / bbox，并与源对象比对。
  校验失败返回 `EXPORT_VERIFY_FAILED`（文件已写出但不要直接交付）。GLB 是展示网格、**IGES 是曲面制（solids=0）**，
  两者不校验实体体积；BREP 保留实体，严格体积校验（同 STEP）。`verify=false` 可跳过回读，但默认交付流程要求校验通过。
- `fc_techdraw_export` 走 FreeCAD GUI 的 TechDrawGui（`exportPageAsPdf` / `exportPageAsSvg`）导出 PDF/SVG——需要 GUI 在线；
  无头通道（`fc_headless`）不能出工程图。

## TechDraw 工程图（v2.10.0 恢复）

- `fc_techdraw_export` 建页（默认 ISO A4 横版模板 + 图框 / 标题栏）+ 投影视图 → 导出 **PDF / SVG**；
  `page` 给定时复导出已有页面。`fc_techdraw_dimension` 给投影视图加 `DrawViewDimension` 尺寸标注
  （Distance / DistanceX / DistanceY / Radius / Diameter / Angle / Angle3Pt）。
- **只做**投影视图 + 尺寸标注 + PDF/SVG 页面导出；**不做** DXF、剖视 / 局部放大 / 形位公差 / 尺寸链 / BOM。
  TechDrawGui 在 FreeCAD 26.3 没有 DXF 导出接口（v0.12.0 的 DXF 走 `Import.writeDXFShape`，v2.0.0 已移除且未恢复）。
- 需要 FreeCAD GUI 在线（可见的 3D 视口 / 活动文档）——`fc_headless` 无头通道不能出图。
- 会在文档里新增 `TechDraw::DrawPage` / `TechDraw::DrawSVGTemplate` / `TechDraw::DrawViewPart` 对象；
  尺寸标注新增 `TechDraw::DrawViewDimension`。
- 标题栏 `EditableTexts` 只写不读（FreeCAD 26.3 读取报 UTF8 错，脚本不读）；导出前脚本会
  `doubleClicked()` + `updateGui()`（否则 PDF 报 Access violation / SVG 为空），导出后自动切回 3D 视图。
- 尺寸标注 `refs` 是 **0 基**子元素名（`Edge0` / `Vertex0`）；`getVisibleEdges()` 在页面未在 GUI 打开前是空的。
  实测配方与坑见 `skills/freecad-modeling/references/techdraw.md`。

## FEM 仿真

- `fc_fem_run` 只做 **CalculiX 线性静态结构**，回执是 vonMises / 位移摘要；
  非线性、热、模态、疲劳都不做。
- 完整的 FEM 模型要先搭好：分析容器 + 材料 + 网格 + 约束（都用 `fc_obj_create` 建）。
  `ConstraintForce` 的 **Force + References + Direction 三件套缺一不可**，缺 References 会被拒。
- 求解占 GUI 线程；长求解显式给 `timeout`（秒）。失败回执带 `working_dir`（.inp / .dat / .frd 排查用）。
- Face 编号（Face1..Face6）不保证固定语义——上约束前先 `fc_rt_see` 或 print BoundBox 确认哪面是哪面。

## 注释与零件库

- `fc_comment_confirm` 本意是**用户自己点**确认解决；AI 不应擅自把用户的注释标成已解决。
- 注释经 sidecar JSON 持久化（不存进 FCStd 文件内部）。
- **删除对象后立刻写注释可能被挡**（FreeCAD 26.3：事务外 `removeObject()` 留下粘性 `HasPendingTransaction`，
  `fc_comment_*` 报 "Finish the current document transaction"）。addon 已于 2026-12-20 补丁根治（删除包事务）；
  旧版本 addon 上遇到时 `fc_reload_document` 重开文档即恢复。
- `fc_parts_list` 读零件库目录；未装 FreeCAD 零件库插件时返回空。插入走 `mergeProject`。

## 原生装配（fc_assembly）的边界

- 只封装 9 种关节：Fixed / Revolute / Cylindrical / Slider / Ball / Distance / Parallel / Perpendicular / Angle；
  Gears / Belt / RackPinion / Screw 耦合关节未封装（用 `fc_rt_do` 兜底）。
- **Parallel 是 experimental**（FreeCAD 26.3 Ondsel 求解器实测）：强制力依赖初始位形——两 JCS 恰垂直且共轴时
  `solve` 返回 0 但**不挪零件**；一般初始位形（如 45°）正确收敛。需要平行约束时用一般初始位形，或改用 Fixed / Revolute。
- **Perpendicular 不能处理两 JCS 平行的初始位形**（FreeCAD `JointObject.preventParallel` 记载的求解器限制）；
  非平行初始位形正确强制垂直。
- 不做 Simulation 时间轴 / 动力学 / BOM。
- 关节 JCS 必须显式给（零件局部 point + Z 轴 + 可选 x_axis），不依赖 UI 面拾取；`ref1/ref2` 默认 Face1 只作锚点。
- 必须先 `ground` 一个零件，否则 `solve` 返回 0 但机构不动。
- 重开文档后 FreeCAD 26.3 的关节 `ViewObject.Proxy` 会坏（int）→ 工具自动 heal（置 None；关节标记不再显示，不影响求解）。
- `drive` 用「Fixed + 把运动件直接放到目标位形 + 必要时小扰动重解」；`solve` 返回 0 但实测值 ≠ 目标 → `ASSEMBLY_DRIVE_FAILED`。
- 详细配方与实测坑见 `skills/freecad-modeling/references/assembly.md`。

## 外壳生成（fc_enclosure）的边界

- 这是**场景生成器**，不是通用外壳黑箱：覆盖「标准板子 + 标准盒 + snap/press 闭合」高频场景；
  异形 / 大量嵌套的外壳回落到素工具（`fc_rt_do` / `fc_partdesign`）。
- 接口按**每个接口自己的真实高度**独立开窗（v2.6.0）：孔顶 = 板上表面 + 接口高度（`PORT_SIZES` 已含连接器名义余量），孔底额外下放 `port_clearance`（默认 0.4 mm）；实际开孔 z 包络与卡扣窗口 z 带自动错开（z 带避让）。
  内腔矮到放不下时报错并给建议值（`内腔太矮：接口开孔带顶 … ≥ 卡扣窗口底 …`）；v2.4.0 起不再用 min() 静默截断。
- 预设：`BOARD_PRESETS.rpi4b` / `rpi5`（板尺寸 / 孔距 / 接口 / 默认 cav_z=27）与 `zero2w`（Raspberry Pi Zero 2 W：65×30、孔距 58×23、板厚 1.6、cav_z=16、三个接口全在 front 长边）；显式参数优先。接口位置 = 板局部坐标：
  `front` = y=0 长边（USB-C / micro HDMI / mini HDMI / micro USB 边），`right` = x=板宽 短边（USB / 网口边）。
- 预设**只切接口开窗**：不含 microSD 卡槽、电源键、摄像头/显示排线、PCIe 排线的单独开孔
  （Pi 5 的 SD 槽 / 电源键在 left 边、板底高度；Zero 2 W 的 microSD 槽在 +x 短边、CSI 排线座在 −x 短边）——需要时用 `fc_rt_do` 补切。
- 顶盖只有 8 条散热槽（不是 Active Cooler 的 60×40 开口）；Pi 5 预设 cav_z=27 能容下官方 Active Cooler（~13.7mm），但没有做专用出风开口；zero2w 预设 cav_z=16（实际开孔包络 [8.6, 13.0]，卡扣窗口带 14.8–17.4），未开 GPIO 排针孔。
- 卡扣默认只保留 **2 个**（v2.6.0）：`snap_sides=auto` 选端口最少的对边（并列取 left/right），也可显式给 `left,right` 等逗号列表；默认在无卡扣边切 8×1.2 mm 指槽（`finger_notch=false` 可关，`notch_width` / `notch_height` 可调）。卡扣臂高度受接口带约束（预设 cav_z=27 时臂约 3.3mm）；要更柔的臂需加高内腔或把窗口挪到无接口的墙。
- 接口开孔尺寸查 `PORT_SIZES` 表（常见接口，含 `usb_stack` 15.0×16.5 单个 USB-A 叠层、`mini_hdmi` 12.0×4.0、`micro_usb` 8.8×3.2）；未知接口类型报错并列出支持项。`port_fillet`（默认 0.8）/ `port_chamfer`（默认 0.4）可设 0 关闭；外口倒角失败会报错并提示设 0。`corner_radius` 自动限制 ≤ wall，`seam_chamfer` 自动限制 ≤ 0.6×wall/floor，避免把角部/顶边壁厚切穿。
- 抬盖测试（判据 ③）是运动学验证（重叠体积随抬升量变化），不模拟材料弹性变形 / 真实插入力。

## 交付包（fc_deliver）的边界

- 只编排 `step` / `stl` 两件套（`formats` 只支持这两个值），不做 GLB / 3MF / IGES / BREP 的交付包；需要时直接用 `fc_export`。
- 只做「体检 → 导出 → 落盘 manifest」的顺序编排：不做签名、版本库、BOM、图纸或包装；manifest 是 JSON 文件，不是发布系统。
- `fc_deliver` 走宿主 Node 侧编排（audit / mesh / export 仍走各自工具与 RPC）；它已纳入 `ADDON_WRITE_TOOLS`，restricted 模式同样阻断。
- 任一步失败即短路并写 `status=failed` 的 manifest；默认（`cleanup_on_failure=false`）**之前阶段已写出的文件不会删除**（例如 STEP 已成功、STL 失败时 STEP 仍在 `out_dir`），每件的 ok / code / path / bytes / md5 / sha256 / verify 都记录在 `exports` 里。`cleanup_on_failure=true` 时只删除本次尝试新建的导出文件，manifest 仍保留，`cleanup.removed` / `cleanup.failed` 可核对；若目标导出文件或 manifest 已存在则前置 `INVALID_ARGS`，不覆盖、不误删已有文件。清理失败不会掩盖原始失败码。
- `fc_deliver_verify` 只读校验 manifest 与文件存在 / bytes / md5 / sha256，不重新体检几何、不验证 CAD 可读性、不导出、不发 RPC；`freecad_version: null` 合法，`strict:false` 仅放宽 @2 新增字段要求，不放过已存在字段的不一致。它只读、restricted 可用，不加入 `ADDON_WRITE_TOOLS`。
- `out_dir` 不可写时回 `DELIVER_OUTPUT_FAILED`，此时 manifest 也无法落盘；`name` 只能是文件名基名（不能含路径分隔符或 `..`）。
- 不是沙箱：导出仍以当前用户权限写文件，`out_dir` 由调用方决定。

## 数据安全

- 快照是**文件级** FCStd 副本（默认 `~/Documents/freecad-snapshots`）；
  恢复前自动做 `pre_restore` 安全快照。**安全快照失败默认中止恢复、不关闭当前文档**（`force=true` 可跳过）。
- `fc_reload_document` 重载前自动做 `pre_reload` 安全快照；失败则中止重载（`force=true` 可跳过）。
- `fc_sketch` / `fc_spreadsheet` / `fc_partdesign` / `fc_assembly` 的写操作包事务，失败回滚；`fc_enclosure` 新建 Base / Lid 对象。五者都支持 `dry_run=true`：
  在文档临时副本上真实执行并校验，原文档不动，回执标 `dry_run: true · 已回滚（未写入文档）`。
- 无遥测、无云端、无网络请求——模型与导出全部留在本机（XML-RPC 只连本机 `127.0.0.1`）。

## 安全边界

- `fc_rt_do` / `fc_rt_do_async` 在 FreeCAD 进程内执行**任意 Python**，权限 = 当前用户权限，**不是沙箱**；
  只应交给可信的 agent / 用户。
- addon XML-RPC（默认 `127.0.0.1:9875`）无认证；`rpcHost` 配成非 loopback 时插件会警告，请只在可信网络使用。
- `fc_headless`（v2.9.0）在 freecadcmd 进程内执行**任意 Python**（权限 = 当前用户权限，不是沙箱），
  且**不经 addon**——addon 的 access_policy / restricted_mode 对它无效，写权限自己负责。

## 已知短板（改进中）

对照 `docs/ROADMAP.md` 与 2026-12-19 竞品调研：

1. 设置页卡片已提供（v2.12.0：freecadExe / freecadCmdExe / python / exportsDir / rpcHost / rpcPort 六项，保存后 volatile 即时生效）；更复杂的 profile 级配置仍走 `cordis.patch.yml`。
2. 无头通道已有（v2.9.0 `fc_headless`），但仍无一键装 FreeCAD 引导；无头通道不支持 glb / 截图 / 选择（GUI-only 能力，见上文与 references/headless.md）。
3. 2D 工程图已恢复（v2.10.0 `fc_techdraw_export` / `fc_techdraw_dimension`，PDF/SVG，需 GUI 在线）；DXF 仍不在工具面内。传统机加工交付仍需 FreeCAD GUI。
4. `fc_measure` 只做基础几何测量（距离 / 角度 / 直径 / 干涉），不做公差链、形位公差或装配 BOM。
