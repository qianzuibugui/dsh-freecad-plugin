# dsh-freecad-plugin · 详细开发计划（v2.13 → v3.0.0）

> 基线：v2.12.0（2026-12-22）· 38 个工具（13 读 + 25 写）· unit 194 / host 50 / docs 19 · 完整 e2e 套件全绿。
> 本文是 v2.12.0 之后的**执行计划**，不是已完成清单；每完成一项，把它从本文件挪到 [`ROADMAP.md`](ROADMAP.md) 的「已完成」，并同步 `CHANGELOG.md`。
> v0.11 → v1.0 的历史计划见 [`PLAN.md`](PLAN.md)。

## 0. 目标、原则与边界

### 0.1 阶段目标

从「能交付」推进到「**交付可信、可复用、可发布**」：

- **可信**：交付包能自证完整——格式齐全、哈希可校验、失败现场可控。
- **可复用**：常用零件有参数化模板，工程图能并入同一条交付链。
- **可发布**：换一台机器能按文档装好、按 workflow 发版、按同一套门禁回归。

### 0.2 工程原则

1. **先扩展现有工具，不堆工具**：能用 `fc_deliver` / `fc_partdesign` 参数表达的能力不新增建模工具；只读校验器属于交付闭环，单独评估。
2. **兼容优先**：新增参数默认关闭，默认行为与 v2.12.0 一致；manifest 升版只加字段，旧版仍可校验。
3. **垂直切片**：先写会红的断言 → 最小实现 → 真实 GUI / 无头 e2e → 文档生成与测试 → 本地提交。
4. **诚实边界**：GUI-only 能力不假装无头可用；清理 / 发布类操作不做隐式破坏。
5. **质量门固定**：`npm test`、`npm run docs:check`、真实 GUI e2e、无头 / 装配 / 外壳 e2e 全部保持绿灯。

### 0.3 非目标（本阶段明确不做）

- DXF 导出、CAM / BIM 深水、更多关节类型、云服务 / 遥测、沙箱、自动下载或静默安装 FreeCAD。
- 不为「看起来全」增加建模工具；不重写既有几何 / 体检逻辑，继续复用 `fc_audit` / `fc_audit_mesh` / `fc_export`。
- 不做签名、版本库、BOM、发布系统；manifest 仍是本地 JSON 文件。

## 1. 版本总览与时间表

| 版本 | 主题 | 优先级 | 规模 | 依赖 | 关键结果 |
|---|---|---|---|---|---|
| **v2.13.0** | **交付包 2.0：可验证、可清理** | ★★★ P0 | M（约 3 人日 + 缓冲，1 周） | 无，立即开工 | 保持 step/stl 双件套 + manifest @2（sha256 / 来源 / 参数）+ 只读校验器 + 可选失败清理 |
| **v2.14.0** | **工程图并入交付 + 模板库 2.0** | ★★ P1 | M/L（约 4.5 人日 + 缓冲，1.5–2 周） | v2.13 的 manifest @2 / 校验器 | `fc_deliver` 可选 TechDraw PDF/SVG；新增 `plate` / `standoff` 模板 |
| **v3.0.0** | **发布与部署：可重复安装与发布** | ★ P2 | M（约 2.5 人日 + 缓冲，1 周） | v2.14 稳定后 | 环境自检引导 + 手动审批的发布 workflow + 迁移 / 升级说明 |

**执行顺序**：v2.13.0 → v2.14.0 → v3.0.0。v2.14 的模板脚本可在 v2.13 schema 冻结后与 drawing 工作并行；v3.0.0 必须等 manifest / drawing 契约稳定后再做发布自动化。

**估算口径**：1 人日 ≈ 1 个专注工作日；含单元 / host 测试与文档，不含等待真实 GUI e2e 的排队时间。每个版本预留约 20–30% 缓冲用于真实 e2e 暴露的兼容问题。

### 1.1 建议日程

| 时间 | 工作 | 产出 / 检查点 |
|---|---|---|
| 第 1 周 Day 1 | WP1.1 格式边界 + WP1.2 manifest @2 的测试与实现 | `fc_deliver` 仍只接受 step/stl；manifest @2 字段可断言 |
| 第 1 周 Day 2 | WP1.3 `fc_deliver_verify` | 只读工具注册；host 正向 / 负向测试绿 |
| 第 1 周 Day 3 | WP1.4 `cleanup_on_failure` + WP1.5 真实 GUI e2e | step/stl 真实交付 + verify pass；篡改失败；清理边界测试 |
| 第 1 周 Day 4 | 文档生成 / 回归 / v2.13.0 提交 | `unit / host / docs / docs:check / e2e` 全绿；版本号与计数同步 |
| 第 1 周 Day 5 | 缓冲 / 修真实环境差异 | v2.13.0 收口 |
| 第 2 周 | WP2.1 drawing + WP2.2 TechDraw 结构化回执 | PDF / SVG 进入 manifest；GUI e2e 绿 |
| 第 2–3 周 | WP2.3 `plate` + WP2.4 `standoff` + WP2.5 测试 / 文档 | 两个模板真实 e2e 体积断言通过；v2.14.0 提交 |
| 第 4 周 | WP3.1 setup doctor + WP3.2 release workflow + WP3.3 文档 + WP3.4 dry-run | v3.0.0 提交（不自动发布） |

## 2. 工作分解结构（WBS）

| ID | 工作包 | 交付物 | 估算 | 依赖 |
|---|---|---|---:|---|
| WP1.1 | `fc_deliver` 格式边界 | 保持 step/stl；其他格式明确拒绝并指引 `fc_export`；host 测试 | 0.25 人日 | 无 |
| WP1.2 | manifest @2 | `sha256`、版本 / 参数摘要、host 断言 | 0.5 人日 | WP1.1 |
| WP1.3 | `fc_deliver_verify` | 只读校验核心 + 第 39 个工具 + 测试 | 1.0 人日 | WP1.2 |
| WP1.4 | `cleanup_on_failure` | 安全清理策略 + 测试 + 文档 | 0.5 人日 | WP1.1 |
| WP1.5 | v2.13 真实 e2e / 文档 / 收口 | e2e 新段、docs-gen、CHANGELOG、提交 | 1.0 人日 | WP1.1–1.4 |
| WP2.1 | `fc_deliver` drawing 块 | 可选 PDF / SVG 交付 + manifest 记录 + 失败码 | 1.0 人日 | WP1.2 |
| WP2.2 | `fc_techdraw_export` 结构化回执 | `result` 字段供 deliver 复用 | 0.5 人日 | WP2.1 |
| WP2.3 | `plate` 模板 | host 校验 + 脚本 + 体积公式 + 单测 | 1.0 人日 | v2.13 schema 冻结 |
| WP2.4 | `standoff` 模板 | host 校验 + 脚本 + 体积公式 + 单测 | 0.5 人日 | v2.13 schema 冻结 |
| WP2.5 | v2.14 真实 e2e / 文档 / 收口 | 模板 / 工程图 e2e、docs-gen、提交 | 1.5 人日 | WP2.1–2.4 |
| WP3.1 | setup doctor | `scripts/setup-doctor.mjs` + `npm run setup:check` | 1.0 人日 | v2.14 |
| WP3.2 | 发布 workflow | `.github/workflows/release.yml`（手动审批） | 0.5 人日 | v2.14 |
| WP3.3 | 迁移 / 运行手册 | `docs/MIGRATION.md`、nightly runbook | 0.5 人日 | WP3.1–3.2 |
| WP3.4 | v3.0 验证 / 收口 | dry-run、`npm pack --dry-run`、全新 profile smoke、提交 | 0.5 人日 | WP3.1–3.3 |

## 3. v2.13.0 · 交付包 2.0

**目标**：`fc_deliver` 从「只产 step/stl」升级为「可自证、失败可清理」的交付门；**不把六格式塞进交付包**。

### 3.1 交付格式边界：继续只做 step/stl

**接口变更**（`lib/tools/deliver.js`）

- `formats` 仍为逗号分隔字符串，默认 `step,stl`；允许值**继续只有 `step / stl`**；`3mf / glb / iges / brep` 仍由 `fc_export` 提供，不进入 `fc_deliver`。
- 扩展名映射保持 `step → .step`、`stl → .stl`；去重保持首次出现顺序；空值 / 非法格式在发起 RPC 前返回 `INVALID_ARGS`，不产生文件。
- 非法格式的错误文案明确写：`fc_deliver 只编排 step/stl；3mf/glb/iges/brep 请用 fc_export`，避免用户误以为交付包不支持其他格式就是能力缺失。
- 每个格式继续复用 `fc_export` 的现有回读校验语义；失败显式返回 `DELIVER_EXPORT_FAILED`，不静默跳过。
- `references/deliver.md` 写清「为什么不是六格式」：STEP 是 CAD / 加工交换主件，STL 是 3D 打印 / 网格主件；3MF 只在真实打印场景出现后再评估，GLB 是预览，IGES 偏旧式曲面交换，BREP 是 OpenCascade 内部调试格式，都不应冒充「制造交付」。

**验收**：host fake RPC 断言默认 `step,stl`、重复去重、`3mf / glb / iges / brep` 被拒绝且错误文案指引 `fc_export`、非法值不发起 RPC；真实 GUI e2e 的 step/stl 全部 `code=OK` 且 `verify.ok=true`。

### 3.2 manifest @2

**schema**：`dsh-freecad-plugin/deliver-manifest@2`（旧 `@1` 不重写；新校验器同时识别 `@1` / `@2`）。

保留现有字段：`schema / tool / version / generated_at / completed_at / doc / objects / out_dir / manifest / status / audit / mesh / exports / failure`。

新增字段（只加不删）：

| 字段 | 类型 | 说明 |
|---|---|---|
| `version` | string | 继续表示插件版本（与 `VERSION` / `package.json` 一致），不另造重复字段 |
| `freecad_version` | string \| null | 能拿到时记录 FreeCAD 版本；当前 `fc_health` 未暴露时写 `null`，**不为版本号额外发 GUI RPC**；v3 setup doctor 再补探测 |
| `requested_formats` | string[] | 本次请求的格式列表（去重后、按请求顺序） |
| `params` | object | `{ linear_deflection, angular_deflection }`，未显式给时记录实际默认值 |
| `exports[].sha256` | string | 导出文件 SHA-256（小写 hex，64 位）；与 `md5` 并存 |

`exports[]` 的 `format / ok / code / path / bytes / md5 / verify / text` 语义不变；`status` 仍为 `delivered` / `failed`；`failure{code,text,details}` 不变。

**实现要点**：`sha256` 用 Node 内置 `node:crypto` 计算，零新依赖；导出文件写完后计算；manifest 写入前确保 `exports` 记录完整。`version` 从 `_constants.js` 的 `VERSION` 读取，`package.json` 仍是唯一真源。

**验收**：host 断言 manifest `@2` 所有字段、`sha256` 64 位 hex、`requested_formats` 与请求一致、默认参数记录正确；旧 `@1` fixture 仍能被校验器读取。

### 3.3 只读交付校验器 `fc_deliver_verify`

**定位**：交付包的「验收员」——不重新导出、不重新体检几何，只验证 manifest 与已落盘文件是否自洽。

**新增文件**

- `lib/deliver-integrity.js`：纯校验核心，导出 `sha256File` / `verifyManifest(manifest, io)`；`io` 可注入（读文件、stat、md5、sha256），便于单测。
- `lib/tools/deliver-verify.js`：注册 `fc_deliver_verify`（第 39 个工具，读），读取 manifest 文件并调用校验核心。
- `lib/tool-specs.js`：import / 注册 `registerDeliverVerify`；`TOOL_ORDER` 增加 `fc-deliver-verify`（放在 `fc-deliver` 之后）。
- `lib/manifest.js`：新增 `fc_deliver_verify` 条目（`mode: 'read'`，`family: '导出 / 工程图'`，summary / summaryEn / method / e2e / notes）。
- `lib/envelope.js`：新增 `DELIVER_VERIFY_PASS`（成功）与 `DELIVER_VERIFY_FAILED`（失败）码；`tests/unit.mjs` 的码表扫描覆盖。
- `lib/capabilities.js`：只读工具行自动进入矩阵；`ADDON_WRITE_TOOLS` 不加它；`fc_health` 的读 / 写计数自动变为 14 读 + 25 写。

**参数**

| 参数 | 类型 | 说明 |
|---|---|---|
| `manifest` | string（必填） | manifest 文件路径；缺失 / 空 → `INVALID_ARGS` |
| `strict` | boolean（可选，默认 `true`） | `true` 时 `@2` 必须有 `sha256`、`requested_formats`、`params`；`false` 时只校验存在的字段 |

**行为**

1. 读取并 `JSON.parse`；文件不存在 / 不可读 / 非法 JSON → `DELIVER_VERIFY_FAILED`（`details.reason` 区分 `missing` / `unreadable` / `bad_json`）。
2. 校验 `schema` 属于 `@1` / `@2`、`status === 'delivered'`、`exports` 非空；失败 manifest 不能被当作有效交付。
3. 对每个 export：解析路径（相对路径相对 manifest 所在目录）；文件必须存在；`bytes` 等于实际大小；`md5` 匹配；`@2` 或存在 `sha256` 时 `sha256` 匹配。
4. 返回逐项报告：`{ ok, code, manifest, schema, status, checked, errors: [{index, format, path, reason, expected, actual}] }`；成功 `DELIVER_VERIFY_PASS`，任一失败 `DELIVER_VERIFY_FAILED`（回执 `result` / `report` 保留完整明细）。
5. `isConcurrencySafe: true`；只读、不写文件、不发 RPC；restricted 模式下可用（不加入 `ADDON_WRITE_TOOLS`）。
6. 工具 timeout：Node 侧只读校验，使用较短预算（建议 `T.deliverVerify = 30000` 或复用现有 30s 档，具体常量实施时按 `_constants.js` 命名习惯落位）。

**验收**：host 测试覆盖正常 `@2`、正常 `@1`、缺文件、字节数不符、md5 不符、sha256 不符、非法 JSON、失败 manifest、缺必填参数；真实 GUI e2e 对 step/stl 交付包 pass，复制并篡改一个文件后 fail。

### 3.4 `cleanup_on_failure`

**参数**：`cleanup_on_failure`（boolean，默认 `false`）。

**语义**

- `false`（默认）：完全保持 v2.12.0 行为——失败时保留此前已导出的文件，manifest 落盘 `status:"failed"` 记录现场。
- `true`：失败时删除**本次调用新建的**导出文件；manifest 仍保留并记录 `cleanup: { requested: true, removed: string[], failed: string[] }`。
- **安全前置检查**：`true` 时，在发起任何 RPC 前检查所有目标文件（各格式目标 + manifest 目标）是否已存在；任一已存在 → `INVALID_ARGS`，提示换 `name` 或关闭 `cleanup_on_failure`，避免覆盖 / 误删已有文件。
- 清理失败不掩盖原始失败码：仍返回原始 `DELIVER_*` 失败码，但文本与 manifest 带清理失败明细。
- `LIMITATIONS.md` 更新：默认保留现场；`cleanup_on_failure=true` 的「只删本次新建」保证依赖前置检查；跨进程 / 手工改文件仍不在保护范围。

**验收**：host 测试：默认 `false` 保留文件；`true` + 新文件名在 STL 失败后删除本次 STEP；`true` + 已存在目标文件直接 `INVALID_ARGS` 且不发起 RPC；清理失败路径不覆盖原始失败码。

### 3.5 文件改动清单

| 文件 | 改动 |
|---|---|
| `lib/tools/deliver.js` | 保持 step/stl 白名单；非法格式文案指引 `fc_export`；manifest @2；sha256；`cleanup_on_failure`；description / 参数说明 |
| `lib/deliver-integrity.js`（新） | `sha256File`、`verifyManifest` 纯核心 |
| `lib/tools/deliver-verify.js`（新） | `fc_deliver_verify` 工具注册 |
| `lib/tool-specs.js` | 注册新工具；`TOOL_ORDER` 增加 `fc-deliver-verify` |
| `lib/manifest.js` | `fc_deliver` 更新；新增 `fc_deliver_verify`；e2e / notes 更新 |
| `lib/envelope.js` | `DELIVER_VERIFY_PASS` / `DELIVER_VERIFY_FAILED` 码 |
| `lib/tools/_constants.js` | 如需，新增 `T.deliverVerify` |
| `lib/capabilities.js` | 检查能力矩阵 / 只读分类（`ADDON_WRITE_TOOLS` 不新增） |
| `tests/unit.mjs` | 码表、格式边界 / manifest 纯逻辑、`verifyManifest` 分支、清理边界 |
| `tests/host.mjs` | 工具面 39 项、`fc_deliver` step/stl / 非法格式指引 / manifest @2 / cleanup、`fc_deliver_verify` 正负向、计数 14 读 |
| `tests/e2e.mjs` | 10d 扩展：step/stl 交付 + verify pass / 篡改失败 |
| `tests/docs.mjs` | `READ_N 13 → 14`、工具数 / 文档断言同步（当前硬编码 13 与 specs 长度 38 需更新） |
| `README.md` / `README.en.md` / `docs/DETAIL.md` / `tests/BEHAVIOR_MATRIX.md` | `docs:gen` 重新生成工具表；当前状态行 38 → 39 工具 / 13 读 → 14 读 |
| `docs/ROADMAP.md` / `CHANGELOG.md` / `docs/LIMITATIONS.md` / `docs/market-entry.json` / `locale/zh.json` / `locale/en.json` | 版本、能力、边界、摘要同步 |
| `skills/freecad-modeling/references/deliver.md` | 格式边界（step/stl；其他走 `fc_export`）、manifest @2、校验器、cleanup 语义、GUI-only 边界 |

### 3.6 测试矩阵

| 层 | 用例 | 期望 |
|---|---|---|
| unit | `fc_deliver` 只接受 step/stl，其他格式明确拒绝并指引 `fc_export` | 不扩交付面 |
| unit | `sha256File` / `verifyManifest` 正常 / 缺文件 / 字节 / md5 / sha256 不符 / 非法 schema / 失败 manifest | 明确 pass / fail reason |
| host | `fc_deliver` step/stl fake RPC | 两个 export 记录，顺序与请求一致 |
| host | 默认 `formats` 缺省 | 仅 step + stl，保持兼容 |
| host | 非法 / 空 / 重复格式 | 非法值 `INVALID_ARGS` 且不调用 RPC；重复去重 |
| host | manifest @2 | schema / requested_formats / params / sha256 / freecad_version 字段断言 |
| host | `fc_deliver_verify` | `@1` / `@2` 正向；缺文件 / 字节 / md5 / sha256 / bad JSON / failed manifest 负向 |
| host | `cleanup_on_failure` | 默认保留；true 清理本次文件；目标已存在则前置拒绝 |
| host | 工具面 / 能力矩阵 | 39 = 14 读 + 25 写；`ADDON_WRITE_TOOLS` 仍 24；verify 只读 |
| e2e（真实 GUI） | flange 模板 → step/stl 交付 | `DELIVER_PASS`，两个 `code=OK` + `verify.ok=true`，manifest `@2` delivered |
| e2e（真实 GUI） | 交付后 `fc_deliver_verify` | `DELIVER_VERIFY_PASS`；篡改副本 → `DELIVER_VERIFY_FAILED` |
| 回归 | `e2e-headless` / `e2e-assembly` / `e2e-enclosure` | 不回归；无头仍不出 glb / 截图 / 选择 |

### 3.7 v2.13.0 完成定义（DoD）

- [ ] 上述测试矩阵全绿；`npm test`、`npm run docs:check`、`npm run test:all` 全通过。
- [ ] 真实 GUI e2e 的 step/stl 交付与 verify 成功；篡改副本失败。
- [ ] manifest @2 字段文档与 `references/deliver.md` 一致；旧 `@1` 可校验。
- [ ] 工具数 39 = 14 读 + 25 写；`ADDON_WRITE_TOOLS` 仍 24（`fc_headless` 是唯一不在 addon 写集合的写工具）。
- [ ] `CHANGELOG.md` 有 v2.13.0 条目；本地提交，不 push / publish。

## 4. v2.14.0 · 工程图并入交付 + 模板库 2.0

**目标**：让交付包不只包含 3D 制造文件，还能带工程图；让常用零件从「手搭特征树」变成可靠模板。

### 4.1 `fc_deliver` 可选工程图

**参数（扁平参数，沿用现有工具风格）**

| 参数 | 类型 | 默认 | 说明 |
|---|---|---|---|
| `drawing_format` | string | `none` | `none` / `pdf` / `svg` / `both`；`none` 时完全不调用 TechDraw |
| `drawing_views` | string | `front,top,iso` | 逗号分隔方向，透传 `fc_techdraw_export.views` |
| `drawing_title` | string | 空 | 透传 `title`；空则走 `fc_techdraw_export` 默认 |
| `drawing_scale` | number | 空 | 透传 `scale`；不给则自动 |
| `drawing_template` | string | 空 | 透传 `template`；不给则默认 ISO A4 横版 |

**流程**：在 step/stl 3D 导出全部成功后，对 `drawing_format` 指定的每个格式调用 `fc_techdraw_export`：

- `pdf` → 输出 `<out_dir>/<name>.drawing.pdf`；`svg` → `<name>.drawing.svg`；`both` → 两件。
- 参数：`doc_name`、`objects`（与交付相同的对象列表）、`views`、`title`、`scale`、`template`、`path`、`timeout`（复用 `fc_deliver.timeout`，每件独立预算）。
- manifest @2 新增 `drawing: []`，每项 `{ format, ok, code, path, bytes, md5, sha256, verify, text }`，与 `exports[]` 同构；`status` 仍为 `delivered` / `failed`。
- 任一 drawing 失败 → `DELIVER_DRAWING_FAILED` 并短路；manifest 落盘 `failed`；`cleanup_on_failure` 同样适用于 drawing 文件。
- 工程图不做 PDF/SVG 重开回读（TechDrawGui 无对应稳定接口）；`verify` 记录为 `null` 或文件存在性检查，完整性由 `sha256` + `fc_deliver_verify` 负责。**不要伪造 `verify.ok`。**
- GUI-only：`fc_headless` 仍不出工程图；`fc_deliver` 的 drawing 依赖 FreeCAD GUI + TechDraw 模板，失败文案指向 `fc_health` / 模板路径。

**配套改动**：`lib/tools/export.js` 的 `fc_techdraw_export` 成功回执增加结构化 `result: info`（现有 `FC_TECHDRAW_JSON` 已有 path / format / bytes / md5 / doc / page / views / objects）；`fc_deliver` 不再解析文本，直接读取 `result`。不改变现有文本格式。

**验收**：host 参数校验（`drawing_format` 非法值、views 非法方向、默认 `none` 不调用 TechDraw）；drawing 失败短路并落盘 failed；真实 GUI e2e 用 flange 模板交付 PDF + SVG，manifest `drawing` 两条记录且文件落盘；`fc_deliver_verify` 校验 drawing 文件；不启用 drawing 时 v2.13 step/stl 交付结果不变。

### 4.2 模板库 2.0

**新增 `plate`（矩形安装板）**

| 参数 | 默认 | 约束 |
|---|---:|---|
| `length` | 80 | > 0 mm |
| `width` | 60 | > 0 mm |
| `thickness` | 6 | > 0 mm |
| `hole_dia` | 6 | > 0 mm；四角安装孔 |
| `hole_inset` | 8 | 孔心距板边；需 `2*inset > hole_dia`、`length - 2*inset > hole_dia`、`width - 2*inset > hole_dia` |
| `center_bore_dia` | 0 | 0 = 无中心孔；> 0 时需 `< min(length,width)`，且 `sqrt((length/2-inset)^2 + (width/2-inset)^2) > (hole_dia+center_bore_dia)/2` |

- 特征链：`PlateBase`（AdditiveBox, L×W×T）→ 4 × `PlateHole`（SubtractiveCylinder，四角，Radius=hole_dia/2，Height=T+2，z=-1）→ 可选 `PlateCenterBore`（SubtractiveCylinder，中心，Radius=center_bore_dia/2，Height=T+2，z=-1）。
- 体积公式：`L*W*T − 4*(π/4*hole_dia²*T) − (center_bore_dia>0 ? π/4*center_bore_dia²*T : 0)`。
- `out["template"] = "plate"`；`params` 记录全部实际参数。

**新增 `standoff`（圆柱隔柱）**

| 参数 | 默认 | 约束 |
|---|---:|---|
| `outer_dia` | 10 | > 0 mm |
| `inner_dia` | 4 | 0 ≤ inner_dia < outer_dia；0 = 实心 |
| `height` | 12 | > 0 mm |

- 特征链：`StandoffBody`（AdditiveCylinder，Radius=outer_dia/2，Height=height）→ `inner_dia>0` 时 `StandoffBore`（SubtractiveCylinder，Radius=inner_dia/2，Height=height+2，z=-1）。
- 体积公式：`π/4*(outer_dia² − inner_dia²)*height`（`inner_dia=0` 时即 π/4*outer_dia²*height）。
- `out["template"] = "standoff"`；`params` 记录全部实际参数。

**实现要点**

- `lib/tools/partdesign.js`：`action=template` 的 host 校验增加 `plate` / `standoff` 分支；非法参数 `INVALID_ARGS`，不发起 RPC；默认值与上表一致；错误文案含参数名与约束。
- `lib/scripts/partdesign.js`：新增 `_pd_tpl_plate(doc)` / `_pd_tpl_standoff(doc)`；脚本端同样校验；沿用 `_pd_tpl_num` / `_pd_tpl_int` / `_pd_add_prim`；`_PdFail` 触发事务回滚；`out["created"]=True`。
- `_pd_main` 的模板白名单与错误文案加入两个新模板；`formatPartDesignStatus` 已能显示 `template` / `params`，无需大改。
- `fc_partdesign` description / `template` 参数说明保持 ≤250 字符；长参数表进 `references/partdesign.md`。

**验收**：host 对 `plate` / `standoff` 的非法参数（零 / 负尺寸、孔越界、孔重叠、中心孔碰角孔、内孔 ≥ 外径）逐个 `INVALID_ARGS` 且不调用 RPC；合法参数脚本含模板函数 / 事务；真实 GUI e2e 各生成 1 solid，体积与解析公式误差 < 0.01 mm³；`plate` 四角孔 + 可选中心孔特征链正确，`standoff` 实心 / 通孔两种分支正确。

### 4.3 文件改动清单

| 文件 | 改动 |
|---|---|
| `lib/tools/deliver.js` | drawing 参数校验 / 调用 / manifest `drawing` / `DELIVER_DRAWING_FAILED` |
| `lib/tools/export.js` | `fc_techdraw_export` 成功回执增加 `result`（结构化 info） |
| `lib/tools/partdesign.js` | `plate` / `standoff` host 校验；description / 参数说明 |
| `lib/scripts/partdesign.js` | `_pd_tpl_plate` / `_pd_tpl_standoff`；`_pd_main` 白名单；体积 / 特征链 |
| `lib/envelope.js` | `DELIVER_DRAWING_FAILED` 失败码 |
| `lib/manifest.js` | `fc_deliver` / `fc_partdesign` summary、e2e、notes 更新 |
| `tests/unit.mjs` | 模板脚本 / 校验 / 体积公式；drawing 参数纯逻辑 |
| `tests/host.mjs` | drawing 正负向；plate / standoff 参数校验与脚本透传；`fc_techdraw_export` result |
| `tests/e2e.mjs` | flange 交付 + drawing PDF/SVG；plate / standoff 真实体积断言 |
| `README×2 / docs/DETAIL.md / tests/BEHAVIOR_MATRIX.md` | `docs:gen` 重新生成；模板说明 / 当前状态同步 |
| `docs/ROADMAP.md / CHANGELOG.md / docs/LIMITATIONS.md / locale` | 版本、能力、边界、摘要 |
| `skills/freecad-modeling/references/partdesign.md` | plate / standoff 参数、约束、特征链、体积公式、示例 |
| `skills/freecad-modeling/references/deliver.md` | drawing 参数 / manifest 记录 / GUI-only / 失败码 |

### 4.4 测试矩阵

| 层 | 用例 | 期望 |
|---|---|---|
| unit | `partDesignScript` plate / standoff 参数透传 | 脚本含模板标记、事务、参数 |
| unit | plate / standoff 体积公式 | 与解析值一致（默认 / 自定义 / 边界） |
| host | `fc_deliver` drawing_format 非法 / 默认 none | 非法 `INVALID_ARGS`；none 不调用 `fc_techdraw_export` |
| host | drawing 失败注入 | `DELIVER_DRAWING_FAILED`，manifest failed，cleanup 行为 |
| host | `plate` / `standoff` 非法参数 | `INVALID_ARGS` 且不发起 RPC |
| host | `plate` / `standoff` 合法参数 | 脚本透传，回执 `OK` |
| e2e | flange → deliver drawing pdf+svg | manifest drawing 两条 + 文件存在 + verify pass |
| e2e | plate 默认 / 自定义 | 1 solid；体积 = 解析公式 ±0.01 mm³ |
| e2e | standoff 实心 / 通孔 | 1 solid；体积 = 解析公式 ±0.01 mm³ |
| 回归 | 不启用 drawing 的 step/stl 交付 | 与 v2.13 结果一致 |

### 4.5 v2.14.0 DoD

- [ ] drawing 默认关闭且不影响旧交付；真实 GUI PDF/SVG 进入 manifest 并通过 verify。
- [ ] `plate` / `standoff` host + 脚本双层校验；真实 e2e 体积断言通过。
- [ ] `fc_techdraw_export` 结构化 `result` 向后兼容（文本格式不变）。
- [ ] `unit / host / docs / docs:check / e2e` 全绿；`CHANGELOG.md` 有 v2.14.0 条目。
- [ ] 工具数保持 39（不新增工具）；`ADDON_WRITE_TOOLS` 仍 24。

## 5. v3.0.0 · 发布与部署

**目标**：把「本机能跑」变成「换一台机器也能按文档装好、按流程发版、按同一套门禁回归」。

### 5.1 setup doctor

- 新增 `scripts/setup-doctor.mjs`；`package.json` scripts 加 `"setup:check": "node scripts/setup-doctor.mjs"`。
- 只读探测：`FreeCAD.exe`、`freecadcmd.exe`、Python、addon 目录、RPC host / port、`fc_health` 关键状态；支持 `--json` 输出；不下载、不安装、不修改 profile、不访问外网（RPC 只连本机配置地址）。
- 输出结构建议：`{ ok, checks: [{ id, state: 'ok'|'warn'|'fail', detail, fix? }], summary }`；`ok=false` 时退出码非 0，便于 CI。
- 与 `fc_health` 分工：`fc_health` 给运行时能力矩阵；`setup:check` 给安装前 / CLI 诊断与修复步骤。
- 纯逻辑拆到 `lib/setup-doctor.js`（`diagnoseSetup(facts)`）以便 unit 测试；CLI 只做探测适配。

**验收**：本机运行报告 FreeCAD / freecadcmd / addon / RPC 健康；用临时伪造的缺失路径 / 端口报告可执行修复步骤；`--json` 可解析；无网络请求。

### 5.2 发布 workflow

- 新增 `.github/workflows/release.yml`；仅 `workflow_dispatch` 触发；输入 `version`（可选，必须与 `package.json` / `VERSION` 一致）。
- 步骤：checkout → setup Node → `npm test` → `npm run docs:check` → `npm pack --dry-run` → 校验版本三处一致 → 受保护 environment（如 `npm-release`）+ 手动审批 → `npm publish`（使用仓库 secret，不在日志打印）。
- 发布说明从 `CHANGELOG.md` 顶部版本段提取；不自动改写历史；不因 push 自动发布。
- 先以 dry-run / 非发布路径验证 workflow；实际 publish 需用户明确确认。

**验收**：`release.yml` dry-run 通过；版本不一致门禁失败；`npm pack --dry-run` 包含 `client.js`、`lib/config.js`、`skills/**/references`、`docs`；无 secret 泄漏。

### 5.3 迁移与运行手册

- 新增 `docs/MIGRATION.md`：semver 规则；`@1 → @2` manifest 兼容 / 校验器用法；v2.13 cleanup 语义；v2.14 drawing / 新模板；v3.0 setup / release；profile 升级步骤与「何时重载插件」。
- 更新 GUI nightly runbook（`docs/INTEGRATION.md` 或独立文档）：self-hosted runner 标签、FreeCAD / addon 前置、`workflow_dispatch` / schedule、工件上传、失败告警；不写 token / 机器绝对路径。
- 更新 README 文档表 / ROADMAP / PLAN 状态 / CHANGELOG。

**验收**：全新 profile 按 `MIGRATION.md` 可安装并运行 `fc_health`；nightly 文档与现有 `nightly-gui.yml` 一致；`docs:check` 通过。

### 5.4 文件改动清单

| 文件 | 改动 |
|---|---|
| `scripts/setup-doctor.mjs`（新） | CLI 探测 / `--json` / 退出码 |
| `lib/setup-doctor.js`（新） | `diagnoseSetup(facts)` 纯逻辑 |
| `package.json` | `scripts["setup:check"]` |
| `.github/workflows/release.yml`（新） | 手动触发 + 版本门禁 + 审批发布 |
| `docs/MIGRATION.md`（新） | 升级 / 兼容 / 发布说明 |
| `docs/INTEGRATION.md` / `docs/ROADMAP.md` / `README×2` / `CHANGELOG.md` | 入口与运行手册 |
| `tests/unit.mjs` / `tests/host.mjs` | `diagnoseSetup` / setup 参数 / 版本一致性断言（不启动真实发布） |

### 5.5 v3.0.0 DoD

- [ ] `npm run setup:check` 本机健康；伪造缺失路径 / 端口给出可执行修复步骤；`--json` 稳定。
- [ ] `release.yml` 非发布 / dry-run 路径通过；版本不一致失败；发布需手动审批。
- [ ] `npm pack --dry-run` 清单完整；全新 profile smoke 通过。
- [ ] `MIGRATION.md` 与 nightly runbook 完成；`docs:check` 全绿。
- [ ] 工具数保持 39；不新增运行时依赖。

## 6. 跨版本质量门与发布流程

### 6.1 每个版本的固定门禁

```text
node tests/unit.mjs
node tests/host.mjs
node tests/docs.mjs
node scripts/docs-gen.mjs --check
node tests/e2e.mjs            # 真实 FreeCAD GUI
node tests/e2e-assembly.mjs   # 真实 GUI / 装配
node tests/e2e-enclosure.mjs  # 真实 GUI / 外壳
node tests/e2e-headless.mjs   # freecadcmd，无需 GUI
```

- `npm test` = unit + host + docs；`npm run test:all` 再含四个 e2e。
- 涉及 GUI-only 的改动必须跑真实 GUI e2e；不能用 fake RPC 或 `fc_headless` 冒充。
- 涉及无头通道的改动必须跑 `e2e-headless`；保持「无头不承诺 glb / 截图 / 选择 / 工程图」的边界。
- 任何 docs / 工具清单改动后运行 `npm run docs:gen`，再 `npm run docs:check`；不要手改生成区域。

### 6.2 提交与发布纪律

- 每个 WP 一个本地提交（小步、可回退）；版本收口提交带版本号与测试计数。
- 版本完成后更新 `CHANGELOG.md`、`ROADMAP.md` 当前状态、`PLAN.md` 历史更新记录（如需）。
- **默认不 push、不 publish**；push / npm publish / GitHub release 必须由用户明确确认。
- 不新增运行时依赖（Node 内置 `node:crypto` / `node:fs` / `node:path` 可用）；Python 侧只用 FreeCAD 自带 + stdlib。

## 7. 风险登记表

| 风险 | 概率 | 影响 | 缓解 / 触发条件 |
|---|---|---|---|
| manifest @2 让旧消费者 / 旧产物不兼容 | 中 | 中 | 只加字段；`@1` 仍可校验；host 回归旧 fixture；文档写清迁移 |
| 把 `fc_deliver` 扩成六格式导致测试矩阵 / 交付承诺膨胀 | 中 | 中 | 保持 step/stl；3mf / glb / iges / brep 继续走 `fc_export`；只在真实打印场景出现后再评估 3MF |
| `cleanup_on_failure` 误删用户文件 | 低 | 高 | 默认 `false`；`true` 时目标已存在直接前置拒绝；只删本次新建；host 边界测试 |
| drawing 依赖 GUI / 模板，CI 难覆盖 | 高 | 中 | 默认关闭；GUI e2e / nightly；失败显式 `DELIVER_DRAWING_FAILED`；不伪造 verify |
| 新模板 / 新工具让文档计数漂移 | 中 | 中 | manifest + docs-gen 单一真源；DoD 清单；docs.mjs 计数断言（READ_N / specs 长度） |
| 发布自动化误发布 | 低 | 高 | 仅 `workflow_dispatch` + 受保护 environment + 手动审批；先 dry-run；不自动 push 发布 |
| 真实 GUI e2e 不稳定 / 超时 | 中 | 中 | 复用现有超时预算；失败时保留回执与日志；nightly 跑；不把偶发超时当通过 |
| FreeCAD 版本差异（26.3 以外） | 中 | 中 | 继续标注已验证组合；新增能力先用真实探针；失败给明确 code / 修复提示 |

## 8. 立即开工（v2.13.0 第一周）

- [ ] **WP1.1**：先写 host 测试（只接受 step/stl / 默认 / 非法格式指引 `fc_export` / 去重），再改 `lib/tools/deliver.js` 的错误文案与校验；跑 `node tests/host.mjs`。
- [ ] **WP1.2**：写 manifest @2 字段断言（`sha256` 64 位 hex、`requested_formats`、`params`），再实现 `node:crypto` 哈希；跑 host / unit。
- [ ] **WP1.3**：新增 `lib/deliver-integrity.js` 与 `lib/tools/deliver-verify.js`，注册第 39 个工具；先写 `verifyManifest` 正负向单测，再写 host 工具测试。
- [ ] **WP1.4**：实现 `cleanup_on_failure` 安全前置检查与清理；host 覆盖默认 / true / 已存在目标 / 清理失败。
- [ ] **WP1.5**：扩展 `tests/e2e.mjs` 10d 为 step/stl 交付 + verify；跑完整 e2e；更新 docs / 计数 / CHANGELOG；本地提交 v2.13.0。

---

*最后更新：2026-12-22 · 计划基线 v2.12.0 · 下一版 v2.13.0 · 详细执行计划（WBS / 接口 / 测试 / 风险）*
