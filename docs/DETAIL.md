# dsh-freecad-plugin 详情（v2.0.0）

DSH × FreeCAD 直连插件：让 AI agent 通过 30 个 `fc_*` 工具直接驱动本机 FreeCAD 做参数化建模、仿真与交付。
v2.0.0 已彻底移除 TechDraw 工程图导出 / 尺寸标注 / DXF 导出（原 33 工具 → 30）。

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
| `fc_health` | RPC 可达性、addon/协议版本、持久 daemon 状态、GUI dispatch 状态、异步任务数、访问策略、配置是否需重启、FEM 工具链（ccx/gmsh）、零件库、超时上限、Python 路径 | 读 |
| `fc_scene_info` | 打开的文档 + 每文档对象数量/类型分布/前 15 个名字 | 读 |
| `fc_rt_do` | GUI 线程执行 Python（print 回传；可选 timeout / rollback） | 写 |
| `fc_rt_see` | 活动视口截图（标准视角/对焦对象/限定文档）→ 图像附件；帧去重（同画面不重复附，force=true 强制） | 读 |
| `fc_audit` | 带 Shape 对象体检：valid/实体/体积/面积/包围盒/面数 + PASS/WARN/FAIL | 读 |
| `fc_export` | glb / step / stl / 3mf 导出（STL 精度 linear/angular_deflection 可调），回执含绝对路径 + bytes + md5 | 写 |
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
| `fc_mesh_repair` | 网格修复：去重去非法点 → removeNonManifolds → fixSelfIntersections → harmonizeNormals → fillupHoles → 新 Mesh::Feature（before/after 体检回执） | 写 |
| `fc_sketch` | Sketcher 约束草图：create / add（geometry: line·rect·circle·arc·point·polyline + constraints）/ set_datum / delete_constraint / status → solve 码 + DoF + FullyConstrained + 冲突·冗余索引 + closed + area（Wire→Part.Face）+ bbox + 清单 | 写 |
| `fc_spreadsheet` | Spreadsheet 参数表：create / set（cells + alias + 公式）/ status / bind（对象属性 ← 表达式）/ unbind → 每格 contents/value/alias + used_range + state + errors + 表达式引用清单 | 写 |
| `fc_partdesign` | PartDesign 特征树：create_body / add_feature（pad / pocket / fillet / chamfer / pattern）/ status → valid / solids / volume / area / bbox / tip / group；失败事务回滚（openTransaction → abortTransaction，无残留） | 写 |

## 配置（cordis.patch.yml config 段，全部可选）

| 键 | 默认 | 说明 |
|---|---|---|
| `rpcHost` | `127.0.0.1` | addon RPC 地址 |
| `rpcPort` | `9875` | addon RPC 端口 |
| `python` | 自动探测 | Python 解释器绝对路径 |
| `exportsDir` | `~/Documents/freecad-exports` | fc_export 未指定 path 时的落盘目录 |

## 故障排查

- **fc_health 报 connection refused**：FreeCAD 没开，或 addon 没起 RPC。启动 FreeCAD；
  检查 `freecad_mcp_settings.json` 的 `auto_start_rpc`。
- **fc_health 报无法启动 Python**：设置 config.python 为绝对路径，或设环境变量 FC_PYTHON。
- **fc_rt_see 返回空**：先看活动子窗口——重载后它可能停在图纸页
  （`TechDrawGui::MDIViewPage`，无 `saveImage`），不是「没文档」。v0.10.1 起：
  `fc_reload_document` 后自动切回 3D 视图；`fc_rt_see` 空回执时也会自动 heal
  （`FreeCADGui.activateView("Gui::View3DInventor", False)`）重试一次。仍失败才考虑：
  文档没打开 / FreeCAD 最小化无显示视口 / `doc_name` 不是当前活动文档。
- **execute_code 超时**：任务可能仍在 GUI 线程跑——回执带 task_id，`fc_health` 看 quiescent，别堆积重试；重活改 `fc_rt_do_async`。

## 测试

四层验证（任何断言失败都 `exit 1`，绿灯 = 全链路绿）：

- `tests/unit.mjs` —— **纯函数层**（无需 FreeCAD，秒级）：scripts.js 各脚本生成器的字符串正确性
  （pyLit / 格式分支 / 精度注入 / 标记行）+ skill.js frontmatter 解析 + 出口消毒门 + 生成脚本
  `python -m py_compile` 语法门，**78 断言**。
- `tests/host.mjs` —— **工具面层**（无需 FreeCAD）：`createToolSpecs` 的 30 个工具注册契约、参数校验、
  超时预算，**11 断言**。
- `tests/docs.mjs` —— **文档一致性**（无需 FreeCAD）：README / SKILL / locale / package / 矩阵
  与工具面一致，**11 断言**。
- `tests/e2e.mjs` —— **通道 + 脚本层**（需 FreeCAD + addon RPC，约 2-4 分钟含 FEM 求解）：
  建模 / 体检 / 四格式导出 / 异步 / 结构化对象 / FEM / 快照-恢复 / 零件库 / 重载 / 注释 / 网格 /
  草图 / 参数表 / 特征树（含 pattern 间距 / chamfer）/ 法兰盘整包验收（走工具层）。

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
