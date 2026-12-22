# dsh-freecad-plugin · 宿主集成契约

> 本文档讲插件向 DSH 宿主做出的**保证**（契约）——返回通道、错误降级、通道自愈、并发与超时各承诺什么。
> 架构（怎么实现的）见 [`DETAIL.md`](DETAIL.md)，开发与测试见 [`ROADMAP.md`](ROADMAP.md)。本文只讲「保证」。

## 1. 返回通道契约（lossless JSON 门）

- 所有 `fc_*` 工具的 execute 返回 `{ text, image? }` 回执，经 `renderOne` 映射成 ContentBlock[]。
- **每个回执都过唯一出口的 `losslessSanitize` 门**（v0.10.0）：宿主回执门拒收 undefined / NaN / Infinity / -0（以及 function / symbol / bigint），一个字段写错不该让整条工具通道不可用。
- 消毒发生时：往 `text` 附注（`⚠️ 回执已消毒 N 处…`）+ `console.warn`，可追溯、不静默。
- 实现：`lib/sanitize.js` 的 `losslessSanitize`（递归消毒 + 记录 fix）与 `guardToolExecute`（出口包装 + 统一 `capText` 截断）；`lib/tool-specs.js` 的 `reg()` 对 40 个工具统一包装 execute（`tests/host.mjs` + `tests/docs.mjs` 校验）。

## 2. 错误降级契约（降级而非消失）

- **execute 抛异常不上抛**：`guardToolExecute` 接住、折成可读回执（`✗ <工具> 内部错误：… 请先跑 fc_health`），不打断通道。
- **RPC 失败不抛异常**：`lib/rpc.js` 两条路径（持久 daemon / 一次性 spawn）把所有失败折成 `{ok:false, error, kind}` 回执，由工具层决定怎么呈现。
- **单个工具注册失败不连累其余**：`reg()` 的 defineTool / register 包了 try/catch，失败只记日志，其余工具照常注册（v0.10.0）。
- **fc_health 是第一诊断入口**：任何工具报错先跑它，定位是哪一层断了（FreeCAD / addon / Python / daemon）。

## 3. 通道自愈契约（看护）

- 持久 daemon **懒重建**：死了 / 挂了 → retire → 下次调用自动重建。
- **主动看护（v0.10.0）**：每 30s 探活已存在的 daemon（`pingDaemons`），3s 无响应即视为挂起、退役待重建；addon 不可达但 daemon 活着**不算**挂起（ping 会快速返回 error，不误杀）。
- **看护不碰在途请求（v2.1.1）**：`pingDaemons()` 遇到 `state.pending.size > 0`（有在途请求）就跳过这一轮探活；探活发出后若有新请求进来（pending 又非空）同样不退役。长 `execute_code` 占着 GIL 时 3s ping 回不来，旧版会把还活着的 daemon 误退役 → 调用报 `RPC_FAILED`（任务其实跑完）。在途请求由 `daemonCall` 的 `timeoutMs + 8s` 兜底闸管；空闲 daemon 超时退役语义不变。
- daemon 随宿主进程退出（stdin EOF）+ `process.on('exit')` 兜底 kill，双保险。
- **视口自愈（v0.10.1）**：reload 后自动切回 3D 视图（`FreeCADGui.activateView("Gui::View3DInventor", False)`）；`fc_rt_see` 空回执时自动 heal 重试一次，仍失败给明确原因（活动子窗口是图纸页 / 文档没打开 / `doc_name` 不是活动文档）。

## 4. 并发与超时契约

- 非 GUI 方法（ping / get_rpc_status / get_async_status / get_task_status / get_parts_list）由 daemon **每请求一线程**处理，不被长 execute_code 阻塞（v0.6.0）；线程数上限 `MAX_WORKERS=16`，满载时读取 stdin 阻塞（背压），不会无限起线程。
- 每个工具有 `isConcurrencySafe` 标记 + 独立超时（`lib/tool-specs.js` 的 `T` 表）；execute_code 族另支持单次 `timeout` 参数（addon 默认 90s，上限 1800s；FEM 默认 600s）。v2.0.0 起宿主调用预算覆盖内部最坏值，RPC 预算 = addon 超时 + 15s 余量（`HOST_MAX=1830000`）。
- **fc_measure 的超时预算（v2.1.1）**：`timeout` 参数（秒）默认 **300**、上限 1800，宿主 `T.measure=HOST_MAX` 覆盖最坏值；RPC 预算 = addon 超时 + 15s。原因：45 对齿轮干涉实测 121s，旧版固定 90s 会在任务成功前截断回执。非法 timeout（≤0 / 非数字）直接拦截。
- GUI 线程超时返回 `task_id` + `mutation_outcome=still_running`（任务仍在跑、并非失败），用 `fc_task_status` 按 task_id 取结果，别堆积重试。

## 5. 随包 skill 契约

- `skills/freecad-modeling/SKILL.md` 随 bundle 自动注册（`lib/skill.js`），模型 / 用户均可调用。
- 注册放在降级分支**之前**——即使工具面降级，skill 内容仍可用。
- SKILL.md 随包 `references/` 渐进披露（FEM / 网格 / 草图 / 参数表 / PartDesign / 注释 / 异步按需读取），降低常驻上下文负载。

## 6. 安全边界

- `fc_rt_do` / `fc_rt_do_async` 在 FreeCAD 进程内执行任意 Python，权限 = 当前用户权限，**不是沙箱**。
- addon XML-RPC（默认 `127.0.0.1:9875`）无认证；`rpcHost` 配成非 loopback 时插件会 `console.warn`，请只在可信网络使用。
- 写操作有事务 / 安全快照保护：`fc_restore` / `fc_reload_document` 在安全快照失败时默认中止（`force=true` 可显式跳过）。

## 7. GUI nightly 与发布运行手册（v3.0.0）

**nightly GUI e2e**（`.github/workflows/nightly-gui.yml`）：

- 触发：schedule（02:17 Asia/Shanghai，UTC 18:17 cron）+ 手动 `workflow_dispatch`。
- Runner：self-hosted Windows，标签 `[self-hosted, windows, freecad-gui]`。
- 前置：FreeCAD 26.x GUI 已装且 runner 处于可交互桌面会话；FreeCADMCP addon 已启用并配 `auto_start_rpc`（RPC `127.0.0.1:9875`）；Python 3.12；Node 24。
- 内容：顺序跑 `e2e.mjs` / `e2e-assembly.mjs` / `e2e-enclosure.mjs`（都要 GUI，任一段失败即 job 失败）。
- 失败处理：先 `fc_health` 或 `npm run setup:check` 定位是 addon / RPC / 桌面会话哪层断了；偶发超时按失败处理、不视为通过；修好手动重跑。

**发布**（`.github/workflows/release.yml`，步骤细节见 [`MIGRATION.md`](MIGRATION.md) §五）：

- 仅手动触发（Actions → Release → Run workflow）；`publish` 默认 false——只跑门禁（release:check + pack-check）并上传 tarball 工件。
- publish job 挂受保护 `npm-release` environment：人工审批（仓库 Settings → Environments 配 required reviewer）+ `NPM_TOKEN` secret；审批通过才 `npm publish` + 从 CHANGELOG 段生成 GitHub Release。
- 绝不因 push / tag 自动发布；workflow 不打印 token、不写机器绝对路径。

**本机门禁**：`npm run release:check`（版本三处一致 → `docs:check` → unit / host / docs）+ `node scripts/pack-check.mjs`（pack 内容门）。

## 版本

本契约自 **v0.10.0** 起成立（返回通道门 + 看护 + 注册隔离 + 测试接缝）；v0.10.1 增补视口自愈；**v2.0.0** 移除 TechDraw/DXF 工具并增补工具面注册测试与数据安全约束；**v2.1.1** 看护跳过在途请求，修长任务误杀；**v2.9.0** 增加无头通道（freecadcmd 独立进程，不经 addon、不受 access_policy 限制）；**v2.10.0** 恢复 TechDraw 工程图（`fc_techdraw_export` / `fc_techdraw_dimension`，走 GUI 通道）；**v3.0.0** 增加安装诊断与发布门禁（`setup:check` / `release:check` / 手动 `release.yml`，运行时契约不变）。逐版变更见 [`CHANGELOG.md`](../CHANGELOG.md)。
