# dsh-freecad-plugin 行为矩阵（测试覆盖追溯）

本插件的测试分**三层**，各自验证不同的东西：

| 层 | 文件 | 验证什么 | 需要 FreeCAD？ |
|---|---|---|---|
| 纯函数层 | `tests/unit.mjs` | 脚本生成的字符串正确性（pyLit / 格式分支 / 精度注入 / 标记行）+ skill frontmatter 解析 | 否 |
| 通道 + 脚本层 | `tests/e2e.mjs` | RPC 通道 + 脚本在真实 FreeCAD 里的端到端行为（建模 / 体检 / 导出 / FEM / 快照…） | 是 |
| 工具注册层 | `install_bundle` → `applied` | 全部 33 个 `defineTool` 通过宿主 JSON Schema 校验 + fiber 激活 | 否（宿主校验） |

## 跑法

```powershell
$env:ELECTRON_RUN_AS_NODE=1
$exe = 'C:\Users\wy\AppData\Local\Programs\DeepSeek Harness\DeepSeek Harness.exe'
$base = '<本目录绝对路径>'

# 纯函数单测（无需 FreeCAD，秒级）
& $exe "$base\tests\unit.mjs"

# 端到端联调（需 FreeCAD 启动 + addon RPC，约 2-4 分钟含 FEM 求解）
& $exe "$base\tests\e2e.mjs"
```

两者任何断言失败都 `exit 1`——绿灯 = 全链路绿。

## 工具 → addon 方法 → 覆盖

| 工具 | 底层 addon 方法 | e2e 覆盖 | 备注 |
|---|---|---|---|
| `fc_health` | ping + get_rpc_status（+ femProbe / get_parts_list 探测） | 通道（ping） | 探测脚本由 unit 覆盖（femProbeScript） |
| `fc_scene_info` | list_documents + get_objects | 间接 | get_objects 在对象步骤用到 |
| `fc_rt_do` | execute_code | ✓ build | GUI 线程同步 |
| `fc_rt_see` | get_active_screenshot | ✓ screenshot | 帧去重在工具层（注册 + 审查） |
| `fc_audit` | execute_code（auditScript） | ✓ audit | |
| `fc_export` | execute_code（exportScript） | ✓ stl / glb / step / 3mf | 精度参数由 unit 覆盖 |
| `fc_rt_do_async` | execute_code_async | ✓ async_launch | |
| `fc_rt_job` | get_async_status | ✓ async_job | |
| `fc_obj_create` | create_object | ✓ obj_create | |
| `fc_obj_edit` | edit_object | ✓ obj_edit | |
| `fc_obj_delete` | delete_object | ✓ obj_delete | |
| `fc_obj_get` | get_object | ✓ obj_get | |
| `fc_selection` | get_current_selection_anchor | ✓ selection | 无选择时的失败路径也验证 |
| `fc_task_status` | get_task_status | ✓ task_history | |
| `fc_snapshot` | execute_code（snapshotScript） | ✓ snapshot | |
| `fc_restore` | execute_code（restoreScript） | ✓ restore | |
| `fc_fem_run` | run_fem_analysis | ✓ fem_run | 实测求解出结果 |
| `fc_parts_list` | get_parts_list | ✓ parts_list | 本机未装库，验证空列表合法形态 |
| `fc_part_insert` | insert_part_from_library | — | 库为空无法直接 e2e；注册 + 代码审查（路径越界由 addon 内建校验） |
| `fc_reload_document` | reload_document | ✓ reload | 验证重开按文件名干命名 |
| `fc_comment_create` | create_spatial_comment | ✓ comment_create | 对象级锚 + 自由点锚两条 |
| `fc_comment_list` | list_spatial_comments | ✓ comment_list | 默认排除已解决 / include_resolved 含 |
| `fc_comment_update` | update_spatial_comment | ✓ comment_update | propose；直设 resolved 被 addon 拒 |
| `fc_comment_delete` | delete_spatial_comment | ✓ comment_delete | 删除后列表不再出现 |
| `fc_comment_confirm` | confirm_spatial_comment_resolution | ✓ comment_confirm | 须先 resolution_proposed |
| `fc_techdraw_export` | execute_code（techDrawScript） | ✓ techdraw_pdf / techdraw_svg | PDF+SVG；多视图横向定位 |
| `fc_techdraw_dimension` | execute_code（techDrawDimensionScript） | ✓ dimension / techdraw_reexport | DistanceX Vertex0→Vertex2 = 20；SVG 文本含 20；page 复导出 |
| `fc_export_dxf` | execute_code（dxfExportScript） | ✓ dxf / dxf_2d | Shape → DXF（LINE 24）；TechDraw 视图 2D → DXF（LINE 4） |
| `fc_audit_mesh` | execute_code（meshAuditScript） | ✓ mesh_audit_bad / mesh_audit_good / mesh_audit_after | 坏网格 FAIL（solid false, facets 11）；正常 PASS |
| `fc_mesh_repair` | execute_code（meshRepairScript） | ✓ mesh_repair | before FAIL → after PASS；新 Mesh::Feature |
| `fc_sketch` | execute_code（sketchScript） | ✓ sketch_create / sketch_geometry / sketch_constrained / sketch_set_datum / sketch_under / sketch_over / sketch_recover | rect 4 线 → 11 约束 → solve 0 / DoF 0 → set_datum → 面积 600↔1200；欠约束 DoF 1；冲突 solve -4（0 基 conflicting [9,11]）→ 删约束恢复 |
| `fc_spreadsheet` | execute_code（spreadsheetScript） | ✓ sheet_create / sheet_set / sheet_bind / sheet_status / sheet_change / sheet_unbind | create Params → set 3 cells+alias → bind ParamBox（alias 回退 + 显式表达式）→ status 3 条引用 → 改 width 20→50 → recompute → 体积 60000 → unbind |
| `fc_partdesign` | execute_code（partDesignScript） | ✓ pd_create_body / pd_pad / pd_pocket / pd_fillet / pd_bad_pad / pd_rollback | create_body → rect 草图 → pad 6000 → pocket ThroughAll ≈5214.6 → fillet UseAllEdges（变小仍 valid）→ open-wire pad 失败 → 事务回滚无残留 |
| （端到端）法兰盘验收 | 多工具组合（spreadsheet + partdesign + audit + audit_mesh + techdraw + dimension + export + dxf） | ✓ flange_build / flange_change / flange_audit / flange_mesh_audit / flange_techdraw / flange_dim_outer / flange_dim_thick / flange_techdraw_reexport / flange_step / flange_stl / flange_dxf | v1.0 North Star 5 条判据一条 e2e 跑通：参数化建模 + 改参数重算体积断言 + solid-ok + 网格 PASS + PDF 尺寸标注 + 三件套 md5 |

## unit.mjs 覆盖（76 断言）

- **auditScript**：FC_AUDIT_JSON 标记 / 遍历文档对象 / 无实体体积 None
- **exportScript**：step→Part.export+.stp / glb→ImportGui / stl→MeshPart+ld / 3mf→Mesh.export / 默认精度 0.1·0.5 / 自定义精度注入 / 非法精度落默认 / docName null→None / 字符串 docName / outPath 透传 / objNames JSON / JSON+ERR 标记
- **snapshotScript**：标记 + saveCopy + docname None
- **restoreScript**：标记 + open(snap) + snapPath 透传
- **femProbeScript**：标记 + ccx/gmsh/home 探测
- **parseSkillFrontmatter**：name/description/body / 去引号 / 缩进续行 / 无 frontmatter / 真实 SKILL.md 合法
- **sanitize.js**：losslessSanitize（NaN / undefined / -0 / ±Infinity / bigint / 循环引用）+ guardToolExecute（良构透传 / 消毒附注 / 异常兜底）
- **activate3DViewScript**：标记 + activateView；techDrawScript 成功 / 失败两路切回 3D
- **techDrawDimensionScript**：dtype / refs / x / y / fmt / measureType / label 透传；techDrawScript pageName 模式
- **dxfExportScript**：writeDXFShape 位置参数 14 / usePolyline True·False / viewName / outPath 透传
- **meshAuditScript**：标记 + isSolid / hasNonManifolds / hasSelfIntersections 检查 + object / STL path / 精度透传
- **meshRepairScript**：标记 + 修复步骤（removeDuplicatedPoints / harmonizeNormals / fillupHoles）+ newName / stlOut / holeLength 透传
- **sketchScript**：FC_SKETCH_JSON/ERR 标记 + 默认 action status；create/add 的 action·sketch 名透传；geometry/constraints JSON 经 json.loads；set_datum/delete_constraint 的 index·value 透传；六种几何分派（line/rect/circle/arc/point/polyline）+ Part.Face(wire).Area；solve/DoF/FullyConstrained/conflicting/redundant 字段
- **sketchConstraintSpec**：args 原样透传；命名写法 Coincident {a,b} / Horizontal·Vertical {geo} / DistanceX·DistanceY {geo,pos,value} / Radius·Equal·PointOnObject → args；name 保留（renameConstraint 用）；缺 type / 不认识的写法 → 可读 Error
- **spreadsheetScript**：FC_SPREADSHEET_JSON/ERR 标记 + 默认 action status；create / sheet 名透传；set cells JSON 透传（alias + 公式）；bind object/property/expression 透传 + alias 回退；unbind → clearExpression；回执字段（contents/value/alias/used_range/state/errors/expressions/ExpressionEngine）
- **partDesignScript**：FC_PARTDESIGN_JSON/ERR 标记 + 默认 action status；create_body 的 body 名；add_feature 的 feature/profile/length/type/reversed/midplane/radius/size/angle/originals/spacing/occurrences/direction 透传；事务回滚（openTransaction/abortTransaction）；回执字段（valid/solids/volume/area/bbox/tip/group）

## 已知边界（诚实标注）

- **工具包装层**（execute 里的解析 / 格式化 / 去重 / 错误折算）由「注册通过 + 代码审查」保证——e2e 走的是 rpcCall + 脚本，不经过工具包装。
- **fc_part_insert** 无直接 e2e（本机零件库为空）；装了零件库插件后可补一条插入冒烟。
- **fc_rt_see 帧去重** / **fc_health 三项探测** 的工具层逻辑无自动化 e2e（依赖宿主 attachments 服务 / GUI 状态）。
