# dsh-freecad-plugin 详情（v2.10.0）

DSH × FreeCAD 直连插件：让 AI agent 通过 37 个 `fc_*` 工具直接驱动本机 FreeCAD 做参数化建模、仿真与交付。
v2.0.0 已彻底移除 TechDraw 工程图导出 / 尺寸标注 / DXF 导出（原 33 工具 → 30），并新增 fc_launch 启动诊断 / 拉起（→ 31）；v2.1.0 新增 fc_measure 测量 / 干涉检查（→ 32）；v2.1.1 修复 daemon 看护误杀长任务（有在途请求时跳过探活）；v2.2.0 新增原生装配 `fc_assembly`（→ 33，13 读 + 20 写）；v2.2.1 修复 `fc_assembly drive` 的 Revolute 角度回绕误判（195° 读回 −165° 不再算失败）；v2.2.2 修复 `fc_assembly` 关节引用只 1 子元素、重开文档刷 invalid-reference 警告（补全为 element+vertex）；v2.3.0 新增外壳生成契约 op `fc_enclosure`（→ 34，13 读 + 21 写）：板子尺寸 → 自动出盒 + 卡扣，五关验收判据；v2.4.0 新增 `BOARD_PRESETS.rpi5`（官方 STEP 实测接口布局）+ `usb_stack` 开孔 + 预设可给 cav_z + 接口带高计入板厚（腔高不够直接报错）+ 修 rpi4b 左右镜像；v2.5.0 新增 `BOARD_PRESETS.zero2w`（Raspberry Pi Zero 2 W：65×30、孔距 58×23、板厚 1.6）+ `mini_hdmi` / `micro_usb` 开孔，工具数仍 34；v2.6.0 造型优化：接口按真实高度独立开窗（圆角 + 外口倒角）、外竖边圆角 + 接缝/底边/顶边倒角、默认双卡扣 + 指槽；v2.6.1 质量门 / 诊断 / 事务纠偏：`fc_enclosure` 五关判据改用真实几何（fit 实测间隙·干涉·z 净空、holes 要 4 孔且中心对、snap 逐边咬合、mesh 纳入自交/非法点/坏面、audit 要体积 > 0）、`fc_assembly drive` 按关节 JCS 局部轴量转角（components 带 quaternion / axis_angle）、写操作统一事务回滚（回执带 rolled_back / 实际对象名）、`fc_health` 能力矩阵与 addon 探测顺序修正（版本化目录优先）；v2.7.0 参数可靠性：`fc_enclosure` host 层参数校验（数值有限为正 / ports 形状·边界·重叠 / snap 带冲突 → `INVALID_ARGS`），`fc_enclosure` / `fc_sketch` / `fc_spreadsheet` / `fc_partdesign` 可选 `timeout`（默认 300s / 上限 1800s）并保留 `still_running` 的 `task_id`，RPC 子进程 stdout/stderr 用 `StringDecoder` 增量解码修复多字节 UTF-8 截断。v2.8.0 常用建模能力补齐：`fc_partdesign` 新增 `pattern_kind=polar`（PolarPattern 圆周阵列：angle 总角度默认 360 + occurrences；FreeCAD 26.3 实测 Angle=360 按 occurrences 均布、部分角度含两端点），法兰螺栓孔不再需要 `fc_rt_do` 裸写；`fc_export` 新增 iges / brep（走 `Part.export`，回读 `Part.read`——IGES 曲面制豁免实体体积、BREP 严格体积同 step）；`fc_assembly` 的 9 种关节全部有 e2e smoke（Parallel 标 experimental：强制力依赖初始位形；Perpendicular 不能处理两 JCS 平行的初始位形），工具数仍 34。v2.9.0 无头通道：`fc_headless` spawn 独立 freecadcmd 进程跑脚本（→ 35，13 读 + 22 写）——批处理 / CI / 无桌面会话；`FC_HL_JSON` 标记协议 + harness（gbk→utf-8 reconfigure / base64 内嵌 / 异常兜底——freecadcmd 未捕获异常 exit code 仍是 0，失败检测只认结果标记）；stl / 3mf 走 MeshPart 网格路径（`Part.export` 不支持网格格式）；glb / 截图 / 选择 / ShapeColor 仍 GUI-only；`freecadcmd doc.FCStd script.py` 先开文档再跑脚本（文档名 = 文件名干）；不经 addon，不受 access_policy 限制；fc_health 能力矩阵加 headless 行 + config.freecadCmdExe。v2.10.0 恢复 TechDraw 工程图（GUI 通道）：`fc_techdraw_export`（建页 + 投影视图 → PDF/SVG，标题栏回填 / `page` 复导出）+ `fc_techdraw_dimension`（DrawViewDimension：Distance / DistanceX / DistanceY / Radius / Diameter / Angle / Angle3Pt，0 基子元素 refs）；DXF 仍不在工具面；工具面 → 37（13 读 + 24 写）。

## 架构

```
DSH host（Node, index.js）
   │  ctx.tools.register(defineTool(...))
   ▼
lib/rpc.js —— 持久 daemon 优先，一次性 spawn 回退
   ▼
runtime/fc_rpc_daemon.py（常驻，行 JSON 协议）/ fc_rpc.py（一次性）
（均为 xmlrpc.client，纯 stdlib）
   ▼  XML-RPC http://127.0.0.1:9875
FreeCADMCP addon（FreeCAD 26.x 内，GUI 线程分发）
```

Node 没有内置 XML-RPC，所以走 Python helper 子进程。v0.4.0 起优先走**持久 daemon**：
每个 host:port 一个常驻 `fc_rpc_daemon.py`，行分隔 JSON 请求/响应、id 关联并发，
每调只剩 RPC 往返（~10-50ms）；daemon 起不来时自动回退一次性 `fc_rpc.py`（~200-400ms，
解释器启动占大头）。两条路径语义一致、都不抛异常，且各有超时闸——任何一侧卡死都不会拖住 agent。
daemon 随宿主进程退出而退出（stdin EOF），崩溃后下次调用自动重建。
v0.6.0 起 daemon **每请求一线程**并发处理（addon 服务器是 ThreadingMixIn，本就支持并发）：
非 GUI 方法（ping / get_rpc_status / get_async_status / get_task_status / get_parts_list）
不再被长 execute_code 阻塞——重活跑着的同时，fc_health / fc_scene_info 等读取即刻返回。

## 前置条件

1. FreeCAD 26.x 已安装并启动。
2. FreeCADMCP addon 已装入**版本化**配置目录：`%APPDATA%\FreeCAD\v26-3\Mod\FreeCADMCP`
   （注意：根目录 `FreeCAD\Mod` 不会被扫描，这是踩过的坑）。
3. addon 自动启动 RPC：`%APPDATA%\FreeCAD\v26-3\freecad_mcp_settings.json` 里 `auto_start_rpc: true`。
4. 系统里有 Python 3.10+（探测顺序：config.python → FC_PYTHON → 常见安装路径 → PATH）。

## 工具

| 工具 | 说明 | 读/写 |
|---|---|---|
| `fc_health` | RPC 可达性、addon/协议版本、持久 daemon 状态、GUI dispatch 状态、异步任务数、访问策略、配置是否需重启、FEM 工具链（ccx/gmsh）、零件库、超时上限、Python 路径 + **能力矩阵**（rpc / gui_dispatch / sync_exec / async_jobs / viewport / fem / parts / launch / export / access + 每工具 ok·degraded·unavailable·unknown，缺失给 detail+fix） | 读 |
| `fc_launch` | FreeCAD 启动诊断 / 拉起：探 host:port + ping addon；launch=false 只诊断（FreeCAD.exe + addon 安装探测），launch=true detached 拉起并等就绪（就绪 / 端口开但 addon 不应答 / 端口没开 三态回执）；进程不受插件管理 | 读 |
| `fc_scene_info` | 打开的文档 + 每文档对象数量/类型分布/前 15 个名字 | 读 |
| `fc_rt_do` | GUI 线程执行 Python（print 回传；可选 timeout / rollback） | 写 |
| `fc_rt_see` | 活动视口截图（标准视角/对焦对象/限定文档）→ 图像附件；帧去重（同画面不重复附，force=true 强制） | 读 |
| `fc_audit` | 带 Shape 对象体检：valid/实体/体积/面积/包围盒/面数 + PASS/WARN/FAIL | 读 |
| `fc_export` | glb / step / stl / 3mf / iges / brep 导出（STL 精度 linear/angular_deflection 可调），回执含绝对路径 + bytes + md5；**默认回读校验**（重开文件报 exists/valid/solids/volume/bbox，与源比对；step / brep 严格体积，iges 曲面制豁免实体体积；失败 `EXPORT_VERIFY_FAILED`；verify=false 可跳过） | 写 |
| `fc_rt_do_async` | 后台线程执行重 OCCT 活（立即返回 job_id；写文档走 commit(fn)） | 写 |
| `fc_rt_job` | 异步任务状态轮询（running/done/failed + traceback；不给 job_id = 列全部） | 读 |
| `fc_obj_create` | 结构化建对象：TypeId + 属性字典（事务回滚 + 有效性校验 + 受限模式策略） | 写 |
| `fc_obj_edit` | 结构化改对象属性（单事务，失败整体回滚） | 写 |
| `fc_obj_get` | 对象完整序列化（全属性 / Placement / Shape / ViewObject） | 读 |
| `fc_obj_delete` | 删对象（被引用对象会报错） | 写 |
| `fc_selection` | 读用户 GUI 选择锚点（object_name + subelement + position） | 读 |
| `fc_task_status` | 同步 GUI 任务轮询（fc_rt_do 超时后按 task_id 取最终结果） | 读 |
| `fc_snapshot` | 文档备份点（saveCopy 存当前状态，path + bytes + md5 回执） | 写 |
| `fc_restore` | 从快照回滚（自动 pre_restore 安全快照 → 关文档 → 重开快照） | 写 |
| `fc_fem_run` | CalculiX FEM 求解（vonMises/位移摘要；ccx/gmsh 用 FreeCAD 自带二进制） | 写 |
| `fc_parts_list` | 零件库 .FCStd 列表（相对路径；未装库返回空） | 读 |
| `fc_part_insert` | 从零件库插入零件（mergeProject；路径越界拒绝） | 写 |
| `fc_reload_document` | 重开文档拾取外部改动（重开按文件名干命名） | 写 |
| `fc_comment_create` | 建空间注释（3D 标记 + sidecar 持久化；anchor 不传 = 用 GUI 当前选择） | 写 |
| `fc_comment_list` | 列空间注释（默认不含已解决；可按 status/object_name/thread_id 过滤） | 读 |
| `fc_comment_update` | 改注释正文/类别/状态/解决备注（status 只能 open/resolution_proposed） | 写 |
| `fc_comment_delete` | 删注释（视口标记 + sidecar 记录一并移除） | 写 |
| `fc_comment_confirm` | 确认解决（标记 resolved；须先 resolution_proposed；addon 本意是用户确认） | 写 |
| `fc_audit_mesh` | 网格体检（3D 打印前质量门）：solid(watertight) / 非流形 / 自交 / 非法点 / 邻接 / 朝向 / 分量 / facets / volume / area → PASS / FAIL；object 或 STL path | 读 |
| `fc_measure` | 测量 / 干涉检查：`distance`（对象或 Face/Edge/Vertex 最短距离）· `angle`（边/面夹角 + 锐角）· `diameter`（圆边/圆弧/圆柱面）· `interference`（a+b 或 objects 两两重叠体积，默认 tolerance 1e-6 mm³）；`timeout` 秒（默认 300，上限 1800） | 读 |
| `fc_mesh_repair` | 网格修复：去重去非法点 → removeNonManifolds → fixSelfIntersections → harmonizeNormals → fillupHoles → 新 Mesh::Feature（before/after 体检回执） | 写 |
| `fc_sketch` | Sketcher 约束草图：create / add（geometry: line·rect·circle·arc·point·polyline + constraints）/ set_datum / delete_constraint / status → solve 码 + DoF + FullyConstrained + 冲突·冗余索引 + closed + area（Wire→Part.Face）+ bbox + 清单；`timeout` 秒（默认 300，上限 1800）；`dry_run=true` 预检回滚 | 写 |
| `fc_spreadsheet` | Spreadsheet 参数表：create / set（cells + alias + 公式）/ status / bind（对象属性 ← 表达式）/ unbind → 每格 contents/value/alias + used_range + state + errors + 表达式引用清单；`timeout` 秒（默认 300，上限 1800）；`dry_run=true` 预检回滚 | 写 |
| `fc_partdesign` | PartDesign 特征树：create_body / add_feature（pad / pocket / fillet / chamfer / pattern）/ status → valid / solids / volume / area / bbox / tip / group；pattern 支持 `pattern_kind=linear`（间距阵列）与 `pattern_kind=polar`（PolarPattern 圆周阵列：angle 总角度默认 360 + occurrences，默认轴 Body Z_Axis）；失败事务回滚（openTransaction → abortTransaction，无残留）；`timeout` 秒（默认 300，上限 1800）；`dry_run=true` 预检回滚 | 写 |
| `fc_assembly` | 原生装配 Assembly（Ondsel 求解器）：create / add_part（移入或 App::Link）/ ground / add_joint（9 种：Fixed·Revolute·Cylindrical·Slider·Ball·Distance·Parallel·Perpendicular·Angle；显式 JCS：point + Z 轴 + 可选 x_axis；ref 默认 Face1）/ solve / status / drive（Revolute 角度 deg · Slider 距离 mm）/ release / suppress / delete / explode / resume → solve 返回码 + components + joints；自动 heal 重开后损坏的关节 ViewObject.Proxy；Parallel 为 experimental（强制力依赖初始位形）、Perpendicular 不能处理两 JCS 平行的初始位形（见 LIMITATIONS）；`dry_run=true` 预检回滚 | 写 |
| `fc_enclosure` | 外壳生成契约 op：板子尺寸 → 自动出盒 + 卡扣，一次调用自带五关验收判据（fit / holes 实测孔距 / snap 抬盖测试 / audit / mesh）；board 预设名（rpi4b / rpi5 / zero2w，预设带 cav_z）或 board_w/h + mount_pitch_x/y + ports（含 usb_stack 叠层 / mini_hdmi / micro_usb）；closure: snap（悬臂卡扣，45° lead-in 斜坡 + undercut 卡肩）/ press（压合唇）；内建 z 带避让（实际开孔包络，腔高不够报错）；v2.6.0 造型：接口独立开窗（port_clearance / port_fillet / port_chamfer）、外圆角（corner_radius）+ 接缝倒角（seam_chamfer）+ 底/顶倒角、双卡扣（snap_sides auto/显式）+ 指槽（finger_notch / notch_width / notch_height）；v2.7.0 host 参数校验（数值有限为正 / ports 形状·边界·重叠 / snap 带冲突 → INVALID_ARGS）+ `timeout` 秒（默认 300，上限 1800）；`dry_run=true` 预检回滚 | 写 |
| `fc_headless` | 无头通道（v2.9.0）：spawn 独立 freecadcmd 进程跑 Python（code 内联或 script 文件路径，二选一；doc 可选 .FCStd 先开文档再跑）。无 GUI / 无视口 / 不占 GUI 线程——批处理 / CI / 无桌面会话；脚本调 `fc_hl_emit({...})` 回结构化结果，harness 内置 gbk→utf-8 + base64 内嵌 + 异常兜底（exit code 不可信，失败检测只认 `FC_HL_JSON` 标记）；传输失败按 kind 分支（`HEADLESS_CHANNEL` / `HEADLESS_TIMEOUT` / `HEADLESS_NO_RESULT` / `HEADLESS_SPAWN`）；截图 / 选择 / ShapeColor / glb 无头不可用（ViewObject 恒 None / ImportGui 拒载）；stl / 3mf 走 MeshPart 网格路径；不经 addon 不受 access_policy 限制；`timeout` 默认 300s / 上限 1800s；探针结论见 `skills/freecad-modeling/references/headless.md` | 写 |
| `fc_techdraw_export` | TechDraw 工程图（v2.10.0 恢复，GUI 通道）：建页（默认 ISO A4 横版模板，带图框 + 标题栏）+ 投影视图（views: front/back/top/bottom/left/right/iso，按象限铺开）→ 导出 PDF/SVG；自动回填标题栏（图名 / 日期 / 比例）；`page` 给定时复导出已有页面（忽略 objects/views/scale/title/template）；`format` 只支持 pdf/svg；`timeout` 默认 300s / 上限 1800s | 写 |
| `fc_techdraw_dimension` | TechDraw 尺寸标注（v2.10.0 恢复，GUI 通道）：给已有页面的投影视图加 `DrawViewDimension`——`type`: Distance / DistanceX / DistanceY / Radius / Diameter / Angle / Angle3Pt；`refs` 0 基子元素名（如 `Edge0` / `Vertex0,Vertex2` / `Edge0,Edge1`）；`page` / `view` 不给 = 最后一个页面 / 页面上唯一的 DrawViewPart；`x` / `y` 文字位置（不给 = 自动）；`format` FormatSpec（默认 `%.2w`）；`measure_type` Projected / True；`label` 新对象名；加完用 `fc_techdraw_export(page=…)` 复导出 | 写 |

## 回执信封（v2.1.0）

每个 `fc_*` 工具的 `execute` 返回统一形状（不改原有 `text`）：

```json
{ "ok": true, "code": "OK", "text": "✓ …" }
{ "ok": false, "code": "INVALID_ARGS", "text": "✗ format 只支持 …",
  "error": { "code": "INVALID_ARGS", "message": "format 只支持 …", "details": {} } }
```

- `ok`：这次调用是否成功（能按结果继续）。参数错 / RPC 错 / 脚本错 / 质量门 FAIL → false。
- `code`：稳定的大写蛇形结果码；失败时与 `error.code` 相同；成功是 `OK` 或子状态码。
- `error`：仅 `ok=false`；`message` 是 text 第一行；`details` 附 `task_id` / `job_id` / `solve` / `dof` / `mutation_outcome`。
- `text`：原中文渲染不变；`output.render` 在模型可见文本末尾追加一行 `envelope: ok=… · code=…`。
- 码表：`lib/envelope.js` 的 `CODES`。成功子状态：`AUDIT_PASS` / `AUDIT_WARN` / `MESH_PASS` /
  `SKETCH_UNDERCONSTRAINED` / `LAUNCH_READY` / `LAUNCHED_READY` / `NO_DOCUMENTS` / `NO_SHAPES` /
  `NO_MESH` / `NO_PARTS` / `NO_JOBS` / `NO_TASKS`；失败：`INVALID_ARGS` / `RPC_UNREACHABLE` /
  `RPC_FAILED` / `EXEC_FAILED` / `NO_RECEIPT` / `RECEIPT_PARSE_FAILED` / `TIMEOUT_STILL_RUNNING` /
  `RESTRICTED_MODE` / `TRANSACTION_BLOCKED` / `EXPORT_FAILED` / `EXPORT_VERIFY_FAILED` / `FEM_FAILED` / `AUDIT_FAIL` /
  `MESH_FAIL` / `MEASURE_FAILED` / `INTERFERENCE_FOUND` / `SPREADSHEET_FAILED` / `SHAPE_INVALID` / `SKETCH_*` / `LAUNCH_*` / `COMMENT_FAILED` /
  `OBJECT_FAILED` / `TOOL_INTERNAL_ERROR` / `TOOL_FAILED`。
- 分类在 `guardToolExecute` 统一出口（`applyEnvelope`，纯函数）；查询类工具（`fc_rt_job` /
  `fc_task_status` / `fc_audit*`）报告「被查对象失败」时 `ok` 仍可为 true——结论看 `code` / `text`。

## 配置（cordis.patch.yml config 段，全部可选）

| 键 | 默认 | 说明 |
|---|---|---|
| `rpcHost` | `127.0.0.1` | addon RPC 地址 |
| `rpcPort` | `9875` | addon RPC 端口 |
| `python` | 自动探测 | Python 解释器绝对路径 |
| `exportsDir` | `~/Documents/freecad-exports` | fc_export 未指定 path 时的落盘目录 |
| `freecadExe` | 自动扫描 | fc_launch 拉起用的 FreeCAD.exe 绝对路径（缺省扫 Program Files / Program Files (x86) / `%LOCALAPPDATA%\Programs` 下 `FreeCAD*\bin\FreeCAD.exe`） |
| `freecadCmdExe` | 自动推导 | fc_headless 无头通道用的 freecadcmd.exe 绝对路径（缺省：config → `FC_FREECAD_CMD` → freecadExe 同目录 → 安装目录扫描；探测不到时 fc_headless 回 `HEADLESS_CHANNEL` + 修法） |

## 故障排查

- **fc_health 报 connection refused**：FreeCAD 没开，或 addon 没起 RPC。用 `fc_launch` 诊断 / 显式拉起（launch=true），或手动启动 FreeCAD；
  检查 `freecad_mcp_settings.json` 的 `auto_start_rpc`。
- **fc_health 报无法启动 Python**：设置 config.python 为绝对路径，或设环境变量 FC_PYTHON。
- **fc_rt_see 返回空**：先看活动子窗口——重载后它可能停在图纸页
  （`TechDrawGui::MDIViewPage`，无 `saveImage`），不是「没文档」。v0.10.1 起：
  `fc_reload_document` 后自动切回 3D 视图；`fc_rt_see` 空回执时也会自动 heal
  （`FreeCADGui.activateView("Gui::View3DInventor", False)`）重试一次。仍失败才考虑：
  文档没打开 / FreeCAD 最小化无显示视口 / `doc_name` 不是当前活动文档。
- **execute_code 超时**：任务可能仍在 GUI 线程跑——回执带 task_id，`fc_health` 看 quiescent，别堆积重试；重活改 `fc_rt_do_async`。`fc_measure` 可传 `timeout`（秒，默认 300，上限 1800）放宽预算（45 对齿轮干涉实测 121s）；`fc_sketch` / `fc_spreadsheet` / `fc_partdesign` / `fc_enclosure` / `fc_techdraw_export` / `fc_techdraw_dimension` 也支持 `timeout`，超时回执为 `TIMEOUT_STILL_RUNNING` 并保留 `task_id`。
- **长任务报 RPC_FAILED 但任务其实成功**（v2.1.1 已修）：旧版 30s 看护的 3s ping 会被长 execute_code 占着的 GIL 挡住 → daemon 被误退役 → 等结果的调用报 `RPC_FAILED`（任务仍在 addon 里跑完）。现在 `pingDaemons()` 遇到有在途请求就跳过这一轮探活；若在旧版仍遇到，用 `fc_task_status` 按 task_id 取回结果，别重跑。

## 测试

四层验证（任何断言失败都 `exit 1`，绿灯 = 全链路绿）：

- `tests/unit.mjs` —— **纯函数层**（无需 FreeCAD，秒级）：scripts.js 各脚本生成器的字符串正确性
  （pyLit / 格式分支 / 精度注入 / 标记行）+ skill.js frontmatter 解析 + 出口消毒门 + 生成脚本
  `python -m py_compile` 语法门 + fc_launch 支撑层（探端口 / exe 探测 / 回执格式化）+
  统一回执信封分类（`lib/envelope.js`）、导出回读 / dry_run / 测量 / 能力矩阵、daemon 看护（busy 跳过 / 不误杀）、fc_measure timeout 预算、**fc_assembly**（JCS / 驱动 / heal / 回执 / 新码）、**fc_enclosure** 判据与 v2.6.1 纠偏（质量门 / 轴量测 / 事务 / 探测顺序）、v2.7.0 host 参数校验 / timeout 预算 / still_running / UTF-8 增量解码、v2.8.0 PolarPattern / IGES·BREP 导出分支、v2.9.0 **headless 通道**（标记解析 / base64 内嵌往返 / 候选优先级 / 缓存 / 假 spawn 三路径）、v2.10.0 **TechDraw 工程图**（建页 / 视图 / 导出 / 切回 3D / 尺寸标注脚本），**180 断言**。
- `tests/host.mjs` —— **工具面层**（无需 FreeCAD）：`createToolSpecs` 的 37 个工具注册契约、参数校验、
  超时预算 + v2.8.0 pattern_kind / iges / brep 契约 + v2.9.0 fc_headless 参数校验 / 回执折算（注入 headlessImpl）+ v2.10.0 fc_techdraw_export / fc_techdraw_dimension 参数校验 / 回执解析 / timeout 透传，**37 断言**。
- `tests/docs.mjs` —— **文档一致性**（无需 FreeCAD）：README / SKILL / locale / package / 矩阵
  与工具面一致，并从 VERSION + manifest 推导当前状态（含 market-entry.json），**17 断言**。
- `tests/e2e.mjs` —— **通道 + 脚本层**（需 FreeCAD + addon RPC，约 2-4 分钟含 FEM 求解）：
  建模 / 体检 / 六格式导出（含回读校验，v2.8.0 加 iges / brep）/ 测量 / 异步 / 结构化对象 / FEM / 快照-恢复 / 零件库 / 重载 / 注释 / 网格 /
  草图 / 参数表 / 特征树（含 pattern 间距 / PolarPattern 圆周阵列 / chamfer）/ TechDraw 工程图（PDF/SVG + 尺寸标注 + 复导出）/ 法兰盘整包验收（走工具层，圆周阵列已走 fc_partdesign polar）/
  装配 e2e（`tests/e2e-assembly.mjs`：create → ground → add_joint → drive → release → explode → resume，
  含 X/Y/斜轴 Revolute、事务回滚负向用例 + v2.8.0 其余 7 种关节 smoke）/ 外壳 e2e（`tests/e2e-enclosure.mjs`，含自交 / 缺孔 / 单边卡扣 / 板超高负向判据 + v2.7.0 host INVALID_ARGS 负向）/
  无头 e2e（`tests/e2e-headless.mjs`：freecadcmd 子进程七段——Part 布尔 / 异常兜底 / 导出回读（含 glb 边界）/ PartDesign 解析体积 / Assembly 求解挪件 / doc 生命周期 / ViewObject 边界，**全程不需要 GUI**；freecadcmd 探测不到时 SKIP）。

跑法（本机无 node on PATH，用 DSH 的 Electron 当 node）：

```powershell
$env:ELECTRON_RUN_AS_NODE=1
$exe = 'C:\Users\wy\AppData\Local\Programs\DeepSeek Harness\DeepSeek Harness.exe'
& $exe tests\unit.mjs   # 纯函数单测
& $exe tests\host.mjs   # 工具面注册 / 参数 / 超时预算
& $exe tests\docs.mjs   # 文档与工具清单一致性
& $exe tests\e2e.mjs    # 端到端联调
```

也可以用 `npm test`（unit + host + docs，无需 FreeCAD）和 `npm run test:e2e`（端到端）。

覆盖追溯见 `tests/BEHAVIOR_MATRIX.md`（工具 → addon 方法 → e2e/unit 覆盖 + 已知边界）。

## 路线图

见 [`ROADMAP.md`](ROADMAP.md)——大方向、已做什么、接下来做什么（按优先级）、开发注意事项、开发测试流程都整合在那里。

## 与旧桥接插件的关系

`@local/freecad-mcp`（MCP stdio 桥接）已停用备份于
`backups/freecad-mcp-bridge-20261218/`。本插件不依赖它，直接走 XML-RPC。
