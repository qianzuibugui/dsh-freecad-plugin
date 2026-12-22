# dsh-freecad-plugin 行为矩阵（测试覆盖追溯）

> 当前版本：v2.15.0 · 40 个工具

本插件的测试分**四层**，各自验证不同的东西：

| 层 | 文件 | 验证什么 | 需要 FreeCAD？ |
|---|---|---|---|
| 纯函数层 | `tests/unit.mjs` | 脚本生成的字符串正确性（pyLit / 格式分支 / 精度注入 / 标记行）+ skill frontmatter 解析 + 统一回执信封分类 + 生成脚本 `py_compile` 语法门 | 否 |
| 工具面 / 文档一致性 | `tests/host.mjs` + `tests/docs.mjs` | `createToolSpecs` 的 40 个工具契约（名称 / 参数 / execute / 回执 / 超时预算）+ README / SKILL / locale / package / 矩阵与工具面一致 | 否 |
| 通道 + 脚本层 | `tests/e2e.mjs` | RPC 通道 + 脚本在真实 FreeCAD 里的端到端行为（建模 / 体检 / 导出 / FEM / 快照…） | 是 |
| 工具注册层 | `tests/host.mjs` + `install_bundle` → `applied` | 全部 40 个 `defineTool` 通过宿主 JSON Schema 校验 + fiber 激活；工具名 / 参数 / 回执契约由 host 测试断言 | 否 |

## 跑法

```powershell
$env:ELECTRON_RUN_AS_NODE=1
$exe = 'C:\Users\wy\AppData\Local\Programs\DeepSeek Harness\DeepSeek Harness.exe'
$base = '<本目录绝对路径>'

# 纯函数单测（无需 FreeCAD，秒级）
& $exe "$base\tests\unit.mjs"
& $exe "$base\tests\host.mjs"
& $exe "$base\tests\docs.mjs"

# 端到端联调（需 FreeCAD 启动 + addon RPC，约 2-4 分钟含 FEM 求解）
& $exe "$base\tests\e2e.mjs"
```

两者任何断言失败都 `exit 1`——绿灯 = 全链路绿。

<!-- docs:gen:matrix-tools:start -->
## 工具 → addon 方法 → 覆盖

| 工具 | 底层 addon 方法 | e2e 覆盖 | 备注 |
|---|---|---|---|
| `fc_health` | ping + get_rpc_status（+ femProbe / get_parts_list 探测） | 通道（ping）+ 真会话验证能力矩阵 | 能力矩阵 `lib/capabilities.js` 由 unit 覆盖；探测脚本由 unit 覆盖（femProbeScript）；FEM 探测 TTL 缓存 + GUI 忙跳过由 host/unit 覆盖 |
| `fc_launch` | 无专属 addon 方法——Node 侧 TCP 探端口 + ping（复用通道）+ detached spawn FreeCAD.exe | —（默认诊断不依赖 FreeCAD 已开） | 支撑层 `lib/launch.js` 纯函数由 unit 覆盖；`launch=true` 拉起路径需真 FreeCAD，未做自动化 e2e |
| `fc_scene_info` | list_documents + get_objects | 间接 | get_objects 在对象步骤用到 |
| `fc_rt_do` | execute_code | ✓ build | GUI 线程同步 |
| `fc_rt_see` | get_active_screenshot（空回执时 execute_code 切回 3D 视图重试） | ✓ screenshot | 帧去重在工具层（注册 + 审查）；空回执 → `NO_VIEW` |
| `fc_audit` | execute_code（auditScript） | ✓ audit | v2.12.0：auditScript 支持可选 docName 过滤（fc_deliver 限定文档时复用）；无参仍遍历全部文档 |
| `fc_export` | execute_code（exportScript） | ✓ stl / glb / step / 3mf / iges / brep（默认回读校验） | 精度参数由 unit 覆盖；回读校验覆盖 exists/bytes/valid/solids/volume/bbox；iges 曲面制豁免实体体积、brep 严格体积（e2e 六格式） |
| `fc_deliver` | 编排 fc_audit + fc_audit_mesh + fc_export + fc_techdraw_export（原始 execute）+ Node fs 写 manifest | ✓ host 注入 fake RPC：audit + 逐对象 mesh + step/stl + manifest @2 字段 + cleanup + drawing 正负向；audit / mesh / export / drawing 失败与异常均短路落盘 failed；✓ 真实 GUI e2e（tests/e2e.mjs）：法兰模板 → fc_deliver（含 drawing）→ DELIVER_PASS + STEP/STL/PDF/SVG 落盘 + manifest @2 delivered + verify | host 侧编排，不是 addon 直写方法；已纳入 ADDON_WRITE_TOOLS（受限模式同样拦截）；formats 只支持 step/stl（3mf/glb/iges/brep 用 fc_export）；drawing_format 默认 none（不调用 TechDraw），both 出 pdf+svg，drawing 不做回读（verify=null，完整性由 sha256 + fc_deliver_verify 负责）；cleanup_on_failure 默认 false，true 时目标已存在前置拒绝且只删本次新建文件（含 drawing）；out_dir 默认 config.exportsDir 再退当前目录；timeout 为每件导出 / 工程图预算 20–750s；失败 manifest 保留 failure{code,text,details} |
| `fc_deliver_verify` | Node fs 读 manifest + node:crypto 哈希（verifyManifest） | ✓ host：@1/@2 正向、缺文件 / bytes / md5 / sha256 不符、非法 JSON、失败 manifest；✓ 真实 GUI e2e：step/stl 交付后 verify pass，篡改副本 fail | 只读；isConcurrencySafe=true；restricted 可用；不加入 ADDON_WRITE_TOOLS；manifest 路径必填；strict=true（默认）要求 @2 带 sha256 / requested_formats / params / freecad_version |
| `fc_rt_do_async` | execute_code_async | ✓ async_launch |  |
| `fc_rt_job` | get_async_status | ✓ async_job |  |
| `fc_obj_create` | create_object | ✓ obj_create |  |
| `fc_obj_edit` | edit_object | ✓ obj_edit |  |
| `fc_obj_delete` | delete_object | ✓ obj_delete |  |
| `fc_obj_get` | get_object | ✓ obj_get |  |
| `fc_selection` | get_current_selection_anchor | ✓ selection | 无选择时的失败路径也验证（`NO_SELECTION`） |
| `fc_task_status` | get_task_status | ✓ task_history |  |
| `fc_snapshot` | execute_code（snapshotScript） | ✓ snapshot |  |
| `fc_restore` | execute_code（restoreScript） | ✓ restore |  |
| `fc_fem_run` | run_fem_analysis | ✓ fem_run | 实测求解出结果 |
| `fc_parts_list` | get_parts_list | ✓ parts_list | 本机未装库，验证空列表合法形态（`NO_PARTS`） |
| `fc_part_insert` | insert_part_from_library | — | 库为空无法直接 e2e；注册 + 代码审查（路径越界由 addon 内建校验） |
| `fc_reload_document` | reload_document（+ execute_code pre_reload 安全快照 / 切回 3D 视图） | ✓ reload | 验证重开按文件名干命名 |
| `fc_comment_create` | create_spatial_comment | ✓ comment_create | 对象级锚 + 自由点锚两条 |
| `fc_comment_list` | list_spatial_comments | ✓ comment_list | 默认排除已解决 / include_resolved 含 |
| `fc_comment_update` | update_spatial_comment | ✓ comment_update | propose；直设 resolved 被 addon 拒 |
| `fc_comment_delete` | delete_spatial_comment | ✓ comment_delete | 删除后列表不再出现 |
| `fc_comment_confirm` | confirm_spatial_comment_resolution | ✓ comment_confirm | 须先 resolution_proposed |
| `fc_audit_mesh` | execute_code（meshAuditScript） | ✓ mesh_audit_bad / mesh_audit_good / mesh_audit_after | 坏网格 FAIL（solid false, facets 11）；正常 PASS |
| `fc_mesh_repair` | execute_code（meshRepairScript） | ✓ mesh_repair | before FAIL → after PASS；新 Mesh::Feature；after 仍非 PASS 时回执 code=MESH_FAIL |
| `fc_measure` | execute_code（measureScript） | ✓ measure_setup / measure_distance / measure_angle / measure_diameter / measure_interference_hit / measure_interference_nohit | 距离 / 角度 / 直径 / 干涉；干涉命中 `INTERFERENCE_FOUND`；`timeout` 默认 300s / 上限 1800s，非法值拦截 |
| `fc_sketch` | execute_code（sketchScript） | ✓ sketch_create / sketch_geometry / sketch_constrained / sketch_set_datum / sketch_under / sketch_over / sketch_recover | rect 4 线 → 11 约束 → solve 0 / DoF 0 → set_datum → 面积 600↔1200；欠约束 DoF 1；冲突 solve -4（0 基 conflicting [9,11]）→ 删约束恢复 |
| `fc_spreadsheet` | execute_code（spreadsheetScript） | ✓ sheet_create / sheet_set / sheet_bind / sheet_status / sheet_change / sheet_unbind | create Params → set 3 cells+alias → bind ParamBox（alias 回退 + 显式表达式）→ status 3 条引用 → 改 width 20→50 → recompute → 体积 60000 → unbind |
| `fc_partdesign` | execute_code（partDesignScript） | ✓ pd_create_body / pd_pad / pd_pocket / pd_fillet / pd_bad_pad / pd_rollback / pd_pattern_* / pd_polar_* / pd_chamfer_* + 法兰段①-7（工具层 polar）+ host template 参数校验 / 脚本透传 + v2.14.0 plate / standoff 真实体积断言 | create_body → rect 草图 → pad 6000 → pocket ThroughAll ≈5214.6 → fillet UseAllEdges（变小仍 valid）→ open-wire pad 失败 → 事务回滚无残留；pattern spacing=20/occurrences=3 体积 5748.67 且 Spacings=[20,20]；v2.8.0 polar：圆盘 Ø80×10 + 孔 Ø8 → angle=360/occurrences=4 体积 48254.863 且 Angle/Occurrences/Mode=Extent 回读；chamfer size=1 valid 且体积变小；v2.12.0 template：flange 默认 4 特征 / 1 solid / 体积 41186.28，bracket 默认 5 特征 / 1 solid / 体积 26300.708；v2.14.0 template：plate（四角安装孔 + 可选中心孔）体积 = L·W·T − 4·(π/4·hole_dia²·T) − 中心孔，standoff（实心 / 通孔）体积 = π/4·(outer_dia² − inner_dia²)·height；参数非法 → INVALID_ARGS，不发起 RPC |
| `fc_assembly` | execute_code（assemblyScript） | ✓ `tests/e2e-assembly.mjs`：A.create / add_part / add_link / ground / add_joint / drive90 / drive0 / release / suppress / explode / resume / dry_run / delete / status；A-txn；B 曲柄滑块 drive60 解析式；C 三轴；D 9 种关节 smoke | v2.2.0 显式 JCS + Detach + 9 种关节；drive = Fixed + 目标位形 + 小扰动重解 + achieved 校验；重开后 ViewObject.Proxy 损坏自动 heal；新码 ASSEMBLY_FAILED / ASSEMBLY_SOLVE_FAILED / ASSEMBLY_DRIVE_FAILED；v2.6.1 Revolute 转角按 JCS 局部 Z 量；每个 mutating action 包事务 |
| `fc_enclosure` | execute_code（enclosureScript） | ✓ `tests/e2e-enclosure.mjs`：A.snap（rpi4b → ENCLOSURE_PASS）/ A-neg（自交 / 缺孔 / 单边卡扣）/ A.repeat / A-tall / B.dry_run / C.press / D.rpi5 / E.zero2w / F.host_invalid | v2.3.0 契约 op；z 带避让 + 悬臂卡扣（45° lead-in + undercut 卡肩）+ 抬盖测试；新码 ENCLOSURE_PASS / ENCLOSURE_FAILED / ENCLOSURE_FIT_FAILED / SNAP_NOT_ENGAGED / ENCLOSURE_AUDIT_FAILED / ENCLOSURE_MESH_FAILED；v2.6.0 造型；v2.6.1 五关判据改真实几何；v2.7.0 host 参数校验 + timeout |
| `fc_cam` | execute_code（camScript：Path.Main.Job + ToolController + MillFacing / Pocket / Profile + PostProcessorFactory） | ✓ host fake RPC：三种 op 成功 / 非法参数 INVALID_ARGS / CAM_FAILED 分阶段；✓ 真实 GUI e2e：face / pocket / profile + G-code 落盘 | v2.15.0 P2；「只关注平面立铣」——不做 3D 曲面 / 钻孔 / 螺纹 / 多轴 / 转台 / 槽铣；新码 CAM_PASS / CAM_FAILED（stage ∈ doc / model / geometry / compute / bounds / post / script）；深度语义与枚举值见 lib/scripts/cam.js 头注（freecadcmd 探针沉淀）；G-code 不进 fc_deliver manifest（留后续） |
| `fc_headless` | headlessRun（lib/headless.js，freecadcmd 子进程，不经 addon RPC） | ✓ `tests/e2e-headless.mjs`（全程不需要 GUI）：A.basic / B.exception / C.export / D.partdesign / E.assembly / F.doc 生命周期 / G.viewobject | v2.9.0 无头通道：code/script 互斥 + doc .FCStd 校验（INVALID_ARGS 不 spawn）；FC_HL_JSON 标记协议（取最后一个）；harness gbk→utf-8 reconfigure + base64 内嵌 + 异常兜底；候选探测 config → FC_FREECAD_CMD → freecadExe 同目录 → 扫描（只缓存命中）；传输失败 kind 分支 HEADLESS_CHANNEL / TIMEOUT / NO_RESULT / SPAWN；脚本失败 SCRIPT_FAILED；不经 addon 不受 access_policy 限制 |
| `fc_techdraw_export` | execute_code（techDrawScript，TechDrawGui PDF/SVG） | ✓ `tests/e2e.mjs` 9h 段：单前视图 PDF、双视图 SVG、标题栏回填、导出后截图恢复、`page` 复导出；负向 format / 后缀 / timeout → INVALID_ARGS | GUI-only：需 FreeCAD GUI 在线；无头通道不能出图 |
| `fc_techdraw_dimension` | execute_code（techDrawDimensionScript，DrawViewDimension） | ✓ `tests/e2e.mjs` 9h-4 段：DistanceX（Vertex0→Vertex2）= 20 + text + 自动定位 + page 复导出 SVG 文本 "20"；负向未知 type / 缺 refs / timeout=0 → INVALID_ARGS | GUI-only；refs 0 基；page/view 缺省自动选 |
<!-- docs:gen:matrix-tools:end -->

> **端到端组合验收（法兰盘）**：`fc_spreadsheet` + `fc_sketch` + `fc_partdesign` + `fc_rt_do` + `fc_audit` + `fc_audit_mesh` + `fc_export` → ✓ `flange_build` / `flange_change` / `flange_audit` / `flange_mesh_audit` / `flange_step` / `flange_stl`；参数化建模 + 改参数重算体积断言 + solid-ok + 网格 PASS + STEP/STL 两件套 md5；v2.0.0 起走工具包装层。

## unit.mjs 覆盖（206 断言）

- **auditScript**：FC_AUDIT_JSON 标记 / 遍历文档对象 / 无实体体积 None / 忽略草图·基准·Origin 辅助对象 / isNull 容错
- **exportScript**：step→Part.export+.stp / glb→ImportGui / stl→MeshPart+ld / 3mf→Mesh.export / **iges·brep→Part.export+Part.read 回读（v2.8.0：structure_ok 豁免 iges solids、brep 严格体积）** / 默认精度 0.1·0.5 / 自定义精度注入 / 非法精度落默认 / docName null→None / 字符串 docName / outPath 透传 / objNames JSON / JSON+ERR 标记 / **默认回读校验 + verify=false 跳过**
- **snapshotScript**：标记 + saveCopy + docname None
- **restoreScript**：标记 + open(snap) + snapPath 透传 / force 透传（默认 False）/ 安全快照失败中止守卫
- **reloadSafetyScript**：标记 + saveCopy + 未存盘拒绝
- **femProbeScript**：标记 + ccx/gmsh/home 探测
- **parseSkillFrontmatter**：name/description/body / 去引号 / 缩进续行 / 无 frontmatter / 真实 SKILL.md 合法
- **sanitize.js**：losslessSanitize（NaN / undefined / -0 / ±Infinity / bigint / 循环引用 / 共享引用 DAG 正常复制）+ capText 幂等 + guardToolExecute（良构透传 / 消毒附注 / 异常兜底 / 长回执统一截断）
- **activate3DViewScript**：标记 + activateView
- **meshAuditScript**：标记 + isSolid / hasNonManifolds / hasSelfIntersections 检查 + object / STL path / 精度透传
- **meshRepairScript**：标记 + 修复步骤（removeDuplicatedPoints / harmonizeNormals / fillupHoles）+ newName / stlOut / holeLength 透传
- **sketchScript**：FC_SKETCH_JSON/ERR 标记 + 默认 action status；create/add 的 action·sketch 名透传；geometry/constraints JSON 经 json.loads；set_datum/delete_constraint 的 index·value 透传；六种几何分派（line/rect/circle/arc/point/polyline）+ Part.Face(wire).Area；solve/DoF/FullyConstrained/conflicting/redundant 字段；set_datum 用 FreeCAD.Units.Quantity
- **sketchConstraintSpec**：args 原样透传；命名写法 Coincident {a,b} / Horizontal·Vertical {geo} / DistanceX·DistanceY {geo,pos,value} / Radius·Equal·PointOnObject → args；name 保留（renameConstraint 用）；缺 type / 不认识的写法 → 可读 Error
- **spreadsheetScript**：FC_SPREADSHEET_JSON/ERR 标记 + 默认 action status；create / sheet 名透传；set cells JSON 透传（alias + 公式）；bind object/property/expression 透传 + alias 回退；unbind → clearExpression；回执字段（contents/value/alias/used_range/state/errors/expressions/ExpressionEngine）
- **partDesignScript**：FC_PARTDESIGN_JSON/ERR 标记 + 默认 action status；create_body 的 body 名；add_feature 的 feature/profile/length/type/reversed/midplane/radius/size/angle/originals/spacing/occurrences/direction 透传；pattern 用 Mode=Spacing + Spacings=[spacing]*(occ-1)（相邻间距语义）；**pattern_kind 默认 linear / polar 透传 PolarPattern + Axis + Angle + Extent + 默认轴 Z_Axis + angle (0,360] 校验（v2.8.0）**；unique name 从 Pad001 开始不跳号；事务回滚（openTransaction/abortTransaction）；回执字段（valid/solids/volume/area/bbox/tip/group）
- **assemblyScript（v2.2.0）**：FC_ASSEMBLY_JSON/ERR 标记 + 默认 action status；action/doc/assembly/joints/joint/type/part/point/axis/x_axis/ref/value 透传（JSON 经 json.loads）；JointObject 索引 + Detach + 显式 Placement1/2 + 默认 Face1 + 9 种类型白名单 + `Shape.getElement` 子元素校验；drive 保存基态（FCAsmBaseType / FCAsmDriveSide / FCAsmBasePlacement / FCAsmDriveValue 动态属性）+ Fixed + 绕/沿 JCS 自身 Z（sgn 按驱动侧）+ `G_other × driven_plc⁻¹` 目标位形 + 小扰动重解 + achieved；`_asm_heal` 重开后 ViewObject.Proxy 置 None；create/add_part(移入·App::Link)/ground/add_joint/solve/drive/release/suppress/delete/explode/resume 分支齐全；删除包事务；formatter（solve 码 / components / joints / 无 grounded 警告 / nudged / dry_run）；新码 ASSEMBLY_FAILED / ASSEMBLY_SOLVE_FAILED / ASSEMBLY_DRIVE_FAILED 的 classifyReceipt
- **launch.js（fc_launch 支撑层）**：freecadExeCandidates config 覆盖排第一 / findFreeCADExe 命中 config 路径（source=config.freecadExe）/ formatLaunchReport 各分支（ready·not_running·launched_ready·exe_not_found·addon 不应答·端口没开）/ probePort 对监听端口 true·对关闭端口 false
- **envelope.js（统一回执信封，v2.1.0）**：classifyReceipt 各码分类（OK / INVALID_ARGS / RPC_UNREACHABLE / RPC_FAILED / EXEC_FAILED / NO_RECEIPT / RECEIPT_PARSE_FAILED / TIMEOUT_STILL_RUNNING / RESTRICTED_MODE / TRANSACTION_BLOCKED / AUDIT_PASS·WARN·FAIL / MESH_PASS·FAIL / SKETCH_* / LAUNCH_* / NO_* 空状态 / COMMENT_FAILED / OBJECT_FAILED / EXPORT_FAILED / FEM_FAILED / SHAPE_INVALID / SPREADSHEET_FAILED）/ 分类结果都在 CODES 目录且 ok 一致 / applyEnvelope 不改 text·不改入参·保留 image·失败带 error / details 抠 task_id·solve·dof·mutation / 非回执值原样返回 / override 优先；guard 套信封（成功·失败·异常 TOOL_INTERNAL_ERROR）；renderOne 追加 `envelope: ok=… · code=…` 行
- **dry_run**：sketch / spreadsheet / partdesign 注入 `dry_run=True` + 克隆回滚（`saveCopy` + `FreeCAD.open` + close + setActiveDocument）；默认 false
- **measureScript**：四种 action + 引用解析 + `distToShape` / `tangentAt` / `normalAt` / `_ms_diam_edge` / `_ms_diam_face` / `common(shb)` / tolerance 透传
- **fc_measure timeout 预算**：默认 300s → rpc 315000ms · 显式 600s → 615000ms · 超大值钳到 1800s · 0 / 非数字拦截
- **capabilities.js**：全绿矩阵 / 工具状态 / FEM 缺失降级 / 零件库空降级 / launch 不可用 / 受限模式写工具降级 / RPC 不可达时工具不可用 + fc_health 仍可用
- **capabilities.js（v2.6.1）**：restricted 下 fc_enclosure / fc_export / fc_fem_run / fc_part_insert 等全部写工具 degraded；RPC down 时 fc_launch 用本地 launch 状态（不落 unavailable）
- **launch.js（v2.6.1）**：addonDirCandidates 版本化目录排第一 / detectAddonDir 版本化优先 / isLegacyAddonDir 标注 / 只有根目录时 fallback 并在回执写明
- **enclosureScript（v2.6.1）**：_enc_fit_check / _enc_gap 真实几何探针；_enc_mesh_pass 纳入 self_int / invalid_points / corrupted_facets；holes n==4 + centers；snap per_side / all_sides_engaged；_enc_main 事务 + rolled_back + 实际对象名 + note；enclosureVerdict 的 press / all_pass 映射
- **assemblyScript（v2.6.1）**：Revolute 转角用 rel.Q 的局部 Z（2·atan2(qz,qw)）而非世界 yaw；components 加 quaternion / axis_angle（angle > 180 归一化）；_asm_main 包事务、solve≠0 / drive_mismatch → abort + rolled_back
- **partDesignScript（v2.6.1）**：create_body 也包事务（openTransaction / commitTransaction / abortTransaction）
- **新码与文案**：EXPORT_VERIFY_FAILED / INTERFERENCE_FOUND / MEASURE_FAILED 分类；导出回读 / 测量 / dry-run 文案
- **daemon 看护（rpc.js，v2.1.1）**：有在途请求时跳过探活（不发 ping / 不 kill）· 探活期间变 busy 不退役 · 空闲超时仍退役（回归）
- **enclosure-args.js（v2.7.0）**：rpi4b / zero2w 预设通过并展开全部默认值；显式参数优先 + 数字字符串 + ports JSON + 大小写/分号规范化；缺板参列出缺失项；数值有限为正（负数 / 0 / NaN / Infinity / 布尔 / 空串 / 非数字串拦截）；五个「0 = 关闭」参数允许 0；pilot_dia < standoff_od；安装孔 / 接口开窗越界与同边重叠；相邻贴边不算重叠；snap_sides 合法 / 空 / 非法；snap 窗口带与接口带冲突（建议 cav_z），press 不受限；错误可累计
- **timeout / still_running（v2.7.0）**：resolveExecTimeout 默认 300s / 显式值 / 上限 1800s / 非法值；resolveMeasureTimeout 委托；invalidArgs 统一 `INVALID_ARGS` + ✗ 前缀；stillRunningResult 保留 task_id 并指引 fc_task_status，不落「无回执」
- **rpc.js UTF-8（v2.7.0）**：createUtf8Stream 逐字节喂中文 / ✓ / 4 字节 emoji 不产生 U+FFFD；单个中文字符拆成两半保留未完成字节；字符串 chunk 透传；end() 刷新
- **host.mjs（v2.7.0）**：fc_sketch / fc_spreadsheet / fc_partdesign / fc_enclosure timeout 参数契约 + T.model 预算；三个模型工具非法 timeout → INVALID_ARGS（不发起 RPC）；fc_enclosure 数值 / ports / 越界 / 重叠 / 卡扣边 / snap 带冲突 → INVALID_ARGS（不发起 RPC）
- **host.mjs（v2.8.0）**：fc_partdesign pattern_kind 契约（linear / polar + 描述含 PolarPattern / Z_Axis / (0, 360]）；polar 校验（非法 kind / linear 缺 spacing / angle 越界 400·0 → 拦截不发 RPC；合法 polar → 发 rpc 且脚本含 PolarPattern 分支）；fc_export 接受 iges / brep（注入 rpc：脚本含 Part.export + 分支；path 后缀不一致仍拦截）
- **headless.js（v2.9.0）**：parseHeadlessMarker（无标记 null / 噪声行 / 坏 JSON / 多标记取最后 / 前后空白）；buildHeadlessScript（reconfigure / 标记 / ensure_ascii / 异常兜底 / SystemExit 放行 / 默认 note + base64 往返逐字节一致——中文·引号·换行·反斜杠·三引号）；freecadCmdCandidates（config → FC_FREECAD_CMD → freecadExe 同目录推导 → LOCALAPPDATA 扫描）；findFreecadCmd（命中缓存 + 重置 + 没找到不缓存）；probeFreecadCmd 形状；headlessRun 假 spawn 三路径（标记 / no_result / 超时 kill + doc 参数顺序 + 临时脚本即删 + windowsHide）；通道不可用 → channel 回执 + 修法
- **host.mjs（v2.9.0）**：fc_headless 参数契约（code/script/doc/timeout + isConcurrencySafe=true + T.headless 预算 + 描述关键词）；参数校验 → INVALID_ARGS 不触发无头运行（空参 / 互斥 / doc 不存在 / doc 后缀）；timeout 透传 600s → 600000ms；回执折算（SCRIPT_FAILED 带 traceback / HEADLESS_TIMEOUT 带修法+尾部 / HEADLESS_CHANNEL 带 freecadCmdExe 修法）；fc_health 描述含 headless
- **techDrawScript / techDrawDimensionScript（v2.10.0 恢复）**：标记 FC_TECHDRAW_JSON / FC_TECHDRAW_ERR / FC_DIM_JSON / FC_DIM_ERR；建页 + DrawSVGTemplate + DrawViewPart + 象限布局 + 标题栏回填 + doubleClicked/updateGui + exportPageAsPdf/Svg + 成功/失败两路 activateView 切回 3D；pageName 已有页面模式；views/scale/title/template/outPath 透传；dtype/refs/References2D 透传；x/y 缺省 None + 自动定位（getLinearPoints / getArcPoints / getAnglePoints + view.X Value）；FormatSpec / MeasureType / label / offset 透传
- **host.mjs（v2.10.0）**：fc_techdraw_export / fc_techdraw_dimension 参数契约（含 isConcurrencySafe=false + T.techdraw 预算 + 描述关键词）；非法 format / path 后缀 / timeout / type / refs → 拦截（不发起 RPC）；timeout 透传 600s → 600000ms、默认 300s → 315000ms；still_running 保留 task_id；成功回执解析（FC_TECHDRAW_JSON / FC_DIM_JSON → 文案）；fc_health 能力矩阵 export 行补列 iges / brep

- **receipt.js / envelope.js（v2.11.0 契约收敛）**：ok()/fail() 显式构造信封并校验码表语义（未知码 / ok 语义不符抛 TypeError）；applyEnvelope 尊重显式 ok/code（文本含「为空」也不误判）、显式 details 并入 error.details 且不留在顶层；rpcFailCode（connection → RPC_UNREACHABLE，其余 → RPC_FAILED）；sketchVerdict（solve 0 / -1..-5 / 未知）；commentFailCode（RESTRICTED_MODE / TRANSACTION_BLOCKED / COMMENT_FAILED）；静态扫描 lib/tools + tool-specs 的字面量码 ⊆ CODES；13 个工具族模块无裸 { text } 返回。
- **host.mjs（v2.11.0）**：37 个工具注入假 RPC 后都返回显式 ok/code 且 code ∈ CODES、ok 与码表一致；每个 description ≤ 250 字符（合计 6,693）；fc_health 降本（T.health 60s；FEM 探测 TTL 缓存命中不重复 execute_code；GUI 忙跳过探测、矩阵 fem 保持 unknown）。
- **health / capabilities（v2.11.0）**：FEM 探测 TTL 缓存（命中 / 过期重探 / 失败不缓存 / 无标记 / GUI 忙跳过）；restricted 下 matrix.export / matrix.fem / matrix.parts 与 fc_export / fc_fem_run / fc_part_insert 工具行同为 degraded，fc_parts_list 仍 ok，trusted 同环境恢复 ok。
- **docs.mjs（v2.11.0）**：manifest 与 createToolSpecs 工具面一致（名字集合 / key / 13 读 + 24 写）；4 份文档工具表 == lib/manifest.js 重新生成结果（npm run docs:gen 无漂移）；references 11 份含 enclosure.md。
- **P2 收口（v2.11.0）**：`ADDON_WRITE_TOOLS` = manifest `WRITE_TOOLS` − `fc_headless`（24 = 23 + 1）；headlessRun 同一 `.FCStd` 并发 → 第二个 `meta.warning`（路径大小写归一），跑完计数归零不再 warning；`scripts/clean-out.mjs` 的 planCleanOut / cleanOut——按文件名时间戳 `YYYYMMDD-HHMMSS` 分组保留最近 N 次（含 snapshots 子目录），删旧文件、固定名产物不动、dry-run 不删、keep=0 清空全部带时间戳产物；e2e 新增 A3 模板（`page_w=420 / page_h=297`）断言。
- **fc_partdesign template（v2.12.0）**：flange 默认参数 / 自定义 od=80 idd=30 th=10 n=4 bc=60 bd=8 生成 FlangeDisk + FlangeBore + FlangeBoltHole + FlangeBoltPattern（脚本含 `action = "template"` / `template = "flange"` / `PartDesign::PolarPattern`）；bracket 默认生成 BracketBase + BracketWall + 2×BracketHole；非法模板名 / 非正尺寸 / 内孔越界 / 孔超出外圆 / 孔侵入内孔 / 孔数越界 / 支架高≤厚·厚≥宽 / 孔间距不足 → INVALID_ARGS 且 RPC 0 次；host 合法参数透传（`\"outer_dia\":80` 等）与 `formatPartDesignStatus` 的 `template <name> · params <JSON>` 行。
- **fc_deliver（v2.12.0）**：host 注入 fake RPC 成功编排——audit（`docname = "Doc"`）→ 逐对象 mesh（`obj_name = "Part"` / `"Part2"`）→ step/stl 导出（`fmt = "step"` / `"stl"`、out path、ld/ad、args[1]=300）→ manifest（schema / version / status delivered / doc / objects / audit / mesh[] 逐对象 MESH_PASS / exports[] step+stl OK·verify.ok·bytes>0·md5 32hex / completed_at / 无 failure），调用数 5，`DELIVER_PASS`；`formats=STL` + `linear_deflection=0.05` + `angular_deflection=0.3` + `timeout=600` → 只导 stl、调用数 3、args[1]=600；audit 失败 → `DELIVER_AUDIT_FAILED`、调用数 1、manifest status failed、failure.details.step=audit、audit.code=AUDIT_FAIL、无导出文件；mesh 失败 → `DELIVER_MESH_FAILED`、调用数 2、failure.details.step=mesh、mesh[0] MESH_FAIL；导出 verify 失败 → `DELIVER_EXPORT_FAILED`、调用数 3、failure.details.step=export、exports[0] EXPORT_VERIFY_FAILED·verify.ok=false；audit 抛异常 → `DELIVER_AUDIT_FAILED`、failure.details.code=TOOL_INTERNAL_ERROR、text 含原异常、exports 空；非法 formats（glb / step,stp）/ name（../evil、a/b）/ timeout（10、751）/ 精度（0、-1）→ INVALID_ARGS 且 RPC 0 次。
- **fc_audit / fc_export（v2.12.0）**：fc_audit 生成脚本含 `docname = "Doc"`（doc_name 过滤）；fc_export 成功与 verify 失败都返回结构化 `result.format/path/bytes/md5` 与 `verify.ok`（成功 true、回读失败 false）。
- **deliver-integrity（v2.13.0）**：sha256File / md5File 与标准哈希一致；verifyManifest @2 正向（相对 path 按 baseDir 解析）、@1 兼容（仅 md5）与 @2 严格字段缺失（requested_formats / params / freecad_version / sha256）、strict=false 放宽、文件缺失 / bytes / md5 / sha256 / verify 失败分支、非对象 / 非法 schema / 非 delivered / 空 exports。
- **fc_deliver / fc_deliver_verify（v2.13.0）**：host 注入 fake RPC——step/stl 成功编排断言 manifest @2（freecad_version=null / requested_formats / params / 每件 sha256=sha256File）；formats 非 step/stl → INVALID_ARGS 且文案含 fc_export；cleanup_on_failure=true 失败后删除本次新建 step/stl、保留 failed manifest、cleanup.removed=2；默认 false 保留现场；true 且目标已存在 → INVALID_ARGS 不 RPC、原文件保留；cleanup 失败不掩盖原始失败码（DELIVER_EXPORT_FAILED + cleanup.failed）；fc_deliver_verify @2 正向 pass、同长度篡改 → md5/sha256 mismatch 但不 bytes mismatch、verify 不调用 RPC、isConcurrencySafe()=true、@1 兼容 / 缺文件 missing / 非法 JSON bad_json / 缺参数 INVALID_ARGS、failed manifest not_delivered、@2 缺 sha256 strict 失败 / strict=false 通过。e2e 10d 升级 manifest @2 + verify 正反向（篡改副本）。
- **fc_deliver drawing / plate / standoff / fc_techdraw_export result（v2.14.0）**：host 注入 fake RPC——drawing_format 默认 none 不调用 TechDraw、manifest.drawing=[]；drawing_format / drawing_views / drawing_scale 非法 → INVALID_ARGS 不 RPC；drawing both → manifest.drawing 两条（pdf/svg，verify=null，sha256=sha256File，文件落盘）+ verify checked=4；drawing 失败 → DELIVER_DRAWING_FAILED、manifest failed、cleanup 删本次文件；plate / standoff 非法参数（零 / 负尺寸、孔越界、孔重叠、中心孔碰角孔、内孔 ≥ 外径）逐个 INVALID_ARGS 不 RPC、合法参数脚本透传 `_pd_tpl_plate` / `_pd_tpl_standoff`；fc_techdraw_export 成功回执带结构化 result 且文本格式不变。unit：plate / standoff 脚本生成（模板函数 / 事务 / 参数 / 默认值 / 校验分支）+ verifyManifest drawing[]（与 exports 同构、verify=null 不报错、篡改 sha256/md5 mismatch）。e2e：plate 默认 / 带中心孔、standoff 通孔 / 实心体积 = 解析公式 ±0.01；法兰交付 PDF/SVG 进 manifest 且 verify pass。

## 已知边界（诚实标注）

- **fc_assembly 关节求解器边界（FreeCAD 26.3 实测）**：Parallel 为 **experimental**——强制力依赖初始位形，两 JCS 恰垂直且共轴时 solve 返回 0 但不挪零件（e2e D 段用一般 45° 初始位形断言收敛）；Perpendicular 无法处理两 JCS 平行的初始位形（JointObject.preventParallel 记载的求解器限制）。Gears / Belt / RackPinion / Screw 仍用 fc_rt_do 兜底。
- **工具包装层**（`createToolSpecs` 的解析 / 格式化 / 去重 / 错误折算 / 超时预算）由 `tests/host.mjs` + `tests/docs.mjs` 覆盖；`index.js` 的 `defineTool` / `ctx.tools.register` 注册与 daemon 看护仍由 `install_bundle` → `applied` + 真会话调用验证。
- **fc_part_insert** 无直接 e2e（本机零件库为空）；装了零件库插件后可补一条插入冒烟。
- **fc_launch** 默认诊断路径不依赖 FreeCAD 已开；`launch=true` 拉起路径需真 FreeCAD + addon，未做自动化 e2e（支撑层纯函数已由 unit 覆盖）。
- **fc_rt_see 帧去重** 已按 doc/view/focus 分 key（host 测试检查契约；实际截图去重依赖宿主 attachments 服务，e2e 只验证 RPC 截图）；**fc_health 三项探测** 的工具层逻辑依赖 GUI 状态，无自动化 e2e。
- **dry_run 预检** 的 e2e 覆盖 create 类 action（sketch / spreadsheet / body）：回执标 `dry_run: true` 且原文档无残留对象；`add` / `set` / `bind` 的克隆回滚由 unit + 手动探针覆盖，e2e 可在后续补全。
- **fc_headless 无头通道边界（FreeCAD 26.3 探针实测，v2.9.0）**：无头 ViewObject 恒 None——截图 / 选择 / ShapeColor 等 GUI-only 能力不可用（ShapeColor 直接 AttributeError）；glb 导出不可用（ImportGui 报 "Cannot load Gui module in console application"）；stl / 3mf 走 MeshPart 网格路径（Part.export 报 File format not supported）；freecadcmd stdout 默认 gbk 且 PYTHONIOENCODING 无效（harness 脚本内 reconfigure + 标记 ensure_ascii=True）；未捕获异常 exit code 仍是 0（失败检测只认 FC_HL_JSON 标记）；文件参数打开的文档名 = 文件名干。不经 addon，access_policy / restricted_mode 对它无效。
- **TechDraw 工程图边界（FreeCAD 26.3 实测，v2.10.0 恢复）**：`fc_techdraw_export` / `fc_techdraw_dimension` 走 GUI 通道（TechDrawGui），需要 FreeCAD GUI 在线；`fc_headless` 无头通道不能出工程图（ViewObject 恒 None / ImportGui 拒载）。只做 PDF/SVG + 投影视图 + 尺寸标注；不做 DXF（已移除未恢复）、剖视 / 局部放大 / 形位公差 / 尺寸链 / BOM。导出前必须 `doubleClicked()` + `updateGui()`；导出后脚本自动切回 3D 视图；标题栏 EditableTexts 只写不读；`refs` 是 0 基子元素名（`Edge0` / `Vertex0`）；`getVisibleEdges()` 在页面未在 GUI 打开前为空。
