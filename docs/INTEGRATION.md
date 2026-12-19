# dsh-freecad-plugin · 宿主集成契约

> 本文档讲插件向 DSH 宿主做出的**保证**（契约）——返回通道、错误降级、通道自愈、并发与超时各承诺什么。
> 架构（怎么实现的）见 [`DETAIL.md`](DETAIL.md)，开发与测试见 [`ROADMAP.md`](ROADMAP.md)。本文只讲「保证」。

## 1. 返回通道契约（lossless JSON 门）

- 所有 `fc_*` 工具的 execute 返回 `{ text, image? }` 回执，经 `renderOne` 映射成 ContentBlock[]。
- **每个回执都过唯一出口的 `losslessSanitize` 门**（v0.10.0）：宿主回执门拒收 undefined / NaN / Infinity / -0（以及 function / symbol / bigint），一个字段写错不该让整条工具通道不可用。
- 消毒发生时：往 `text` 附注（`⚠️ 回执已消毒 N 处…`）+ `console.warn`，可追溯、不静默。
- 实现：`lib/sanitize.js` 的 `losslessSanitize`（递归消毒 + 记录 fix）与 `guardToolExecute`（出口包装）；`index.js` 的 `reg()` 对 26 个工具统一包装 execute。

## 2. 错误降级契约（降级而非消失）

- **execute 抛异常不上抛**：`guardToolExecute` 接住、折成可读回执（`✗ <工具> 内部错误：… 请先跑 fc_health`），不打断通道。
- **RPC 失败不抛异常**：`lib/rpc.js` 两条路径（持久 daemon / 一次性 spawn）把所有失败折成 `{ok:false, error, kind}` 回执，由工具层决定怎么呈现。
- **单个工具注册失败不连累其余**：`reg()` 的 defineTool / register 包了 try/catch，失败只记日志，其余工具照常注册（v0.10.0）。
- **fc_health 是第一诊断入口**：任何工具报错先跑它，定位是哪一层断了（FreeCAD / addon / Python / daemon）。

## 3. 通道自愈契约（看护）

- 持久 daemon **懒重建**：死了 / 挂了 → retire → 下次调用自动重建。
- **主动看护（v0.10.0）**：每 30s 探活已存在的 daemon（`pingDaemons`），3s 无响应即视为挂起、退役待重建；addon 不可达但 daemon 活着**不算**挂起（ping 会快速返回 error，不误杀）。
- daemon 随宿主进程退出（stdin EOF）+ `process.on('exit')` 兜底 kill，双保险。
- **视口自愈（v0.10.1）**：TechDraw 导出 / reload 后自动切回 3D 视图（`FreeCADGui.activateView("Gui::View3DInventor", False)`）；`fc_rt_see` 空回执时自动 heal 重试一次，仍失败给明确原因（活动子窗口是图纸页 / 文档没打开 / `doc_name` 不是活动文档）。

## 4. 并发与超时契约

- 非 GUI 方法（ping / get_rpc_status / get_async_status / get_task_status / get_parts_list）由 daemon **每请求一线程**处理，不被长 execute_code 阻塞（v0.6.0）。
- 每个工具有 `isConcurrencySafe` 标记 + 独立超时（`index.js` 的 `T` 表）；execute_code 族另支持单次 `timeout` 参数（addon 默认 600s，上限 1800s）。
- GUI 线程超时返回 `task_id` + `mutation_outcome=still_running`（任务仍在跑、并非失败），用 `fc_task_status` 按 task_id 取结果，别堆积重试。

## 5. 随包 skill 契约

- `skills/freecad-modeling/SKILL.md` 随 bundle 自动注册（`lib/skill.js`），模型 / 用户均可调用。
- 注册放在降级分支**之前**——即使工具面降级，skill 内容仍可用。
- SKILL.md 随包 `references/` 渐进披露（FEM / TechDraw / 注释 / 异步四块按需读取），降低常驻上下文负载。

## 版本

本契约自 **v0.10.0** 起成立（返回通道门 + 看护 + 注册隔离 + 测试接缝）；v0.10.1 增补视口自愈。逐版变更见 [`CHANGELOG.md`](../CHANGELOG.md)。
