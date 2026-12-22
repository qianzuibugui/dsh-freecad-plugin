# dsh-freecad-plugin · 下一阶段开发计划（v2.13 → v3.0.0）

> 基线：v2.12.0（2026-12-22）· 38 个工具（13 读 + 25 写）· unit 194 / host 50 / docs 19 · 完整 e2e 套件全绿。
> 本文件是 v2.12.0 之后的执行计划，**不是已完成清单**；每完成一项，把它从本文件挪到 [`ROADMAP.md`](ROADMAP.md) 的「已完成」并同步 `CHANGELOG.md`。
> v0.11 → v1.0 的历史计划见 [`PLAN.md`](PLAN.md)。

## 0. 目标、原则与非目标

**目标**：从「能交付」推进到「交付可信、可复用、可发布」——让一条 `fc_deliver` 产出的工程包能自证完整，让常用零件有可靠模板，让安装 / 发布 / 回归可重复。

**原则**

1. **先扩展现有工具，不堆工具**：能用 `fc_deliver` / `fc_partdesign` 参数表达的能力，不新增建模工具；只读校验器属于交付闭环，单独评估。
2. **兼容优先**：新增参数默认关闭，默认行为与 v2.12.0 一致；manifest 升版只做加字段，旧版仍可校验。
3. **垂直切片**：先写会红的断言 → 最小实现 → 真实 GUI / 无头 e2e → 文档生成与测试 → 本地提交。
4. **诚实边界**：GUI-only 的能力不假装无头可用；清理 / 发布类操作不做隐式破坏。
5. **质量门固定**：`npm test`、`npm run docs:check`、真实 GUI e2e、无头 / 装配 / 外壳 e2e 全部保持绿灯。

**非目标（本阶段明确不做）**

- DXF 导出、CAM / BIM 深水、更多关节类型、云服务 / 遥测、沙箱、自动下载或静默安装 FreeCAD。
- 不为「看起来全」增加建模工具；不重写既有几何 / 体检逻辑，继续复用 `fc_audit` / `fc_audit_mesh` / `fc_export`。

## 1. 版本总览

| 版本 | 主题 | 优先级 | 规模 | 依赖 | 关键结果 |
|---|---|---|---|---|---|
| **v2.13.0** | **交付包 2.0：完整、可验证、可清理** | ★★★ P0 | M（约 1 周） | 无，立即开工 | 六格式 + manifest @2（sha256 / 版本来源）+ 只读交付校验器 + 可选失败清理 |
| **v2.14.0** | **工程图并入交付 + 模板库 2.0** | ★★ P1 | M/L（约 1.5–2 周） | v2.13 的 manifest @2 / 校验器 | `fc_deliver` 可选 TechDraw PDF/SVG；新增 `plate` / `standoff` 模板 |
| **v3.0.0** | **发布与部署：可重复安装与发布** | ★ P2 | M（约 1 周） | v2.14 稳定后 | 环境自检引导 + 手动审批的发布 workflow + 迁移 / 升级说明 |

**执行顺序**：先做 v2.13.0（交付契约先稳定），再做 v2.14.0（模板与工程图复用该契约），最后 v3.0.0（发布自动化依赖前两者稳定）。v2.14 的模板脚本工作可在 v2.13 schema 冻结后与 drawing 工作并行。

## 2. v2.13.0 · 交付包 2.0

**目标**：`fc_deliver` 从「只产 step/stl」升级为「多格式、可自证、失败可清理」的交付门。

### 交付物

1. **六格式交付**
   - `fc_deliver.formats` 支持 `step / stl / 3mf / glb / iges / brep`，取值与 `EXPORT_FORMATS` 单一真源对齐；默认仍是 `step,stl`，去重、非法值在发起 RPC 前返回 `INVALID_ARGS`。
   - 每个格式复用 `fc_export` 的回读校验语义：`glb` / `iges` 按现有曲面制规则豁免实体体积，其余按既有严格校验；不支持 / 失败的格式必须显式失败，不静默跳过。
   - `glb` 等 GUI-only 能力的边界继续写进 `LIMITATIONS.md` 与 `references/deliver.md`。
2. **manifest @2（加字段，不改旧字段语义）**
   - `schema` 升为 `dsh-freecad-plugin/deliver-manifest@2`；保留现有 `version / generated_at / completed_at / doc / objects / out_dir / manifest / status / audit / mesh / exports / failure` 字段。
   - 顶层新增：`plugin_version`、`freecad_version`（能拿到时）、`requested_formats`、`params{linear_deflection, angular_deflection}`。
   - `exports[]` 新增 `sha256`；保留 `md5` 兼容旧消费者；`verify` / `ok` / `code` / `path` / `bytes` 语义不变。
   - 旧 `@1` manifest 不重写；新校验器同时识别 `@1` 与 `@2`。
3. **只读交付校验器 `fc_deliver_verify`（第 39 个工具，读）**
   - 参数：`manifest`（manifest 路径）；可选 `strict`（是否把缺少可选字段视为失败）。
   - 读取 manifest，校验 schema、`status`、每个 export 的文件存在性、`bytes`、`md5`、`sha256`；返回逐项结果与明确的通过 / 失败 code。
   - `isConcurrencySafe: true`；不发起 RPC；不修改文件；restricted 模式可读（不加入 `ADDON_WRITE_TOOLS`）。
4. **可选失败清理 `cleanup_on_failure`**
   - 参数为布尔，**默认 `false`**，保持 v2.12.0 的「失败保留现场」行为。
   - 为 `true` 时，只删除本次调用新建的导出文件；调用前已存在的同名文件不得删除；manifest 记录清理结果。
   - 清理失败不掩盖原始失败码，但在回执与 manifest 中给出清理失败详情。
5. **文档与测试**
   - 更新 `references/deliver.md`（六格式、manifest @2、校验器、清理语义、GUI-only 边界）、`lib/manifest.js` 工具清单、`docs-gen` 生成的 README×2 / DETAIL / BEHAVIOR_MATRIX，以及 `CHANGELOG.md` / `ROADMAP.md` / `LIMITATIONS.md` / locale。

### 验收判据

- **host（fake RPC）**：六格式均被接受；默认仍为 `step,stl`；非法格式不发起 RPC；manifest @2 字段齐全；`fc_deliver_verify` 对正常 manifest 通过，对缺文件 / 字节数不符 / md5 不符 / sha256 不符 / 非法 JSON 分别失败；`cleanup_on_failure=true` 只删除本次文件，`false` 保留现场。
- **真实 GUI e2e**：flange 模板 → `fc_deliver` 六格式 → `DELIVER_PASS`；manifest `@2`、`status:"delivered"`；六个 export 均 `code=OK` 且 `verify.ok=true`；`fc_deliver_verify` 通过；复制后篡改一个文件 → 校验器失败。
- **回归**：v2.12.0 的 step/stl 交付段仍绿；`unit / host / docs` 全绿；`docs:check` 无漂移；工具面 39 = 14 读 + 25 写。

### 规模与依赖

M（约 1 周）；无前置依赖，立即开工。**第一批垂直切片**：先做「六格式 + host 测试」，再做「manifest @2 + sha256」，然后「`fc_deliver_verify`」，最后「cleanup_on_failure」与真实 GUI e2e。

## 3. v2.14.0 · 工程图并入交付 + 模板库 2.0

**目标**：让交付包不只包含 3D 制造文件，还能带工程图；让常用零件从「手搭特征树」变成可靠模板。

### 交付物

1. **`fc_deliver` 可选工程图块**
   - 新增可选参数 `drawing`（对象，默认关闭，不改变 v2.13 行为）：`format` = `pdf` / `svg` / `both`，`views`（如 `front,top,iso`），可选 `title` / `scale` / `template`。
   - 3D 导出成功后调用 `fc_techdraw_export`；输出到 `out_dir` 的 `<name>.drawing.pdf` / `<name>.drawing.svg`；manifest @2 增加 `drawing` 记录（ok / code / path / bytes / md5 / 参数摘要）。
   - 工程图失败 → `DELIVER_DRAWING_FAILED` 并短路；manifest 落盘 `failed`；清理策略沿用 `cleanup_on_failure`。
   - GUI-only 边界：`fc_headless` 仍不出工程图；`fc_deliver` 的 drawing 依赖 FreeCAD GUI + TechDraw 模板，失败信息要能指向 `fc_health` / 模板路径。
2. **模板库 2.0**
   - 新增 `plate`（矩形安装板：`length / width / thickness / hole_dia / hole_inset`，四角安装孔；可选 `center_bore_dia=0`）。
   - 新增 `standoff`（圆柱隔柱：`outer_dia / inner_dia / height`；中心通孔，`inner_dia=0` 时实心）。
   - host 层先校验尺寸 / 孔位关系（`INVALID_ARGS` 不发起 RPC），脚本端再校验并包 `openTransaction` / `abortTransaction` 回滚；回执沿用 `template` / `params` / `created`；体积断言用独立解析公式。
   - `fc_partdesign` 的模板清单 / 参数说明同步进 `references/partdesign.md` 与工具 description（保持 ≤250 字符）。
3. **文档与测试**
   - `references/deliver.md` 增加 drawing 块；`partdesign.md` 增加 plate / standoff 参数、特征链、体积公式、边界。
   - 更新 manifest / docs-gen / CHANGELOG / ROADMAP / LIMITATIONS / locale。

### 验收判据

- **host**：drawing 参数校验（format / views / 默认关闭）；drawing 失败短路并落盘 failed；plate / standoff 非法参数（零/负尺寸、孔越界、内孔 ≥ 外径等）→ `INVALID_ARGS` 不发起 RPC；合法参数脚本含模板标记与事务。
- **真实 GUI e2e**：flange 交付 + drawing（PDF 与 SVG）→ manifest 记录 drawing 且文件落盘；`fc_deliver_verify` 对 drawing 文件做完整性校验；plate / standoff 各生成 1 solid，体积与解析公式误差 < 0.01 mm³。
- **回归**：不启用 drawing 时 v2.13 的六格式交付结果不变；`unit / host / docs` 全绿；`docs:check` 无漂移。

### 规模与依赖

M/L（约 1.5–2 周）；依赖 v2.13.0 的 manifest @2 与校验器。drawing 与模板两部分可在 v2.13 schema 冻结后并行；drawing 的真实 GUI 验收放到 nightly / 本机 GUI e2e，不用无头通道假装通过。

## 4. v3.0.0 · 发布与部署

**目标**：把「本机能跑」变成「换一台机器也能按文档装好、按流程发版、按同一套门禁回归」。

### 交付物

1. **环境自检 / 安装引导脚本**
   - 新增 `scripts/setup-doctor.mjs` 与 `npm run setup:check`：探测 FreeCAD.exe、freecadcmd、Python、addon 目录、RPC 端口与 `fc_health` 关键状态；输出可直接照做的修复步骤，支持 `--json`。
   - 不自动下载、不静默安装、不修改 profile；只读探测 + 指引。与 `fc_health` 的在线能力矩阵互补：一个给安装前 / CLI，一个给运行时。
2. **发布 workflow**
   - 新增 `.github/workflows/release.yml`，仅 `workflow_dispatch` 触发；校验 `package.json` 版本 == `lib/tool-specs.js` 的 `VERSION` == manifest 版本；运行 `unit / host / docs / docs:check`；执行 `npm pack --dry-run` 检查打包清单；发布步骤使用受保护 environment + 手动审批，不因 push 自动 publish。
   - 发布说明从 `CHANGELOG.md` 顶部版本段提取，禁止自动改写历史。
3. **迁移与升级说明**
   - 新增 `docs/MIGRATION.md`（或并入 DETAIL 的升级章节）：semver 规则、manifest `@1 → @2` 兼容策略、profile / 配置迁移步骤、何时需要重载插件。
   - 更新 README 文档表、ROADMAP、PLAN 状态与 CHANGELOG。
4. **GUI nightly 运行手册**
   - 在 `docs/INTEGRATION.md` 或独立 runbook 写清 self-hosted runner 标签、FreeCAD / addon 前置、工件上传与失败告警；不把任何 token / 机器路径写进仓库。

### 验收判据

- `npm run setup:check` 在本机报告 FreeCAD / RPC 健康；用临时伪造的缺失路径能给出可执行的修复步骤；无网络请求。
- `release.yml` 的 dry-run / 非发布路径通过；`npm pack --dry-run` 包含 `client.js`、`lib/config.js`、references、docs；版本不一致时门禁失败。
- 全新 profile 按 `MIGRATION.md` 能安装并运行 `fc_health`；文档与工具清单仍由 `docs:check` 把住。

### 规模与依赖

M（约 1 周）；依赖 v2.14.0 的 manifest / drawing 契约稳定；不新增运行时依赖。发布自动化必须可手动审批，不能在本阶段直接开启 push 自动发布。

## 5. 每个版本的 Definition of Done

- [ ] 先写会红的断言（host / unit / e2e 至少一层），再实现；修 bug 先有回归断言。
- [ ] `unit / host / docs` 全绿；`npm run docs:check` 无漂移。
- [ ] 涉及真实几何 / GUI 的改动补真实 e2e；涉及无头的补 `e2e-headless`；不拿 fake RPC 冒充真实 GUI。
- [ ] 新工具走「加新工具四步套路」：脚本 / 工具规格 / manifest + docs-gen / tests + e2e + BEHAVIOR_MATRIX + 6 处文档。
- [ ] 行为变化写进 `CHANGELOG.md` 与 `LIMITATIONS.md`；边界（GUI-only / 无沙箱 / 清理范围）不省略。
- [ ] 本地提交，不未经确认 push / publish。

## 6. 风险与缓解

| 风险 | 影响 | 缓解 |
|---|---|---|
| manifest @2 改动让旧消费者 / 旧产物不兼容 | 交付脚本或测试断裂 | 只加字段；`@1` 保留可读；校验器双版本；host 回归 |
| 六格式中 glb / iges 校验口径不同 | 误判失败或假通过 | 直接复用 `fc_export` 的 verify 语义；e2e 逐格式断言；不静默跳过 |
| `cleanup_on_failure` 误删用户文件 | 数据丢失 | 默认 `false`；只删本次调用新建的文件；先 host 测试再真实 e2e |
| drawing 依赖 GUI / 模板，CI 难覆盖 | 假绿或只在本地可用 | 默认关闭；GUI e2e / nightly；失败显式 `DELIVER_DRAWING_FAILED`；无头继续不出图 |
| 新模板 / 新工具让文档计数漂移 | docs 测试失败 / 模型误用 | manifest + docs-gen 单一真源；DoD 清单；docs.mjs 计数断言 |
| 发布自动化误发布 | 版本 / 包内容事故 | 仅 `workflow_dispatch` + 受保护 environment + 手动审批；先 dry-run |

## 7. 立即开工（v2.13.0 第一周）

- [ ] `fc_deliver` 六格式接受 + 默认 step/stl 不变 + 非法格式不发起 RPC（host 测试先行）
- [ ] manifest @2 字段 + `sha256`（host / 真实 GUI e2e）
- [ ] `fc_deliver_verify` 只读工具（manifest 注册 / 能力矩阵 / host 负向）
- [ ] `cleanup_on_failure` 默认 false + 只删本次文件（host 测试）
- [ ] 真实 GUI e2e：flange → 六格式交付 → verify pass / 篡改失败
- [ ] 文档：`references/deliver.md`、`lib/manifest.js`、README×2 / DETAIL / MATRIX、CHANGELOG、ROADMAP、LIMITATIONS、locale

---

*最后更新：2026-12-22 · 计划基线 v2.12.0 · 下一版 v2.13.0*
