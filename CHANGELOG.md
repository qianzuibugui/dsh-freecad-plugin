# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [3.1.1] - 2026-12-22

### Fixed

- **`fc_headless` 重 stdout 下结果标记丢失**（实测缺陷：6 文档循环 + 大量 OCCT 导出统计后只在结尾 `fc_hl_emit` 一次 → stdout 里 FC_HL_JSON 标记缺失、连退出横幅都丢，回执折成 `HEADLESS_NO_RESULT` 但作业实际已完成；循环内逐次 emit 则稳定）。harness 改**双通道**：`fc_hl_emit` 除打标记外把同内容写 `<script>.result.json`；父进程 stdout 无标记时从 result 文件恢复（`meta.warning` 注明），作业结束统一清理两个临时文件。+2 单测（恢复路径假 spawn 回归 / wrapper 双通道契约）。
- 同步修正 `buildHeadlessScript` 旧断言（标记经 `_line` 单变量承载）。

### Added

- **`skills/freecad-modeling/references/parts-library.md`**（第 13 份 reference）：零件库目录与递归大写 `.FCStd` 语义（小写不列出，实测）、`fc_part_insert` mergeProject + 防越界、建库三条路（社区全量 / sparse checkout / 自建）、社区零件约定（分类子目录 / 双格式 / 参数化简单 / 作者许可属性）、库即代码构建器（工作区 `parts-library/` catalog + 幂等构建器）、headless 标记坑、GUI 浏览器宏用法。SKILL.md 深水参考加对应分支。
- 本机 FreeCAD 安装 `PartsLibrary.FCMacro` 到 macros 目录并预置库目录参数（`User parameter:Plugins/parts_library` destination），GUI 浏览器免首次对话框。

### Changed

- 版本 3.1.0 → 3.1.1；单测 217 → **219**（headless 双通道恢复 + wrapper 契约）；host 69 / docs 19 不变；references 12 → **13**（docs.mjs 断言同步）。**工具面保持 40（14 读 + 26 写），无运行时契约变更。**

## [3.1.0] - 2026-12-22

### Fixed

- **`fc_obj_get` 每次成功调用静默失败**：`lib/tools/objects.js` 使用 `MAX_EXEC_TEXT` 但 import 列表漏了它——成功路径必抛 ReferenceError，被 `guardToolExecute` 折成 `TOOL_INTERNAL_ERROR`。泛测传 `{}`（必填校验提前返回）与 e2e 只 say 不 assert，故被全绿掩盖。修复 import + host 回归断言（fake RPC 成功路径）。
- **RPC 失败路径全坏（`downHint`）**：`env.downHint` 是返回字符串的 getter，而 30+ 处调用点是 `downHint()` 函数形式——每次 RPC 失败（用户最需要修法提示时）抛 TypeError 折成 `TOOL_INTERNAL_ERROR`。改为返回函数的 getter（调用点不变；host / port 调用时现读，设置页改端口后提示同步）+ unit 回归。
- **多版本共存选错 addon 目录**：`lib/launch.js` `addonDirCandidates` 用 `sort().reverse()` 字典序，v9 排在 v26 前（'9' > '2'）。改数字版本降序 + 回归用例。
- **`fc_audit_mesh` / `fc_mesh_repair` 脚本错与质量 FAIL 混淆**：ERR 标记（脚本抛异常）曾折成 `MESH_FAIL`；归 `SCRIPT_FAILED`（质量结论仍用 `MESH_FAIL`）。
- **`fc_rt_job` / `fc_task_status` 业务失败误标**：RPC 已成功（addon 应答）却标 `RPC_FAILED`；归 `EXEC_FAILED`（传输失败 vs 业务失败语义收敛）。
- **cam 数值无守卫**：`lib/scripts/cam.js` `Number(opts.x)` 缺 isFinite，NaN 经 `JSON.stringify` 静默变 Python None → 深处 TypeError；`scripts/_shared.js` 新增 `num()` 守卫（cam-args 已在 host 侧拦截，此为纵深防御）。
- **cam `STEPDOWN` / `STEPOVER` 零值被当 None**：生成 Python 的 `if STEPDOWN else` 把合法 0 判 falsy；改 `is not None`。face / pocket 两处初修时漏了 **profile 分支的第三处**——由 `tests/v310-demo.mjs`（成果演示测试）抓出并补齐，unit cam 契约断言同步覆盖三个分支。
- **enclosure 散热槽负长度**：小板 `board_h - 10` / `- 6` 可为负 → OCC 报错；clamp ≥ 4.0。
- **`fc_cam` 缓存 exportsDir 配置**：解构缓存了 volatile getter（设置页改导出目录后相对 gcode_path 不生效）；改 `env.exportsDirCfg` 现读 + 删死分支。

### Changed

- **回执 marker 提取收敛**：`lib/tools/_shared.js` 新增 `parseExecMarker`（json / parse_failed / err / none 判别式提取，`errJson` 选项），替代 audit / assembly / cam / enclosure / export / objects / partdesign / sketch / spreadsheet 的 16 处 indexOf→split→JSON.parse 复制块；`fc_export` 补 `stillRunningResult`（此前是唯一不查的 execute_code 工具，超时会落 NO_RECEIPT 而非 TIMEOUT_STILL_RUNNING + task_id）。
- **超时解析统一**：`fc_export` / `fc_rt_do` / `fc_fem_run` 的手搓超时解析收进 `resolveExecTimeout`（非法 timeout → INVALID_ARGS；fc_export 默认预算保持 `EXPORT_RPC_TIMEOUT` 180s；fc_fem_run 默认 600s 与 addon 一致）。
- **ERR 载荷单行化 + JSON 化 & Python 公共前导**：`lib/scripts/_shared.js` 新增 `fcPrelude()`（`_fc_resolve_doc` 文档解析 / `_fc_err_out` 单行 JSON 错误上报 / `_fc_dry_run` 克隆回滚）；assembly / enclosure / measure / partdesign / spreadsheet 五家族以一行 wrapper 接入，收敛 ~300 行逐字重复样板；`parseExecMarker` 解析 JSON 载荷（stage 加前缀），旧文本载荷原样保留（未迁移家族向后兼容）。py_compile 语法门补 cam×3 / techdraw×2 / reloadSafety / audit 带 docName。
- **`lib/partdesign-args.js` 抽出**：模板参数校验（94 行内联）迁出 `tools/partdesign.js`，对齐 cam-args / enclosure-args 模式；消息逐字不变（host / e2e 断言依赖）。
- **`fc_deliver` execute 拆分**：318 行巨型 execute → 20 行编排骨架 + 8 个命名 stage 函数（parse / setup / 工具检查 / audit / mesh / export / drawing / finalize；行为逐字节不变，host 15 条交付编排断言全绿）。
- **交付哈希流式化**：`md5File` / `sha256File` 改 4MB 分块 `readSync`（数百 MB STEP/STL 的内存尖峰 / OOM 风险）。
- **头注腐烂清理 + 防复发**：index.js / tool-specs.js / envelope.js / capabilities.js 的过时计数（38 / 39 / 34 工具、WRITE_TOOLS 25 项）清除；unit 新增不变量断言（头注「N 个 fc_* 工具」「WRITE_TOOLS N 项」== TOOL_ORDER / manifest 真源）。
- **CI 加固**：ci / nightly-gui / release 的 action 按 commit SHA pin（GitHub API 解析的真实值）；`permissions: contents: read`（release publish 保留 contents: write + environment 审批）；`timeout-minutes` + `concurrency`；e2e-headless 的 choco FreeCAD 安装加缓存（key 世代号 `freecad-e2e-v1`，可复现）；release.yml 的 version 改经 `env:` 传参（消除 `${{ inputs.* }}` 内插脚本注入面）。
- 版本 3.0.0 → 3.1.0；单测 211 → **217**（parseExecMarker 四态 / fcPrelude 契约 / downHint 回归 / num 守卫 / ERR JSON 载荷 / cam NaN 守卫并入既有契约断言 / addon 版本排序用例）；host 68 → **69**（fc_obj_get 成功路径回归）；docs 19 不变。**工具面保持 40（14 读 + 26 写），无新增依赖；ERR 载荷与回执码向后兼容（旧文本载荷 / 旧码仍识别）。**

## [3.0.0] - 2026-12-22

### Added

- **安装诊断 `npm run setup:check`**：`lib/setup-doctor.js`（`diagnoseSetup(facts)` 纯逻辑，10 项检查，unit 合成 facts 全覆盖）+ `scripts/setup-doctor.mjs`（CLI 探测适配：复用 launch / headless / rpc 探测层；`--json`；`DSH_*` 环境变量覆盖；退出码 0 / 1 / 2）。只读——不下载、不安装、不改 profile、不访问外网（RPC 只连配置的本地地址）。检查项：Node（基线 = `engines.node` 单一真源）/ bundle 识别 / 版本一致性 / FreeCAD.exe / freecadcmd / Python / addon 目录（legacy 副本提醒）/ RPC（端口 + addon 应答）/ exportsDir / git 状态；每个 FAIL / WARN 带可执行 `fix`。与 `fc_health` 分工：前者运行时能力矩阵，后者安装前 / 终端诊断。
- **发布门禁 `npm run release:check`**：`scripts/release-check.mjs`——版本三处一致（package.json = CHANGELOG 顶部 [x.y.z] = market-entry `versions[0]`；`--expect <version>` 可选加严）→ `docs:check` 无漂移 → unit / host / docs 全绿；`scripts/pack-check.mjs`——`npm pack --dry-run --json` 内容门（入口 / lib / runtime / skills references / docs / locale 关键条目齐全，防 files 白名单改漏发残包）；`scripts/changelog-notes.mjs`——发布说明从 CHANGELOG 当前版本段提取（缺段 exit 1）。
- **发布 workflow**：`.github/workflows/release.yml`——**仅 `workflow_dispatch`**（inputs：`version` 可选、`publish` 默认 false），绝不因 push / tag 自动发布。gates job：release:check + pack-check + `npm pack` 工件上传（无 secret）；publish job：`if: inputs.publish` + 挂受保护 `npm-release` environment（人工审批，仓库侧配置 required reviewer + `NPM_TOKEN` secret）→ `npm publish --access public` + 从 CHANGELOG 段生成 GitHub Release。
- **文档**：`docs/MIGRATION.md`（semver 规则 / 升级步骤与「何时重载插件」/ manifest @1→@2 兼容 / v2.13 cleanup 语义 / v2.14 drawing 与新模板 / v2.15 CAM / 发布流程 / setup:check 用法）；`docs/INTEGRATION.md` 新增「GUI nightly 与发布运行手册」；`docs/PLAN-v3.0.md` 执行计划与验收存档。

### Changed

- 版本 2.15.0 → 3.0.0；单测 206 → **211**（diagnoseSetup 合成 facts 五例：健康 / 三项 fail 带 fix / warn 不挡 ok / 版本不一致与 Node 基线 / 端口开但 addon 不应答）；host 68 / docs 19 不变；**工具面保持 40（14 读 + 26 写），无运行时契约变更、无新增依赖**。P3 里程碑按 [`docs/PLAN-v3.0.md`](docs/PLAN-v3.0.md) 执行。

## [2.15.0] - 2026-12-22

### Added

- **`fc_cam` CAM 平面立铣契约 op（第 40 个工具，写）**：`lib/tools/cam.js` + `lib/scripts/cam.js` + `lib/cam-args.js`。2.5D 平底立铣刀平面立铣：`face` 面铣 / `pocket` 型腔铣 / `profile` 轮廓铣；stock = model 包围盒；一次调用建 Path Main Job + 平底刀 ToolController（直径 / 进给 / 转速）+ op（MillFacing / Pocket / Profile）+ 重算 + 质量门（compute / bounds / post）+ 可选 G-code 后处理落盘（`post` 默认 generic，`gcode_path` 相对路径按 config.exportsDir 解析）。新码 `CAM_PASS` / `CAM_FAILED`（`error.details.stage` ∈ doc / model / geometry / compute / bounds / post / script）。「只关注平面立铣」：不做 3D 曲面 / 钻孔 / 螺纹 / 多轴 / 转台 / 槽铣；不做刀路仿真（GUI 能力）。
- 深度语义探针沉淀（FreeCAD 26.3 CAM 工作台，freecadcmd 实测）：MillFacing StartDepth / FinalDepth 为绝对 Z、StepDown 分层（PassExtension 清零以保包络门）；Pocket Base = pocket 底面（Z = stock_top − depth 的水平面自动选，`faces` 可覆盖）；Profile FinalDepth 绝对 Z + Side ∈ Outside / Inside；ToolController.SpindleDir ∈ Forward / Reverse。

### Changed

- 工具面 39 → 40（14 读 + 26 写）；`ADDON_WRITE_TOOLS` 24 → 25；版本 2.14.0 → 2.15.0；单测 203 → 206 / host 64 → 68 / docs 19；P2 里程碑按 [`docs/PLAN-v2.15.md`](docs/PLAN-v2.15.md) 执行，原「v3.0.0 发布与部署」顺延 P3。

## [2.14.0] - 2026-12-22

### Added
- **`fc_deliver` 可选工程图（drawing）**：新增 `drawing_format`（`none` 默认 / `pdf` / `svg` / `both`）、`drawing_views`（默认 `front,top,iso`）、`drawing_title` / `drawing_scale` / `drawing_template`。3D 导出全部成功后，对每个 drawing 格式调用 `fc_techdraw_export`（GUI-only），输出 `<out_dir>/<name>.drawing.pdf` / `.svg`。manifest @2 新增 `drawing: []`，每项 `{format, ok, code, path, bytes, md5, sha256, verify, text}` 与 `exports[]` 同构；工程图不做 PDF/SVG 回读（TechDrawGui 无稳定接口），`verify` 记 `null`（不伪造 `verify.ok`），完整性由 `sha256` + `fc_deliver_verify` 负责。任一 drawing 失败 → `DELIVER_DRAWING_FAILED` 并短路，manifest 落盘 `failed`；`cleanup_on_failure` 同样适用于 drawing 文件。`drawing_format` 非法 / `drawing_views` 非法方向 / `drawing_scale` 非正 → `INVALID_ARGS` 不发起 RPC；`none` 时完全不调用 TechDraw（v2.13 行为不变）。
- **`fc_partdesign action=template` 新增 `plate` / `standoff`**：`plate`（矩形安装板：`length` / `width` / `thickness` / `hole_dia` 四角孔 / `hole_inset` / `center_bore_dia` 可选中心孔；特征链 PlateBase + 4×PlateHole + 可选 PlateCenterBore；体积 = L·W·T − 4·(π/4·hole_dia²·T) − 中心孔）与 `standoff`（圆柱隔柱：`outer_dia` / `inner_dia` 0=实心 / `height`；特征链 StandoffBody + 可选 StandoffBore；体积 = π/4·(outer_dia² − inner_dia²)·height）。host 层先校验（非法 `INVALID_ARGS` 不发起 RPC），脚本端 `_pd_tpl_plate` / `_pd_tpl_standoff` 再校验并包事务，失败回滚；`_pd_main` 模板白名单与 dispatch 加入两者。
- **`fc_techdraw_export` 结构化 `result`**：成功回执附 `result: info`（path / format / bytes / md5 / doc / page / views / objects），供 `fc_deliver` 直接读取、不再解析文本；现有文本格式不变、向后兼容。

### Changed
- `lib/deliver-integrity.js` 的 `verifyManifest` 抽出逐条校验并扩展校验 `manifest.drawing[]`（与 `exports[]` 同构；`verify=null` 不报错，只在校验对象明确 `ok=false` 时报 `verify_not_ok`）；`checked` 计数含 drawing。
- `lib/envelope.js` 新增失败码 `DELIVER_DRAWING_FAILED`。`lib/manifest.js` 更新 `fc_deliver` / `fc_partdesign` summary / e2e / notes。
- 版本 2.13.0 → 2.14.0；工具数保持 **39**（不新增工具，14 读 + 25 写）；`ADDON_WRITE_TOOLS` 仍 24。

### Tests
- `tests/unit.mjs` 199 → **203**：plate / standoff 脚本生成（模板函数 / 事务 / 参数 / 默认值 / 校验分支）+ `verifyManifest` drawing[]（与 exports 同构、verify=null 不报错、篡改 sha256/md5 mismatch 但不 bytes mismatch）。
- `tests/host.mjs` 57 → **64**：drawing 默认 none 不调用 TechDraw / drawing_format·views·scale 非法 `INVALID_ARGS` / drawing both → manifest.drawing 两条 + verify checked=4 / drawing 失败 `DELIVER_DRAWING_FAILED` + cleanup / plate·standoff 非法参数 `INVALID_ARGS` 不发起 RPC / 合法参数脚本透传 / `fc_techdraw_export` 结构化 result。
- `tests/e2e.mjs` 10d 扩展：plate 默认 / 带中心孔、standoff 通孔 / 实心真实体积 = 解析公式 ±0.01 mm³；法兰 `fc_deliver` drawing pdf+svg → manifest drawing 两条 + 文件落盘 + `fc_deliver_verify` pass（checked=3）。`tests/docs.mjs` 19（READ_N / 工具数 / 计数同步）。

## [2.13.0] - 2026-12-22

### Added
- **`fc_deliver_verify` 只读交付校验（第 39 个工具，读）**：`lib/tools/deliver-verify.js` + `lib/deliver-integrity.js`。读取 manifest（`manifest` 必填，`strict` 默认 true），校验 schema @1/@2、`status=delivered`、`exports` 非空、每件文件存在、`bytes` / `md5` / `sha256` 一致、`verify.ok` 不为 false；@2 严格模式还要求 `requested_formats` / `params` / `freecad_version` / 每件 `sha256`。不重新体检、不导出、不发 RPC；`isConcurrencySafe: () => true`，restricted 模式可用，不加入 `ADDON_WRITE_TOOLS`。成功码 `DELIVER_VERIFY_PASS`，失败码 `DELIVER_VERIFY_FAILED`。
- **`fc_deliver` manifest @2**：schema 升为 `dsh-freecad-plugin/deliver-manifest@2`，新增 `freecad_version`（拿不到写 null，不为版本号额外发 RPC）、`requested_formats`、`params{linear_deflection, angular_deflection}`（未显式给时记录默认 0.1 / 0.5）、每件 export 的 `sha256`。保留 `version` 表示插件版本与全部旧字段；`@1` 旧 manifest 不重写，新校验器同时识别 @1/@2。
- **`cleanup_on_failure` 可选清理**：`fc_deliver` 参数，默认 false（保留现场）；true 时在发起 RPC 前检查所有目标导出文件与 manifest 是否已存在，已存在则 `INVALID_ARGS` 且不写 manifest。失败时只删除本次尝试新建的导出文件，manifest 仍落盘 `status=failed` + `failure` + `cleanup{requested,removed,failed}`；清理失败不掩盖原始失败码，只在回执文本与 `cleanup.failed` 中标注。

### Changed
- `fc_deliver` 保持 step/stl 双件套；`formats` 为空 / 非 step/stl 的文案明确指向 `fc_export`（3mf / glb / iges / brep 继续由 `fc_export` 提供）。成功回执与 manifest 行带 sha256。
- 工具面 38 → 39（14 读 + 25 写）；版本 2.12.0 → 2.13.0；`T.deliverVerify` 超时 30s；`CODES` 新增 `DELIVER_VERIFY_PASS` / `DELIVER_VERIFY_FAILED`。
- manifest 文档（`lib/manifest.js`）、README×2、DETAIL、ROADMAP、LIMITATIONS、INTEGRATION、locale、market-entry、SKILL、`references/deliver.md` 同步到 v2.13.0。

### Tests
- `tests/unit.mjs` 194 → **199**：新增 sha256File / md5File 标准哈希、verifyManifest @2 相对路径正向、@1 兼容与 @2 严格字段缺失、文件缺失 / bytes / md5 / sha256 / verify 失败分支、非对象 / 非法 schema / 非 delivered / 空 exports。
- `tests/host.mjs` 50 → **57**：新增格式边界指引、cleanup_on_failure=true 失败删除本次文件且保留 manifest、默认 false 保留现场与目标已存在前置拒绝、verify @2 正向 + 同长度篡改、@1 / 缺文件 / 非法 JSON / 缺参数、failed manifest 与 @2 缺 sha256 严格/宽松。
- `tests/docs.mjs` 19（READ_N 13 → 14、工具面 39、英文描述 `Thirty-nine tools`）；`tests/e2e.mjs` v2.12 交付段升级为 manifest @2 并追加 verify 正反向断言。

## [2.12.0] - 2026-12-22

### Added
- **`fc_deliver` 交付包（第 38 个工具，写）**：`lib/tools/deliver.js` 一条命令串起交付流水线——`fc_audit`（须 `AUDIT_PASS`）→ `fc_audit_mesh`（每个目标须 `MESH_PASS`）→ `fc_export` `step` / `stl`（默认两件套，`verify=true` 回读）→ Node 侧写 `<out_dir>/<name>.manifest.json`。任一步失败即短路，manifest 仍落盘 `status:"failed"` + `failure{code,text,details}`；依赖工具抛异常折算为 `TOOL_INTERNAL_ERROR` 并继续走失败 manifest 路径。参数：`doc_name` / `objects`（逗号分隔，默认全部带 Shape 对象）/ `out_dir`（默认 `config.exportsDir`，再退当前目录）/ `name`（默认 `deliver`，拒绝路径分隔符与 `..`）/ `formats`（只支持 `step` / `stl`，默认 `step,stl`）/ `linear_deflection`（默认 0.1）/ `angular_deflection`（默认 0.5）/ `timeout`（每件导出，20–750s，默认 300）。manifest schema `dsh-freecad-plugin/deliver-manifest@1`：schema / tool / version / generated_at / completed_at / doc / objects / out_dir / manifest / status / audit / mesh[] / exports[]（format·ok·code·path·bytes·md5·verify·text）/ failure。失败码：`DELIVER_AUDIT_FAILED` / `DELIVER_MESH_FAILED` / `DELIVER_EXPORT_FAILED` / `DELIVER_OUTPUT_FAILED` / `DELIVER_MANIFEST_FAILED`；成功 `DELIVER_PASS`。`ADDON_WRITE_TOOLS` 加入 `fc_deliver`（restricted 模式同样阻断）。
- **`fc_partdesign action=template` 参数化模板**：`lib/scripts/partdesign.js` 内置 `flange`（法兰盘：`outer_dia` / `inner_dia` / `thickness` / `bolt_count` / `bolt_circle_dia` / `bolt_dia`，特征 FlangeDisk / FlangeBore / FlangeBoltHole / FlangeBoltPattern）与 `bracket`（L 形支架：`length` / `width` / `height` / `thickness` / `hole_count` / `hole_dia`，特征 BracketBase / BracketWall / BracketHole ×N）。host 层先校验（`INVALID_ARGS` 不发起 RPC），脚本端再校验并包 `openTransaction` / `commitTransaction`，失败或结果无效 `abortTransaction` 回滚；回执带 `template` / `params` / `created`，`formatPartDesignStatus` 多显示 `template <name> · params <JSON>`。实测：flange（od=80, idd=30, th=10, n=4, bc=60, bd=8）→ 4 特征 / 1 solid / 41186.28 mm³；bracket 默认 → 1 solid / 26300.708 mm³。
- **DSH 设置页配置卡片**：新增 `lib/config.js`（schemastery schema，6 字段：`freecadExe` / `freecadCmdExe` / `python` / `exportsDir` / `rpcHost` / `rpcPort` 1–65535；导出 `Config`）与 `client.js`（ModuleLoader 注册、zh/en 字典、staged 草稿、dirty/invalid/saving/failed、恢复默认 / 放弃 / 保存、只读提示）；`index.js` 导出 `Config`，`package.json` 加 `exports["./client"]` / `files: client.js` / `dsh.client` 与 optional peers。设置保存后 volatile 即时生效，无需重启；`cordis.patch.yml` 仍可用。
- **`skills/freecad-modeling/references/deliver.md`**（第 12 份 reference）：`fc_deliver` 流程 / 参数 / manifest schema / 失败码 / 实测坑 / 最小示例；`partdesign.md` 新增模板章节（参数默认值、约束、特征链、体积公式、示例）。

### Changed
- `fc_audit` 新增 `doc_name` 过滤（只体检指定文档）；`fc_export` 成功与 `EXPORT_VERIFY_FAILED` 回执都带结构化 `result`（format / path / bytes / md5 / verify 等）与顶层 `verify`。
- 版本 2.11.0 → 2.12.0；工具面 37 → 38（13 读 + 25 写）；manifest / docs:gen 生成的 README×2 / DETAIL / BEHAVIOR_MATRIX 工具表同步（新增 `fc_deliver`，`fc_partdesign` 摘要加 template）。
- `fc_launch` 修复缺 import（`downHint` 等使用处裸引用 → 函数调用），相关健康检查 / 启动诊断不再因 ReferenceError 失败。
- `fc_audit` 修复失败路径变量遮蔽：`let fail = 0` 遮蔽了 `lib/receipt.js` 的 `fail()`，导致无效对象体检时抛 TypeError 被折成 `TOOL_INTERNAL_ERROR`；改名 `failed` 后正确返回 `AUDIT_FAIL`。

### Tests
- `tests/unit.mjs` 189 → **194**：新增 fc_audit docName 过滤、flange / bracket 模板脚本、模板参数校验分支、`formatPartDesignStatus` template 行等断言。
- `tests/host.mjs` 40 → **50**：fc_partdesign template 非法参数（不发起 RPC）/ 合法脚本透传；fc_deliver 成功编排（audit + 逐对象 mesh + step/stl + manifest 字段）/ `formats=stl` + 精度·timeout 透传 / audit 失败 / mesh 失败 / 导出回读失败 / 依赖抛异常 / 非法参数；fc_export 成功与回读失败的结构化 result + verify。
- `tests/docs.mjs` 19（references 11 → 12、`Thirty-seven tools` → `Thirty-eight tools`，新增 deliver.md 断言）；README / SKILL / DETAIL / ROADMAP / PLAN / LIMITATIONS / INTEGRATION / market-entry / locale 同步到 v2.12.0。
- `tests/e2e.mjs` 新增 10d 真实 GUI 端到端段：独立 `fc_plugin_test_v212` 文档 → `flange` 模板（1 solid / 41186.2797 mm³）→ `fc_deliver`（`DELIVER_PASS`，manifest `delivered`，STEP/STL 落盘且 `verify.ok`）→ `bracket` 默认模板（1 solid / 26300.708 mm³）；`lib/manifest.js` 的 fc_deliver e2e 记录同步，BEHAVIOR_MATRIX 重新生成。

## [2.11.0] - 2026-12-22

### Fixed
- **契约收口（v2.10.0 评审 P0，见 `docs/REVIEW-20261222.md`）**：
  - `lib/envelope.js` 的 CODES 补齐 fc_headless 的 6 个失败码：`HEADLESS_CHANNEL` / `HEADLESS_TIMEOUT` / `HEADLESS_NO_RESULT` / `HEADLESS_SPAWN` / `HEADLESS_INTERNAL` / `SCRIPT_FAILED`（此前 `isKnownCode === false`，与「完整码表见 CODES」矛盾）。
  - `lib/headless.js` 新增 `headlessFailCode(kind)`：kind → `HEADLESS_*` 映射（未知 kind 折成 `HEADLESS_INTERNAL`），`lib/tool-specs.js` 的 fc_headless 失败回执改用它。
  - `lib/skill.js`：去掉 `bundledSkillCache` 模块级缓存，`readBundledSkill()` 每次读盘；provider 的 `list` / `get` 每次取最新正文（读不到回退注册快照）——修「升级后旧会话 skill 仍是 v2.9.0 / 35 工具」。
  - `docs/LIMITATIONS.md` 删掉「2D 工程图 / DXF 已移除」旧句（v2.10.0 已恢复 TechDraw）；`tests/docs.mjs` 新增该旧句的断言，并把 `TECH_RE` 改名 `DXF_RE`（消息改为「已移除的 DXF」）。
- 测试：unit 177 → 180（CODES 字面量 ⊆ 码表 / headless kind → code / skill 改文件即读新正文）；docs 16 → 17（LIMITATIONS 旧句回归）。host 37 不变。
- 新增评审文档 `docs/REVIEW-20261222.md`（结构 / 功能面 / 问题清单 / 优化建议）。

### Changed（v2.11.0 契约收敛，P1）
- **信封显式化**：新增 `lib/receipt.js`（`ok(code, text, extra)` / `fail(code, text, extra)`，校验码表语义）；`lib/envelope.js` 新增 `rpcFailCode(r)` 与 `NO_VIEW` / `ATTACHMENT_FAILED` / `NO_SELECTION` 码；`_format.js` 新增 `sketchVerdict(info)` / `commentFailCode(r, res)`；`applyEnvelope` 尊重显式 ok/code，显式 `details` 并入 `error.details`。37 个工具的每条返回路径都改为 `ok()/fail()` 显式声明（不再依赖中文正则分类；`classifyReceipt` 仅作旧工具兜底）。
- **拆单体**：`lib/tool-specs.js` 3,379 行 → 组装入口（`createToolSpecs` + `TOOL_ORDER` + re-export）；37 个工具规格拆到 `lib/tools/*.js`（health / scene / objects / comments / audit / export / sketch / spreadsheet / partdesign / assembly / fem / enclosure / headless + `_constants` / `_env` / `_shared` / `_format` / `_fem-probe`）。`lib/scripts.js` 3,677 行 → re-export；脚本生成器拆到 `lib/scripts/*.js`（audit / measure / export / doc / sketch / spreadsheet / partdesign / assembly / enclosure + `_shared`）。旧 import 路径不变。
- **文档生成**：新增 `lib/manifest.js`（37 工具清单：family / mode / 中英摘要 / 方法 / e2e / notes）+ `lib/docs-gen.js` + `scripts/docs-gen.mjs`；`npm run docs:gen` 从 manifest 生成 README.md / README.en.md / DETAIL.md / BEHAVIOR_MATRIX.md 的工具表（HTML 注释标记区域），`npm run docs:check` 与 `tests/docs.mjs` 断言「已提交文档 == 重新生成结果」。
- **描述瘦身**：37 个工具 description 全部 ≤ 250 字符（合计 14,340 → 6,693 字符，约 −53%）；长坑细节留在 references；新增第 11 份 reference `skills/freecad-modeling/references/enclosure.md`，assembly.md / headless.md 补齐边界说明。
- **fc_health 降本**：`T.health` 40s → 60s；FEM 探测结果 TTL 缓存 5 分钟（`lib/tools/_fem-probe.js`，只缓存成功结果；`cfg.femProbeTtlMs` / `cfg.femProbeNow` 测试接缝）；GUI 忙（quiescent=false 或 gui_dispatch.state=busy/stuck）时跳过 execute_code 探测，不占 GUI 线程。
- **能力矩阵一致性**：restricted 下 `matrix.export` / `matrix.fem` / `matrix.parts` 也标 degraded（与同一份文本里 fc_export / fc_fem_run / fc_part_insert 工具行同口径）；fc_parts_list 仍为只读 ok。
- **CI**：`.github/workflows/ci.yml` 新增 `e2e-headless` job（windows-latest + choco 装 FreeCAD → `FC_FREECAD_CMD` → `node tests/e2e-headless.mjs`）；新增 `.github/workflows/nightly-gui.yml`（self-hosted + nightly / workflow_dispatch 跑 GUI e2e）。
- 测试：unit 180 → 186（receipt 助手 / 显式 code 扫描 / sketchVerdict·commentFailCode / FEM 探测 TTL 缓存与 GUI 忙跳过 / 能力矩阵 restricted 一致性）；host 37 → 40（描述 ≤250 字符 / 37 工具显式 ok·code / fc_health 缓存）；docs 17 → 19（manifest 一致性 / docs:gen 无漂移）。

### Changed（v2.11.0 P2）
- **TechDraw 页面尺寸从模板推导**：`techDrawScript` 不再硬编码 297×210——新页读 `tpl.Width/Height`、复导出读 `page.Template`（读不到或 ≤0 才回退 A4），象限布局随页面尺寸缩放；回执新增 `page_w / page_h`。A3 横版模板（420×297）已用 e2e 验证。
- **命名去混淆**：`T.launch` → `T.asyncLaunch`（它是 `fc_rt_do_async` 的预算，`T.fcLaunch` 才是 fc_launch）；`capabilities.js` 的 `WRITE_TOOLS` → `ADDON_WRITE_TOOLS`（只列走 addon RPC 的 23 个写工具，不含 fc_headless；manifest 的 `WRITE_TOOLS` 仍是 24 写）。单测断言 24 − 23 = fc_headless。
- **`npm run clean:out`**：新增 `scripts/clean-out.mjs`——按文件名时间戳 `YYYYMMDD-HHMMSS` 分组保留最近 N 次（默认 3，`--keep N`；`--dry-run` 只报告），删更早产物及变空的子目录，固定名产物（日志 / headless_e2e.* / fc_td_e2e.* 等）不动。首次执行清掉 321 个旧文件 / 17.2 MB（363 → 42 个文件）。
- **fc_headless 同文档并发提醒**：`lib/headless.js` 在插件进程内按 resolve 后的 doc 路径计数在跑的无头作业；同一 `.FCStd` 并发启动时第二个回执带 `meta.warning`（工具文案 `⚠ 同一 .FCStd 已有 N 个无头作业在跑——并发写可能互相覆盖，建议串行`），跑完解除；跨进程 / GUI 同时改同一文件仍无法感知，调用方需自行串行。
- 测试：unit 186 → 189（ADDON_WRITE_TOOLS 口径 / fc_headless 同文档并发 warning / clean:out 规划与执行）；e2e 新增 A3 页面尺寸断言（`page_w=420 / page_h=297`）。

## [2.10.0] - 2026-12-22

### Added
- **恢复 TechDraw 工程图（GUI 通道）**——v2.0.0 移除后的回归，只恢复 PDF/SVG 页面导出 + 尺寸标注，**DXF 仍不在工具面**。
  - `fc_techdraw_export`（第 36 个工具，写）：建页（默认 ISO A4 横版模板，带图框 + 标题栏）+ 投影视图（views: front/back/top/bottom/left/right/iso，按象限铺开）→ PDF/SVG；自动回填标题栏 FC-Title / FC-Date / FC-SC；`page` 给定时复导出已有页面（忽略 objects/views/scale/title/template）；`format` 只支持 pdf/svg；`timeout` 可选（默认 300s / 上限 1800s）。
  - `fc_techdraw_dimension`（第 37 个工具，写）：给已有页面的投影视图加 `DrawViewDimension`——type: Distance / DistanceX / DistanceY / Radius / Diameter / Angle / Angle3Pt；`refs` 0 基子元素名（`Edge0` / `Vertex0`）；`page` / `view` 缺省自动选；`x` / `y` 不给自动放在尺寸几何旁；`format` / `measure_type` / `label`。
  - `lib/scripts.js`：恢复 `techDrawScript` / `techDrawDimensionScript`（FreeCAD 26.3 实测：导出前 `doubleClicked()` + `updateGui()`，导出后 `activateView("Gui::View3DInventor", False)` 切回 3D，标题栏 EditableTexts 只写不读，`getRawValue()` mm / `getText()`，`view.X` Quantity 取 `.Value`）。
  - `lib/tool-specs.js`：新增两个工具规格 + `T.techdraw = HOST_MAX`；`lib/capabilities.js`：写工具集加入两个新工具，`EXPORT_FORMATS` 补上 v2.8.0 已支持的 iges / brep（能力矩阵 export 行此前只列 4 种）。
  - `skills/freecad-modeling/references/techdraw.md`（第 10 份 reference，恢复并删去 DXF 节）。
- 测试：unit 172 → 177（techdraw 脚本 5 条）/ host 32 → 37（参数契约 + INVALID_ARGS 拦截 + timeout 透传 / still_running / 回执解析）/ docs 16；e2e 新增 TechDraw 段（PDF + 双视图 SVG + 标题栏回填 + 导出后截图恢复 + DistanceX=20 + page 复导出 SVG 文本 "20"）。
- 文档同步到 v2.10.0（37 工具 = 13 读 + 24 写）：README×2 / SKILL / references/techdraw / DETAIL / LIMITATIONS / ROADMAP / PLAN / INTEGRATION / CHANGELOG / BEHAVIOR_MATRIX / market-entry.json / locale ×2 / package description。

### Fixed
- `fc_health` 能力矩阵 export 行补列 iges / brep（`EXPORT_FORMATS` 同步到 6 种）。

## [2.9.0] - 2026-12-21

### Added
- **无头通道 `fc_headless`**（第 35 个工具，写）：spawn 独立的 **freecadcmd** 进程跑 Python——批处理 / CI / 无桌面会话（RDP 断开、会话锁定）场景，不接管用户的 FreeCAD、不占 GUI 线程。
  - 参数：`code`（内联 Python）与 `script`（.py 绝对路径）二选一；`doc` 可选 .FCStd 绝对路径（`freecadcmd doc.FCStd script.py`——先开文档再跑脚本，批处理改既有文件的入口）；`timeout` 秒（默认 300，上限 1800）。
  - 脚本调 `fc_hl_emit({...})` 回结构化结果；不调则 stdout 尾部随回执带回。独立进程 → `isConcurrencySafe=true` 可并行。
- **`lib/headless.js`**：与 GUI 通道（lib/rpc.js → addon XML-RPC）平行的第二条传输。
  - 候选探测：config.freecadCmdExe → `FC_FREECAD_CMD` → freecadExe 同目录推导 → 安装目录扫描（Program Files / (x86) / LOCALAPPDATA\Programs 下 FreeCAD*\bin\）；只缓存命中。
  - `FC_HL_JSON` 标记协议：脚本打标记（`ensure_ascii=True` 纯 ASCII），传输侧按行扫描取最后一个解析 JSON；**不靠 exit code**（实测 freecadcmd 未捕获异常 exit code 仍是 0）。
  - harness：脚本内 `sys.stdout.reconfigure(encoding="utf-8")`（freecadcmd 默认 gbk，PYTHONIOENCODING 实测无效）+ 用户源码 **base64 内嵌**（⚠ JSON 字面量 + json.loads 会被 Python 解析期还原 \n 破坏编码）+ try/except 异常折成 `{ok:false, error:traceback}` + 没 emit 补默认 note。
  - one-shot 进程管理：StringDecoder UTF-8 增量解码 / 超时 kill（独立进程，不影响用户 GUI）/ 临时脚本即删 / 全程不抛异常折回执。
- **fc_health 能力矩阵 headless 行**：只 existsSync 探测（不 spawn，诊断不等 ~2s）；fc_headless 工具状态只看 headless 探测——RPC 挂了它照样能用。回执加「无头通道（freecadcmd）」行。
- **`freecadCmdExe` 配置**（cordis.patch.yml config 段）。
- **`references/headless.md`**（skill 第 9 份 reference）：FC_HL_JSON 协议 + harness + 探针结论 + 批量配方（一次 spawn 跑一批，别一文件一进程）+ SOP。
- **`tests/e2e-headless.mjs`**（七段，**全程不需要 GUI**——通道分离做对了的验收判据）：A Part 布尔体积 / B 异常兜底 / C 导出回读（step·brep·iges + stl·3mf 网格路径 + glb 边界）/ D PartDesign 解析体积（Origin + Z_Axis + PolarPattern）/ E Assembly 求解挪件（Fixed 关节 JCS 重合）/ F doc 生命周期（文件参数 + 文档名 = 文件名干）/ G ViewObject 边界（ShapeColor AttributeError）。freecadcmd 探测不到时 SKIP + exit 0。

### Changed
- **探针实测沉淀**（FreeCAD 26.3，2026-12-21，写进 lib/headless.js 文件头 + references/headless.md + LIMITATIONS + BEHAVIOR_MATRIX）：
  - freecadcmd stdout 默认 **gbk**（中文 Windows），PYTHONIOENCODING 环境变量对它无效；
  - 无头可用：Part 布尔 / Sketcher solve / PartDesign 全套（Body Origin + XY_Plane + Z_Axis，pad/pocket/PolarPattern 体积与解析值一致）/ Spreadsheet（公式 + 中文）/ Assembly（JointObject + 求解器真的挪零件）/ 事务 abort / 存盘重开 / step·brep·iges 导出回读；
  - GUI-only（诚实拒绝，不静默降级）：glb（ImportGui "Cannot load Gui module in console application"）/ 截图 / 选择 / ShapeColor（ViewObject 恒 None，AttributeError）；
  - stl / 3mf 是网格格式：`Part.export` 报 File format not supported → 走 MeshPart.meshFromShape + Mesh 写（与 GUI 通道 fc_export 同款）；
  - 文件参数打开的文档名 = **文件名干**（不是文件内部 Name）。
- **通道分离的诚实边界**：LIMITATIONS「不是无头服务」改写为「GUI 工具不是无头服务 + v2.9.0 可选无头通道（能力面更窄）」；安全边界注明 fc_headless 不经 addon、不受 access_policy / restricted_mode 限制；ROADMAP v3.0.0 的无头通道条目划掉移入已完成。
- 工具数 34 → 35（13 读 + 22 写）；单测 161 → 172 / host 28 → 32 / docs 16（计数链同步）；README×2 / SKILL / DETAIL / locale / market-entry / package 描述同步。

## [2.8.0] - 2026-12-21

### Added
- **`fc_partdesign` PolarPattern（`pattern_kind=polar`）**：圆周阵列走工具层，法兰螺栓孔不再需要 `fc_rt_do` 裸写。
  - 参数：`originals` + `angle`（总角度 deg，默认 360，范围 (0, 360]）+ `occurrences`（默认 2）+ `direction`（轴对象名，不给 = Body 的 `Z_Axis`）+ `reversed`；`pattern_kind=linear`（默认）行为不变（spacing 间距阵列）。
  - FreeCAD 26.3 实测语义：`Mode="Extent"`；`Angle=360` 时按 `occurrences` 均布（避免首尾重叠，0°/90°/180°/270°），部分角度按 `Angle/(occurrences-1)` 含两端点（90°/3 → 0°/45°/90°）。
  - host 层预检：`pattern_kind` 白名单 / linear 缺 spacing / polar angle 越界 → 可读错误，不发起 RPC；Python 端二次校验 angle 范围。
- **`fc_export` iges / brep**：与 step 同走 `Part.export`，回读 `Part.read`。
  - IGES 是曲面制（回读 solids=0）→ `structure_ok` 豁免实体体积校验（同 glb）；BREP 保留实体 → 严格体积容差（同 step）。
  - 自动命名后缀 `.iges` / `.brep`；path 后缀一致性检查接受 `.iges` / `.igs`。
- **`fc_assembly` 其余 7 种关节 e2e smoke**（`tests/e2e-assembly.mjs` D 段）：Fixed / Cylindrical / Ball / Distance / Angle / Perpendicular / Parallel，每种独立文档 + Box1（grounded）+ Box2 + 显式 JCS → solve 0 + JCS 全局帧几何不变量断言（重合 / 共轴 / 原点对齐 / 平面间距 / 轴夹角 / 垂直 / 平行）。

### Changed
- **关节求解器边界诚实标注**（FreeCAD 26.3 探针 fc_joint_probe1-4 实测）：
  - **Parallel 标 experimental**：强制力依赖初始位形——两 JCS 恰垂直且共轴时 solve 返回 0 但不挪零件；一般初始位形（如 45°）正确收敛。e2e 用 45° 初始位形断言 Z 轴平行。
  - **Perpendicular 限制**：无法处理两 JCS 平行的初始位形（FreeCAD `JointObject.preventParallel` 记载的求解器限制）；非平行初始位形正确强制垂直。
  - 工具描述 / DETAIL / LIMITATIONS / BEHAVIOR_MATRIX 同步标注。
- e2e 法兰段（段 12 ①-7）圆周阵列从 `fc_rt_do` 裸写切到 `fc_partdesign` 工具层（`pattern_kind=polar`），保留解析体积断言 π·(40²−10²−4·3²)·10。
- e2e 导出循环从四格式扩到六格式（+ iges / brep，含回读校验断言）。
- 版本 / 文件头注释 / README ×2 / SKILL / DETAIL / ROADMAP / PLAN / BEHAVIOR_MATRIX / market-entry.json / package description 同步到 **v2.8.0**；工具数仍 34。

### Tests
- unit 158 → **161**：pattern_kind 默认 linear / polar 透传（PolarPattern + Axis + Angle + Extent + Z_Axis 默认轴 + angle 校验）；exportScript iges / brep 分支（Part.export + Part.read + structure_ok 豁免 + 严格体积）；py_compile 门加 exportIges / exportBrep / partDesignPolar。
- host 25 → **28**：fc_partdesign pattern_kind 契约（参数 + 描述）；polar 校验（非法 kind / linear 缺 spacing / angle 400·0 → 拦截；合法 polar → 发 rpc 且脚本含 PolarPattern）；fc_export 接受 iges / brep（注入 rpc）+ path 后缀不一致拦截。
- docs 16（VERSION 2.8.0 / 计数与实测一致）。
- `tests/e2e.mjs`：9m-3 PolarPattern（圆盘 Ø80×10 + 孔 Ø8 → 360°/4 孔体积 48254.863 解析式 + Angle/Occurrences/Mode 回读）；导出六格式；法兰①-7 走工具层 polar。
- `tests/e2e-assembly.mjs`：D 段 7 种关节 smoke（几何不变量）。

## [2.7.0] - 2026-12-21

### Added
- **`fc_enclosure` host 层参数校验（`lib/enclosure-args.js`，纯函数 / 无 IO）**：
  - 数值必须有限且为正；明确「0 = 关闭」的 `corner_radius` / `seam_chamfer` / `port_clearance` / `port_fillet` / `port_chamfer` 允许 0；缺板参时列出 `board_w/h + mount_pitch_x/y` 缺失项。
  - 结构关系：`pilot_dia < standoff_od`；安装孔（含孔径边缘）不越板边；接口开窗不越板边（front/back 按 `board_w`，left/right 按 `board_h`）；同边接口窗口区间不重叠（贴边不算重叠）。
  - `ports` 形状校验：合法 JSON 字符串 / 对象、边名、`[type, pos]` 两元组、类型白名单、有限数值位置；`snap_sides` 规范化并校验 `auto` / 逗号列表。
  - snap 窗口带与接口带冲突预检（复用 Python 端 z 带公式）：腔高不够时直接报错并建议 `cav_z`，`press` 不受此限制。
  - 所有失败统一 `ok:false` / `code:"INVALID_ARGS"`，在生成 / 执行 Python 之前拦截，不发起 RPC。
  - `PORT_SIZES` 单一真源：`lib/scripts.js` 的 Python 端表由 `enclosure-args.js` 导出生成，避免 host / Python 两处漂移。
- **可选 `timeout`（秒）**：`fc_enclosure` / `fc_sketch` / `fc_spreadsheet` / `fc_partdesign` 新增参数（默认 300s，上限 1800s）；RPC 预算 = `timeout + 15s`，`T.model = HOST_MAX`（1830000ms）覆盖内部最坏值。
- **`still_running` 回执保留 `task_id`**：上述工具收到 `mutation_outcome:"still_running"` 时返回 `TIMEOUT_STILL_RUNNING`（`ok:false`）并指引用 `fc_task_status` 取最终结果，不再落到「没有产出回执」。
- **RPC 子进程 UTF-8 增量解码**：`lib/rpc.js` 导出 `createUtf8Stream`（`StringDecoder`），daemon 与一次性 spawn 两条路径的 stdout/stderr 均使用；多字节 UTF-8（中文 / ✓ / emoji）跨 chunk 不再被 `String(d)` 截坏。

### Changed
- `fc_enclosure` execute 改为 `resolveExecTimeout` → `validateEnclosureArgs` → `enclosureScript`，参数错误统一走 `invalidArgs`；`fc_measure` / `fc_assembly` 的非法 timeout 也统一 `INVALID_ARGS`。
- `fc_enclosure` / `fc_sketch` / `fc_spreadsheet` / `fc_partdesign` 的 `timeoutMs` 统一用 `T.model`（或 `T.do`）覆盖最坏内部预算；`__internals` 增加 `resolveExecTimeout` / `invalidArgs` / `stillRunningResult` / `validateEnclosureArgs`。
- 版本 / 文件头注释 / README ×2 / SKILL / DETAIL / ROADMAP / PLAN / BEHAVIOR_MATRIX / market-entry.json 同步到 **v2.7.0**；工具数仍 34。

### Tests
- unit 141 → **158**：新增 enclosure-args 校验（预设展开、数值、ports 形状/边界/重叠、snap_sides、snap 带冲突、缺板参、错误累计）+ invalidArgs / stillRunningResult / resolveExecTimeout / createUtf8Stream 跨 chunk UTF-8。
- host 21 → **25**：新增 timeout 参数契约 + T.model 预算；sketch / spreadsheet / partdesign 非法 timeout → `INVALID_ARGS`；fc_enclosure 非法数值 / ports / snap → `INVALID_ARGS`（均不发起 RPC）。
- docs 16（VERSION 2.7.0 / 计数与实测一致）；`tests/e2e.mjs` 的 sketch / spreadsheet / partdesign dry-run 带 `timeout` 冒烟；`tests/e2e-enclosure.mjs` 的 B 段带 `timeout`，新增 F 段 host `INVALID_ARGS` 负向（wall 0 / 接口越界 / 重叠 / 卡扣边 / snap 带冲突）。

## [2.6.1] - 2026-12-21

### Fixed
- **`fc_enclosure` 五关判据不再假绿**：
  - `mesh` 纳入 `self_int` / `invalid_points` / `corrupted_facets`，并要求 `facets > 0`（自交网格不再 PASS）。
  - `holes` 要求 `n == 4` 且 4 个实测中心与期望位置对齐（缺一个角孔不再因跨度相同而通过）。
  - `snap` 逐边归因（重叠体质心 → 最近的边），`snap_sides` 每一边都必须咬合；`press` 增加就位检查。
  - `fit` 改为真实几何：板实体放铜柱顶上，`base.common(board)` 干涉 ≈ 0、板 + clearance 包络也装得进内腔、四边实测间隙 ≥ clearance、z 净空 ≥ 0。
  - `audit` 要求 Base / Lid 体积 > 0。
  - criteria → code 的映射抽成纯函数 `enclosureVerdict`（`__internals`），press 失败不再被漏判成 PASS。
- **`fc_assembly drive` 非 Z 轴 Revolute 量测**：转角按关节 JCS 局部 Z 的四元数投影（`2·atan2(qz,qw)`），不再用世界 `getYawPitchRoll()[0]`；绕 X / Y / 斜轴 drive 60° 正确。`components` 加 `quaternion` / `axis_angle`（>180° 归一化），`yaw` 保留兼容。
- **`fc_health` 能力矩阵**：`WRITE_TOOLS` 补 `fc_enclosure`；restricted 下所有写工具（含 fc_export / fc_fem_run / fc_part_insert）统一 degraded；`fc_launch` 在 RPC 不可达时不再 unavailable（走本地 launch 状态）。
- **addon 目录探测**：`detectAddonDir` 版本化目录优先（`v26-3\Mod\FreeCADMCP`），根目录 `Mod\FreeCADMCP` 只作 legacy fallback 并在回执标注；新增 `addonDirCandidates` / `isLegacyAddonDir`。
- **写操作事务**：`fc_enclosure`（Base/Lid）、`fc_assembly` 所有 mutating action（create / add_part / add_joint / ground / solve / drive / release / suppress / delete / explode / resume）、`fc_partdesign create_body` 包事务；异常 / solve≠0 / drive_mismatch → abort + `rolled_back: true`；回执返回实际对象名（重复调用 → Base001 / Lid001 + note）。

### Tests
- unit 132 → **141**：enclosure 判据 / enclosureVerdict / 事务 / assembly 轴量测 / capabilities restricted / addon 候选顺序 / create_body 事务。
- host 21（VERSION 2.6.1）。
- docs 13 → **16**：当前状态版本 = VERSION；market-entry.json 版本 / 描述 / 工具数；旧计数不得残留；测试计数与实测一致（unit / host）。
- `tests/e2e-enclosure.mjs` 加 A-neg（自交 → mesh false、缺孔 n=3 → holes false、切左钩 → 仅 right 咬合）、A.repeat（Base001 / Lid001 + note）、A-tall（cav_z=5 press → ENCLOSURE_FIT_FAILED + 事务回滚零残留）。
- `tests/e2e-assembly.mjs` 加 A-txn（坏 placement 的 add_part 回滚 / 合成 solve=-3 → abort）与 C 段（X / Y / 斜轴 Revolute drive 60°：achieved / axis_angle / quaternion / 解析位置）。
- 文档同步：README ×2 / SKILL / DETAIL / ROADMAP / PLAN / BEHAVIOR_MATRIX / package description / market-entry.json / 文件头注释；工具数仍 34。

## [2.6.0] - 2026-12-21

### Added
- **`fc_enclosure` 造型优化（v2.6.0）**：
  - **接口独立开窗**：每个接口按 `PORT_SIZES` 的真实高度切，不再用整条接口带高度。`port_clearance`（默认 0.4 mm）只加在孔底；孔顶 = 板上表面 + 接口高度（`PORT_SIZES` 已含名义余量）。孔四角 `port_fillet`（默认 0.8 mm），外口 45° `port_chamfer`（默认 0.4 mm）。
  - **外轮廓柔化**：外竖边 `corner_radius`（默认 2.4 mm，自动限制 ≤ wall）；底盒顶边 + 顶盖底边 `seam_chamfer`（默认 0.5 mm）形成 V 形分模线；底盒底边 0.8 mm / 顶盖顶边 0.4 mm 倒角。
  - **卡扣减量 + 指槽**：默认只保留对边 2 个卡扣；`snap_sides` 可指定 `auto` 或 `front/back/left/right` 逗号列表（auto 选端口最少的对边，并列取 left/right）。无卡扣边自动切 `finger_notch`（默认 true，8×1.2 mm），可设 `notch_width` / `notch_height`。
  - 回执 `dims.ports`（每个接口实际 z 范围）、`dims.style`（圆角/倒角/卡扣边/指槽）与格式化文本「造型 / 卡扣 / 指槽」行。
  - `dims.port_band` 现在是**实际开孔 z 包络**：rpi4b/rpi5 `[8.5,25.4]`、zero2w `[8.6,13.0]`（旧 `[6.4,25.4]` / `[6.4,13.0]`）。
  - `_enc_measure_holes` 只统计轴线竖直的底孔圆柱面，避免接口圆角与底孔同半径时误计。

### Tests
- unit 129 → **132**（接口独立开窗 / 圆角倒角 / 外轮廓 / 卡扣自动选边 / 指槽 / formatter）
- host 21（参数契约加 7 个新数字参数 + `snap_sides` / `finger_notch`；VERSION 2.6.0）
- `tests/e2e-enclosure.mjs` 更新 D/E 段：实际孔高探针（例如 zero2w micro USB 顶部 z=12.8 实心、mini HDMI 同高处仍通；rpi5 USB-C 顶部 z=13.5 实心）、卡扣数 2、指槽探针、外圆角/倒角探针；五段仍 `ENCLOSURE_PASS`
- 文档同步（README ×2 / SKILL / DETAIL / ROADMAP / PLAN / LIMITATIONS / BEHAVIOR_MATRIX / package description）；工具数仍 34。

## [2.5.0] - 2026-12-21

### Added
- **`BOARD_PRESETS.zero2w`（Raspberry Pi Zero 2 W 预设）**：65×30 小板、板厚 1.6、孔距 58×23（3.5 inset、Ø2.7）；
  三个外部接口都在 **front（y=0）长边**：mini HDMI 12.4、micro USB 41.4（数据 OTG）、micro USB 54.0（PWR）。
  数值按官方机械图 RP-008358-DS（65 / 30 / 58 / 23 / 3.5 / 12.4 / 41.4 / 54）与 STEP 实测
  （板厚 1.6；连接器口宽 11.2 / 8.0、板上高度 3.45 / 2.7）。
  - `cav_z` 预设值 16.0 → 外形 70.8×35.8×18.4，接口带 z=[6.4,13.0]，卡扣窗口带 14.8–17.4（在接口带上方）。
  - 另一条长边是 40-pin GPIO（未开孔）；microSD 槽在 +x 短边、CSI 排线座在 −x 短边（本工具只切接口带，未含）。
- **`PORT_SIZES.mini_hdmi`（12.0×4.0）与 `PORT_SIZES.micro_usb`（8.8×3.2）**：mini HDMI / micro USB 开孔类型（Zero 2 W 用）。

### Tests
- unit 128 → **129**（zero2w 预设字段 + mini_hdmi / micro_usb 在 PORT_SIZES 表里）
- host 20 → **21**（zero2w 预设字段 / 三接口都在 front 边断言）
- `tests/e2e-enclosure.mjs` 新增 E 段：zero2w + snap → ENCLOSURE_PASS（dims 70.8×35.8×18.4、port_band [6.4,13.0]、holes 实测 58×23），
  实体探针确认 front 三接口被挖空、带上下 / back / left / right 墙实心。
- 文档同步（README ×2 / SKILL / DETAIL / ROADMAP / PLAN / LIMITATIONS / BEHAVIOR_MATRIX / package description）；工具数仍 34（无新工具）。

## [2.4.0] - 2026-12-21

### Added
- **`BOARD_PRESETS.rpi5`（Raspberry Pi 5 预设）**：与 Pi 4 同外形（85×56、58×49 孔距、3.5 inset、Ø2.7 孔），接口布局按官方 STEP（RP-004882-DD）实测：
  - front（y=0 长边）：USB-C 11.2、micro HDMI 25.8 / 39.2
  - right（x=85 短边）：网口 10.2、USB 3.0 叠层 29.05、USB 2.0 叠层 47.0（网口与 USB 叠层相对 Pi 4 换了位置）
  - 无 3.5mm 音频口；microSD / 电源键在 left 边（本工具只切接口带，未含）
  - `cav_z` 预设值 27.0 → 外形 90.8×61.8×29.4，接口带 z=[6.4, 25.4]，容得下叠层 USB-A（最高 ~16.5mm）与官方 Active Cooler（~13.7mm）
- **`PORT_SIZES.usb_stack`**：单个 USB-A 叠层开孔（15.0 × 16.5 mm），Pi 5 有 2 个、Pi 4 也有 2 个。
- **预设可给 `cav_z` 默认值**：`fc_enclosure` 的 `cav_z` 现在按「显式参数 → 预设 → 16.0」取值（此前预设的 cav_z 被忽略）。
- 回执 `dims.port_band`（接口开孔带的 z 范围）+ 文本回执多一行「接口带: z … – … mm」。

### Fixed
- **`rpi4b` 预设左右镜像**：官方 DXF 实测 USB/网口在 **right** 边（x=85，USB 叠层 8.6 / 27.3，网口 45.75），旧预设错写成 left；正面 USB-C 11.2 / HDMI 26.0、39.5 / audio 54.0 也按 DXF 重校。
- **接口带高度漏了板厚**：`want = max_h + 1.0` → `want = board_t + max_h + 1.0`（`max_h` 是板上表面以上的高度）。旧公式带顶只到「板底 + max_h」，叠层 USB-A / 网口上沿会被墙挡住。
- **腔高不够时不再静默截断接口带**：`band_h < want` 现在直接报 `内腔太矮：接口开孔带需要 … mm，cav_z=… 只给 … mm；加大 cav_z（建议 ≥ …）`（旧版取 min() 静默缩小，五关判据仍全绿）。
- 两个预设的 `cav_z` 都改为 27.0（旧 16.0 只够 8mm 接口带，盖不住 14–16mm 高的接口）。

### Tests
- unit 126 → **128**（usb_stack / board_t 接口带公式 / 腔高报错 / port_band 回执 / 预设端口类型都在 PORT_SIZES 表里）
- host 19 → **20**（rpi5 预设字段 + rpi4b 右手性修正断言）
- `tests/e2e-enclosure.mjs` 新增 D 段：rpi5 + snap → ENCLOSURE_PASS（dims 90.8×61.8×29.4、port_band [6.4,25.4]），并用实体探针确认开孔真的落在官方坐标上（front USB-C/HDMI、right eth/USB 叠层均被挖空；band 上下与墙实心）+ rpi4b 右手性探针。
- 文档同步（README ×2 / SKILL / DETAIL / ROADMAP / PLAN / LIMITATIONS / BEHAVIOR_MATRIX / locale）；工具数仍 34（无新工具）。

## [2.3.0] - 2026-12-21

- **新增外壳生成契约 op `fc_enclosure`（第 34 个工具，写）**：「板子尺寸 → 自动出盒 + 卡扣」一次调用——生成 Base（外形 / 内腔 / 铜柱 + M2.5 底孔 / 接口开孔 / 底部散热槽）+ Lid（平板 / 卡扣臂或压合唇 / 散热槽）+ 卡扣窗口与 undercut 卡肩（snap 闭合时）。
    - **设计沉淀**（来自 2026-12-21 RPi 4 盒子会话）：① z 带避让——接口开孔占一条 z 带，卡扣窗口自动抬到该带上方，零冲突；② gap / lip / hook 联动——卡臂间隙给卡肩让位、钩外凸形成咬合、窗口顶部 lip 熔接实壁形成 undercut；③ lead-in 斜坡——钩底外缘 45° 导入角（截面拉伸真几何）；④ 抬盖测试——重叠体积随抬升量变化证明咬合。
    - **五关验收判据**（机读 `criteria`）：fit（板装得进）/ holes（实测孔距 == 孔距）/ snap（抬盖测试证明锁得住）/ audit（实体有效）/ mesh（水密）。全过 → `ENCLOSURE_PASS`；某关不过 → `ENCLOSURE_FIT_FAILED` / `SNAP_NOT_ENGAGED` / `ENCLOSURE_AUDIT_FAILED` / `ENCLOSURE_MESH_FAILED`。
    - **板子预设**：`BOARD_PRESETS.rpi4b`（85×56、58×49 孔距、接口布局）；显式参数优先。closure: `snap`（默认）/ `press`。`dry_run=true` 预检回滚。
    - 单测 118 → **126**（enclosureScript 标记 / 透传 / z 带避让 / 斜坡钩 / 五判据 / dry_run / formatter / 新码 + py_compile 门）；host 17 → **19**（34 工具 manifest + fc_enclosure 参数契约 + 缺参拦截）；新增 `tests/e2e-enclosure.mjs`（snap / dry_run / press 三段）；README / README.en / SKILL / DETAIL / ROADMAP / PLAN / LIMITATIONS / INTEGRATION / locale 同步（34 个工具 = 13 读 + 21 写）。

## [2.2.2] - 2026-12-21

### Fixed
- **`fc_assembly` 关节引用补全为 (element, vertex) 两截 —— 消除重开文档时的 "invalid reference" 警告**（曲柄滑块演示时暴露）：
  `fc_assembly` 建的引用此前只有 1 个子元素 `(obj, ["Face1"])`，而 FreeCAD Assembly 的迁移脚本
  （`JointObject.migrationScript4`）按 2 个子元素 `(obj, [element, vertex])` 访问引用（`ref[1][0]` / `ref[1][1]`），
  且 `onDocumentRestored` 让迁移在**每次重开文档**时重跑 → `ref[1][1]` 越界 → 报告视图刷 "Assembly joint ... has an invalid 'Reference1'"。
  新增 `_asm_ref_pair` / `_asm_nearest_vertex_name`：引用补全为两截，vertex 取**离 JCS 点最近**的顶点
  （先把零件局部 JCS 点经 `obj.Placement` 转到全局——因 `obj.Shape` 顶点含 Placement——再比距离）。
  Detach 下 vertex 不参与几何（JCS 显式给定），补全只为格式合法 + 语义贴近 GUI；solve / drive 零影响。
  存量文档（`asm_demo` / `crank_slider` / `fc_heal_test`）已就地补全。补 1 条单测（117 → 118）。

## [2.2.1] - 2026-12-20

### Fixed
- **`fc_assembly drive` 的 Revolute 角度回绕误判**（整圈旋转演示时暴露）：FreeCAD 的 `getYawPitchRoll()` 把 yaw 折到 (−180, 180]，
  drive 195° 实际到位却读回 −165° → `abs(got − v) = 360` 被误判成 `ASSEMBLY_DRIVE_FAILED`。
  新增 `_asm_err()`：Revolute 按模 360 取最短差，`achieved` 报成与目标等价的角（`value + err`，195° 报 195）；Slider 仍线性相减。
  补 1 条单测（116 → 117）；`tests/e2e-assembly.mjs` 加 drive 195° 断言（Crank yaw −165°、solve 0、achieved 195）。

## [2.2.0] - 2026-12-20

### Added
- **原生装配 `fc_assembly`（第 33 个工具，写）**：FreeCAD 自带 Assembly 工作台（Ondsel 求解器）的薄封装——
  把「建装配体 → 加零件 → 关节约束 → solve → 驱动」从每次手写 `JointObject` 内部 API 变成工具调用。
  - **action（12 个）**：`create`（Assembly + JointGroup）· `add_part`（把已有对象移入装配，或 `link=true` 建 `App::Link`，可 `placement`）·
    `ground`（GroundedJoint 固定零件）· `add_joint` · `solve` · `status` · `drive` · `release` · `suppress` · `delete` · `explode` · `resume`。
  - **add_joint**：9 种关节 `Fixed / Revolute / Cylindrical / Slider / Ball / Distance / Parallel / Perpendicular / Angle`；
    **显式 JCS**——`point1/point2`（各自零件局部原点）· `axis1/axis2`（JCS 的 Z 轴 = 转轴 / 滑动轴）· `x_axis1/x_axis2`（定 roll，Fixed 用）·
    `ref1/ref2`（子元素锚点，默认 Face1；Detach 下只作锚点）· `value`（Distance mm / Angle deg）· `suppressed`。
    Gears / Belt / RackPinion / Screw 未封装（报「不支持的关节类型」，用 `fc_rt_do` 兜底）。
  - **drive**：`joint` + `value`；Revolute = 角度 deg、Slider = 距离 mm（有符号，从 JCS1 到 JCS2 沿 Z）。
    内部把关节临时改 `Fixed` → 把运动件（非 grounded 侧）直接放到满足 Fixed 关节的目标位形 `G_other × driven_plc⁻¹` → solve；
    仍不达标时给运动件 5° / 1mm 小扰动再解（`nudged: true`）。实测 `achieved` 与目标差 >1e-3 → `ok=false · ASSEMBLY_DRIVE_FAILED`。
    驱动前状态（原类型 / 驱动侧 / 原 Placement）存关节动态属性 `FCAsmBaseType / FCAsmDriveSide / FCAsmBasePlacement / FCAsmDriveValue`（随文档保存）。
  - **重开文档后关节 Invalid 的 heal（FreeCAD 26.3 实测）**：`fc_reload_document` / 重开文件后关节的 `ViewObject.Proxy` 变成 `int(1)` →
    `joint.execute → redrawJointPlacements` 抛 AttributeError → 关节 Invalid 被 `getJoints()` 过滤 → solve 返回 0 但零件不动。
    `_asm_heal()` 把坏 Proxy 置 `None`（关节标记不再显示，不影响求解），回执带 `healed: [...]`。
  - **新码**：`ASSEMBLY_FAILED` / `ASSEMBLY_SOLVE_FAILED` / `ASSEMBLY_DRIVE_FAILED`（`CODES` 45 → 48）；
    solve 返回码 0 / −1 / −2 / −3 / −4 / −5 / −6 都渲染成中文含义；无 grounded 零件时回执给 ⚠ 提示（solve 0 但机构不动）。
  - **超时 / 预检**：`timeout` 秒（默认 300、上限 1800）；`T.assembly = HOST_MAX`；`dry_run=true` 在临时文档副本上执行并回滚。
  - **测试**：`tests/unit.mjs` 108 → **116**（assemblyScript 标记 / 参数透传 / JointObject 索引 + Detach + 显式 JCS / drive 基态 + 符号 / heal / action 分支 /
    formatter / 新码 + classifyReceipt + dry_run + py_compile）；`tests/host.mjs` 15 → **17**（33 工具 manifest + fc_assembly 参数契约 + 缺参拦截）、`tests/docs.mjs` 12 → **13**；
    新增 **`tests/e2e-assembly.mjs`**（真 FreeCAD：create → add_part → ground → add_joint → solve → drive → release → suppress → explode → resume → delete，
    断言 solve 0、yaw / 滑块销 x 解析值、achieved、回执码）。
  - **文档**：新增 `skills/freecad-modeling/references/assembly.md`（第 8 份 reference，含曲柄滑块配方 + 实测坑）；
    SKILL / README / README.en / DETAIL / ROADMAP / PLAN / LIMITATIONS / INTEGRATION / locale 同步（33 个工具 = 13 读 + 20 写）。

## [2.1.1] - 2026-12-20

### Fixed
- **daemon 看护误杀长任务**（做行星齿轮箱演示时暴露）：`pingDaemons()` 每 30s 发一个 3s 超时的 ping；
  长 `execute_code` 占着 GIL → ping 回不来 → `retireDaemon()` 把还活着的 daemon 退役 →
  正在等结果的调用收到 `RPC_FAILED`，而 addon 里的任务其实继续跑并成功（可从 `fc_task_status` 取回结果）。
  - 现在 `lib/rpc.js` 的 `pingDaemons()` 遇到 `state.pending.size > 0`（有在途请求）就**跳过这一轮探活**；
    探活发出后若有新请求进来（pending 又非空）同样不退役——交给 `daemonCall` 自己的
    `timeoutMs + 8s` 兜底闸。空闲 daemon 探活超时退役的语义不变。
  - 复现路径：`fc_measure interference` 10 个实体 45 对（约 30s）→ `RPC_FAILED`
    （任务 779 实际 `interferes=false`，45 对 0 命中）；`fc_export format=glb` → `RPC_FAILED`
    （任务 786 实际 `verify.ok=true`，文件 2.66 MB 已写出）。
  - `tests/unit.mjs` 新增 3 条断言（104 → **107**）：busy 时跳过探活（不发 ping / 不 kill）·
    探活期间变 busy 不退役 · 空闲超时仍退役（回归）；`lib/rpc.js` 导出 `__test.daemons` 供假 state 注入。
  - 文档同步：INTEGRATION 看护契约 / ROADMAP / DETAIL / PLAN / README 断言数 / BEHAVIOR_MATRIX。
  - **同场景补强（实测暴露）**：`fc_measure` 原来把 `timeout=null` 传给 addon（默认 90s）、宿主预算也是 90s；
    45 对干涉实测 **121s** 才跑完 → 任务 `done` 但调用方 90s 就被截断。现在 `fc_measure` 新增 `timeout`
    参数（秒，默认 **300**、上限 1800），RPC 预算 = addon 超时 + 15s，宿主 `T.measure` = `HOST_MAX`；
    默认值即覆盖实测耗时，非法 timeout 直接拦截。`tests/unit.mjs` +1（107 → **108**）、
    `tests/host.mjs` +1（14 → **15**）。
  - 实测复验：看护修复后同一 45 对干涉（任务 800）**121s 跑完**、`interferes=false`、45 对 0 错误，
    daemon 存活（无 `RPC_FAILED`，但 `caller_timed_out=true`——被 90s 预算截断）；
    timeout 预算修复后重跑（任务 801）**126s 直接返回完整回执**，`caller_timed_out=false`、
    `interferes=false`、45 对 0 错误、daemon 存活、`fc_health` `quiescent=true`。

## [2.1.0] - 2026-12-20

### Added
- **统一回执信封（ok / code / error.code）**（学自竞品 dsh-cad-studio / dsh-cad-freecad）：
  新增 `lib/envelope.js`（纯函数、零依赖）——`classifyReceipt(key, text)` 把每个工具回执归到
  稳定的机器码，`applyEnvelope` 在 `guardToolExecute` 统一出口套信封：
  `{ ok, code, text, ...原字段, error?: { code, message, details? } }`。
  - `CODES` 码表（45 个）：成功子状态 `AUDIT_PASS` / `AUDIT_WARN` / `MESH_PASS` /
    `SKETCH_UNDERCONSTRAINED` / `LAUNCH_READY` / `LAUNCHED_READY` / `NO_DOCUMENTS` / `NO_SHAPES` /
    `NO_MESH` / `NO_PARTS` / `NO_JOBS` / `NO_TASKS`；失败 `INVALID_ARGS` / `RPC_UNREACHABLE` /
    `RPC_FAILED` / `EXEC_FAILED` / `NO_RECEIPT` / `RECEIPT_PARSE_FAILED` / `TIMEOUT_STILL_RUNNING` /
    `RESTRICTED_MODE` / `TRANSACTION_BLOCKED` / `EXPORT_FAILED` / `EXPORT_VERIFY_FAILED` / `FEM_FAILED` / `AUDIT_FAIL` /
    `MESH_FAIL` / `MEASURE_FAILED` / `INTERFERENCE_FOUND` / `SPREADSHEET_FAILED` / `SHAPE_INVALID` / `SKETCH_OVERCONSTRAINED` /
    `SKETCH_CONFLICT` / `SKETCH_REDUNDANT` / `SKETCH_MALFORMED` / `SKETCH_SOLVE_ERROR` /
    `LAUNCH_NOT_RUNNING` / `LAUNCH_PORT_SILENT` / `LAUNCH_EXE_NOT_FOUND` / `LAUNCH_SPAWN_FAILED` /
    `LAUNCH_TIMEOUT` / `COMMENT_FAILED` / `OBJECT_FAILED` / `TOOL_INTERNAL_ERROR` / `TOOL_FAILED`。
  - `error.details` 附 `task_id` / `job_id` / `solve` / `dof` / `mutation_outcome`（从文本抠出，有才带）。
  - `output.render`（renderOne）在模型可见文本末尾追加一行 `envelope: ok=… · code=…`——
    **提示词按 code 分支，不用匹配中文**（学 dsh-cad-studio 的「失败带机器可读 code」）。
  - `text` 原样保留（向后兼容）；guard 的异常兜底也套信封（`ok=false · TOOL_INTERNAL_ERROR`）。
  - `tests/unit.mjs` 新增 19 条断言（85 → **104**）：各码分类、码表一致性、applyEnvelope 不改入参 /
    不改 text / 保留 image / details、guard 信封、renderOne 追加 envelope 行；以及导出回读 / dry_run /
    测量 / 能力矩阵 / 新码分类 / 文案渲染。
  - 文档同步：README / README.en / DETAIL（新「回执信封」节）/ SKILL（新「按 code 分支」节）。
- **导出回读校验（fc_export 默认开启）**：写完文件后重开验证——STEP 用 `Part.read`、STL/3MF 用 `Mesh.Mesh`、
  GLB 用临时文档 `Import.insert`；回执带 `verify: { ok, reopened, exists, bytes, valid, solids, faces, volume, bbox,
  volume_delta, bbox_delta, source }`，体积 / 包围盒与导出前源对象比对（STEP 严格，STL/3MF 允许网格近似，GLB 不校验实体体积）。
  校验失败返回 `ok=false` + `EXPORT_VERIFY_FAILED`；`verify=false` 可跳过（不推荐交付）。
- **fc_health 能力矩阵**：新增 `lib/capabilities.js`（纯函数）——按 `ok / degraded / unavailable / unknown` 输出
  rpc / gui_dispatch / sync_exec / async_jobs / viewport / fem / parts / launch / export / access + 每个已注册工具的状态；
  缺失时给 detail + fix。`fc_health` 回执同时返回结构化 `capabilities`。
- **fc_measure（第 32 个工具，只读）**：`distance`（对象或 Face/Edge/Vertex 最短距离）· `angle`（边/面夹角 + 锐角）·
  `diameter`（圆边 / 圆弧 / 圆柱面）· `interference`（a+b 或 objects 两两重叠体积）；干涉命中返回 `ok=false` + `INTERFERENCE_FOUND`。
- **写工具 dry_run 预检**：`fc_sketch` / `fc_spreadsheet` / `fc_partdesign` 的写 action 可传 `dry_run=true`：
  在文档的临时副本（`saveCopy` + `FreeCAD.open`）上真实执行并校验，原文档不动；回执标 `dry_run: true · 已回滚（未写入文档）`。
- **fc_launch 探测增强**：`freecadExeCandidates` 增加 `%LOCALAPPDATA%\Programs`（当前用户 / winget user scope 安装），
  修复本地 `C:\Users\...\AppData\Local\Programs\FreeCAD 26.3` 探测不到导致能力矩阵误报 launch unavailable 的问题。

### Fixed
- **删除对象后空间注释被阻塞**（FreeCAD 26.3 实测，探针 9a/9b/10 定位）：文档有已提交事务历史时，
  事务外裸 `removeObject()` 留下粘性 `HasPendingTransaction=True`（`commit`/`abort` 清不掉，abort 也不恢复
  对象），addon `_apply_markers` 检查该标志拒写 → `fc_comment_create/update/delete` 全报
  "Finish the current document transaction before changing comments"。
  - **addon 根治**：`rpc_server.py::_delete_object_gui` 删除包事务（open → removeObject → recompute →
    commit；失败 abort + recompute；UndoMode 临时启用并恢复——对齐 create/edit 路径）。粘性态不再产生，
    删除成为单条干净 undo 条目。三份副本已同步：`%APPDATA%\FreeCAD\v26-3\Mod`（实际加载）/ 根 `Mod`
    （不被扫描，同步防分叉）/ 源码树 `freecad-mcp-main/addon`（compileall 通过）。
  - **插件回执提示**：`fc_comment_*` 识别该错误时追加恢复提示（先 `fc_reload_document` 重开文档）——
    旧版 addon 或状态已产生时 agent 可自行绕过。
- **e2e 邻接回归断言**（9g-0）：`create → delete_object → 立刻 create_spatial_comment`。旧注释段的删除与
  注释之间隔着 5 个 FEM 对象创建 + 求解，恰好冲掉粘性态，未覆盖真实失败邻接路径。

## [2.0.0] - 2026-12-19

**v2.0.0 —— 彻底移除 TechDraw/DXF（33 → 30）+ 新增 fc_launch 启动诊断 / 拉起（→ 31）；补工具面 / 文档测试，修数据安全与正确性。**

### Removed (breaking)
- 彻底移除 TechDraw 工程图导出 `fc_techdraw_export`、尺寸标注 `fc_techdraw_dimension`、DXF 导出
  `fc_export_dxf`：
  - `index.js` 不再注册这三个工具（33 → 30；后新增 fc_launch → 31，最终 12 读 + 19 写）。
  - `lib/scripts.js` 删除 `techDrawScript` / `techDrawDimensionScript` / `dxfExportScript`（约 500 行
    死代码）与 `T.techdraw`。
  - 删除 `skills/freecad-modeling/references/techdraw.md`。
  - 测试、README / README.en / SKILL / DETAIL / LIMITATIONS / PLAN / ROADMAP / locale / market-entry /
    BEHAVIOR_MATRIX 全部同步移除相关描述。
- npm 上 `1.0.0` 仍为 33 工具版；`2.0.0` 为本地新版本（**未发布**，需用户确认后手动 npm publish）。

### Added
- `fc_launch`（第 31 个工具，本版新增）：FreeCAD 启动诊断 / 拉起——默认只诊断（探 host:port + ping addon + FreeCAD.exe / addon 安装探测，绝不 spawn）；显式 `launch=true` detached spawn 拉起并等 addon 就绪，三态回执（就绪 / 端口开但 addon 不应答 / 端口没开）；拉起的进程不受插件管理（插件卸载不 kill）。支撑层 `lib/launch.js`，`config.freecadExe` 可指定 exe 路径。
- `tests/host.mjs`（12 断言）：`createToolSpecs` 工具面注册契约（31 工具名 / 唯一 key / 参数 /
  output.render / timeoutMs / isConcurrencySafe / 参数校验 / 超时预算）。
- `tests/docs.mjs`（11 断言）：README / README.en / SKILL / locale / DETAIL / LIMITATIONS / package /
  BEHAVIOR_MATRIX / ROADMAP / PLAN / CHANGELOG 与工具面一致性。
- `tests/unit.mjs` 新增生成脚本 `python -m py_compile` 语法门（全部 14 个生成脚本），以及共享引用
  DAG、capText 幂等、guard 长回执截断、restore force / 安全守卫、reloadSafety、pattern spacing、
  unique name、FreeCAD.Units.Quantity 等断言；unit **85 断言**（新增 fc_launch 支撑层断言）。
- `package.json` scripts：`npm test`（unit + host + docs，无需 FreeCAD）、`npm run test:e2e`、
  `npm run test:all`；`tests/BEHAVIOR_MATRIX.md` 纳入 npm files；`.github/workflows/ci.yml`
  （windows-latest，Node 24 + Python 3.12，跑 `npm test`）。
- 文档：`docs/LIMITATIONS.md`（用户向已知限制 + 安全边界）、`README.en.md`（英文 README）——
  之前未提交的文档工作一并纳入 2.0.0。
- 安全边界文档：`fc_rt_do` / `fc_rt_do_async` 是任意 Python 执行（非沙箱）；非 loopback `rpcHost` 警告。

### Fixed
- **数据安全**：`fc_restore` 在安全快照失败（未存盘且无 saveCopy / saveCopy 异常 / 快照为空）时默认
  中止，不关闭当前文档；新增 `force=true` 可显式跳过；`open(snap)` 失败时尝试重开安全快照。
  `fc_reload_document` 重载前自动 `saveCopy` 到 `pre_reload` 快照，失败则中止（`force=true` 可跳过），
  回执给出安全快照路径。
- **pattern spacing**：`fc_partdesign` 的 `pattern` 改用 `Mode="Spacing"` +
  `Spacings=[spacing]*(occurrences-1)`（相邻副本间距），不再把 `spacing` 当 Extent 总跨度
  （旧实现 spacing=20 / occurrences=3 实际 pitch=10，体积断言会错）。
- **losslessSanitize**：只把当前递归路径当环检测（`finally` 里 `seen.delete`）；共享引用（DAG）
  不再被误判为循环引用置 null。
- **超时预算**：`fc_rt_do` / `fc_export` 的 RPC 超时上限从 600s 提到 `HOST_MAX=1830000ms`
  （addon 1800s + 15s 余量）；`fc_fem_run` 上限对齐；`fc_health` 15s→40s、`fc_scene_info` 30s→90s、
  `fc_rt_see` 60s→150s（覆盖 heal 重试）、`fc_reload_document` 60s→100s（覆盖 pre_reload 快照）；
  内部默认 RPC 超时与宿主预算分离（`DO_RPC_TIMEOUT` / `EXPORT_RPC_TIMEOUT` / `FEM_RPC_TIMEOUT` /
  `SEE_RPC_TIMEOUT` / `RELOAD_RPC_TIMEOUT`）。
- **事务**：`fc_sketch` / `fc_spreadsheet` 的写操作全部包 `openTransaction` / `commitTransaction` /
  `abortTransaction`（失败回滚，和 `fc_partdesign` 一致）；`bind` 失败不再留下无效表达式。
- **统一出口截断**：`capText` 移到 `lib/sanitize.js` 并在 `guardToolExecute` 统一应用
  （sketch / spreadsheet / partdesign 的格式化回执也受 16K 上限保护）；`fc_obj_get` 超长时自动降级为
  摘要，不再截坏 JSON；新增 `properties` / `summary` 参数。
- **fc_audit**：忽略草图 / 基准 / Origin 辅助对象（PartDesign 文档不再因这些对象被误报 WARN），
  并对 `Shape.isNull()` 做异常容错（避免某些对象上 AttributeError 使整个审计失败）。
- `_pd_unique_name` 重名从 `Pad001` 开始（不再跳号到 `Pad002`）；`sketchScript` 改用
  `FreeCAD.Units.Quantity`（不依赖未声明的全局 `App`）。
- `fc_rt_see` 帧去重按 doc/view/focus 分 key；`isConcurrencySafe` 改为 false（heal 会切活动视图）。
- **daemon 生命周期**：新增 `disposeDaemons()`，`index.js` 通过 `ctx.effect` 在插件卸载 / 热重载时
  退役全部 daemon（避免孤儿进程）；daemon 线程数上限 `MAX_WORKERS=16`（背压）；
  `fc_rpc.py` / `fc_rpc_daemon.py` 的 `_call` 抽到 `runtime/fc_rpc_common.py`，消除重复。

### Changed
- `VERSION` 单一真源：`lib/tool-specs.js` 读 `package.json` 的 version（2.0.0），host 测试校验一致。
- `index.js` 拆分为薄入口（defineTool / ctx.tools.register / skill 注册 / watchdog / dispose）+
  `lib/tool-specs.js`（工具规格 / 回执格式化 / 参数校验）。
- `docs/market-entry.json` 同步到 2.0.0 / 30 工具；关键词移除 techdraw / dxf / engineering-drawing。
- e2e 法兰盘验收段改走工具包装层（`createToolSpecs` + `execute`）：fc_spreadsheet → fc_sketch →
  fc_partdesign Pad/Pocket → fc_rt_do PolarPattern → fc_spreadsheet 改参数 → fc_audit / fc_audit_mesh →
  fc_export STEP + STL；新增 pattern 间距 + chamfer 真实 e2e 断言。
- README / README.en / SKILL / DETAIL / LIMITATIONS / ROADMAP / PLAN / BEHAVIOR_MATRIX 更新到
  30 工具、v2.0.0。

## [1.0.0] - 2026-12-19

**v1.0 —— 端到端交付包验收通过。** ROADMAP §一 的 5 条 North Star 判据全部由一条 e2e（`tests/e2e.mjs` 段 12）跑通：
法兰盘任务卡 → Spreadsheet 驱动 PartDesign 参数化建模 → 改参数重算体积断言 → `fc_audit` solid-ok + 网格体检 PASS →
TechDraw PDF（front+top + DistanceX/DistanceY 尺寸标注 + 标题栏）→ STEP + DXF + STL 三件套（path / bytes / md5）。

### Validation (no new tools — this is the acceptance milestone)
- `tests/e2e.mjs` 段 12「端到端交付包验收（法兰盘）」：
  - ① 参数化建模：`Spreadsheet::Sheet`（outer_d / thickness / bore_d / pcd / bolt_d + alias）驱动
    `PartDesign::Body`（外圆 Pad + 内孔 Pocket + 螺栓孔 Pocket + `PolarPattern` ×4）；草图约束用
    `setExpression` 绑到 alias（`FlangeParams.outer_d / 2` 等）。体积 = π·(40²−10²−4·3²)·10 = 45992.9164（解析值，<0.01）。
  - ② 改参数：outer_d 80→100 → 重算 → 体积 = π·(50²−10²−4·3²)·10 = 74267.2503（<0.01）→ 改回 80。
  - ③ 质量门：`fc_audit` Flange solid-ok（valid / 1 solid）；`fc_audit_mesh` PASS（solid / 无自交 / 无非流形）。
  - ④ 工程图：`fc_techdraw_export` PDF（front+top，标题栏「Flange Ø80×10」）→ `fc_techdraw_dimension`
    DistanceX（外径 80）+ DistanceY（厚 10）→ `page` 复导出（bytes 增大 = 尺寸已画上）。
  - ⑤ 制造文件：`fc_export` STEP + STL、`fc_export_dxf` DXF（LINE 12）——三件套回执均含 path / bytes / md5(32)。
- `tests/BEHAVIOR_MATRIX.md`：无未覆盖工具（33 个 `fc_*` 全部有 e2e 或 unit 覆盖）。

### Notes
- v1.0 不新增工具——P1–P6（v0.11 → v0.16）已把参数化建模 / 质量门 / 工程图 / 制造文件 / 测试覆盖补齐，
  这一版只是把整条链路固化成一条 e2e 并升版本号。P7 Assembly（★ 可选）不在 v1.0 范围。
- **npm 已发布**：`dsh-freecad-plugin@1.0.0` → registry.npmjs.org（2026-12-19，用户手动发布 + 2FA 授权）。

## [0.16.0] - 2026-12-19

### Added
- `fc_partdesign` (write): PartDesign feature tree — `action` = `create_body` | `add_feature` | `status` (default).
  - `create_body`: new `PartDesign::Body` (default `Body`).
  - `add_feature`: `feature` = `pad` | `pocket` | `fillet` | `chamfer` | `pattern`.
    - `pad`: `profile` (sketch) + `length` (mm) + `reversed`/`midplane`.
    - `pocket`: `profile` + `type` (Length default | ThroughAll | UpToFace | UpToFirst) + `length` (when Length) + `reversed`/`midplane`.
    - `fillet`: `radius` (mm) + `base` ([feature, [edges…]] or omit → UseAllEdges).
    - `chamfer`: `size` (mm) + `angle` (deg, optional) + `base`.
    - `pattern`: `originals` ([features…]) + `spacing` (mm) + `occurrences` (default 2) + `direction` (axis object, default Body X).
  - `status`: recompute + valid / solids / volume / area / bbox / tip / group.
  - **Transaction rollback**: every `add_feature` runs inside `openTransaction`; on failure (including
    invalid feature State) it `abortTransaction()`s → no residue. Receipt on failure is readable.
- `lib/scripts.js`: `partDesignScript`.
- Tests: unit 67 → 76; e2e adds 9m: create_body → rect sketch → pad (6000) → pocket ThroughAll (≈5214.6)
  → fillet UseAllEdges (smaller, still valid) → open-wire pad fails → rollback leaves no residue → cleanup.
- Docs: README / DETAIL / SKILL / new `references/partdesign.md` / ROADMAP / PLAN / BEHAVIOR_MATRIX / locale.
- `docs/PLAN.md`: P6 marked done.

### Notes (FreeCAD 26.3)
- `doc.addObject("PartDesign::Body", name)` → `body.addObject(sketch)` → `PartDesign::Pad` with `Profile` +
  `Length`; `body.Tip` follows the last feature. `body.Group` lists the feature chain.
- **Pocket direction**: a sketch on the XY (bottom) plane with material above needs `Reversed=True` to cut
  into the material (ThroughAll otherwise cuts nothing / away from material).
- **Fillet / Chamfer**: `Base = (feature, ["Edge1", …])` or `UseAllEdges = True` (omit base). Edge names are
  on the *previous* feature's shape.
- **LinearPattern**: `Originals = [features]`, `Direction = (axisObj, [""])`, `Length` = spacing, `Occurrences`.
  Patterning a pocket whose copies fall outside the solid is a no-op (valid, unchanged volume) — expected.
- **Empty Body** has no Shape yet (`Shape.isNull()`); receipt marks it 空 Body (normal) instead of erroring.
- **Empty-shape BoundBox is ±Infinity** → folded to `null` in the receipt (JSON can't carry Infinity).
- **Transaction rollback**: `doc.openTransaction()` → build feature → on error `doc.abortTransaction()` +
  `doc.recompute()`; the failed feature object is removed, volume/tip unchanged. Pre-check failures (missing
  profile / bad params) are raised before the transaction opens.
- Host delivers `json`-typed array params (`originals`, `base`) as a **JSON string**, not a real array →
  normalized to an array in `index.js` before passing to the script (else `json.loads` double-encodes).

## [0.15.0] - 2026-12-19

### Added
- `fc_spreadsheet` (write): Spreadsheet parameter table — `action` = `create` | `set` | `status` | `bind` | `unbind`
  (default `status`).
  - `cells`: `[{cell:'A1', value:'20', alias:'width'}, {cell:'B1', value:'=width*depth'}]` — `value` starting with
    `=` is a formula; `alias` optional (→ `setAlias`).
  - `bind`: object + property + expression (e.g. `Box.Length ← "Params.width"`), or `alias` only → auto
    `"<sheet>.<alias>"`. `unbind`: clearExpression.
  - Receipt: per-cell `contents` (formula text) / `value` (evaluated) / `alias`, `used_range`, `state`
    (Invalid = expression/formula error), `errors` (ERR: cells), `expressions` (which object properties reference
    this sheet).
- `lib/scripts.js`: `spreadsheetScript`.
- Tests: unit 61 → 67; e2e adds 9l: create Params → set 3 cells + aliases → bind ParamBox Length/Width/Height
  (alias fallback + explicit expression) → status (3 expressions) → change width 20→50 → recompute → volume
  60000 → unbind → cleanup.
- Docs: README / DETAIL / SKILL / ROADMAP / PLAN / BEHAVIOR_MATRIX / locale.
- `docs/PLAN.md`: P5 marked done.

### Notes (FreeCAD 26.3)
- `sheet.set(cell, value)` / `sheet.get(cell)` (evaluated) / `sheet.getContents(cell)` (formula text) /
  `sheet.setAlias(cell, name)` / `sheet.getAlias(cell)`.
- `obj.setExpression(prop, "Sheet.alias")` binds; `obj.clearExpression(prop)` unbinds. `float(Quantity)` works.
- A bad expression leaves the object `State = ['Touched','Invalid']` and keeps the old value; clearing the bad
  cell restores `Up-to-date`. `doc.recompute()` returns 1 (recomputed something) vs 0 (nothing) — not an error flag.
- Cell formulas referencing a missing alias return `"ERR: Property 'x' not found in 'Sheet'"` via `sheet.get()`.
- `getUsedCells()` lists all non-empty cells; `getUsedRange()` gives the bounding range.

## [0.14.0] - 2026-12-19

### Added
- `fc_sketch` (write): Sketcher constraint sketches — `action` = `create` | `add` | `set_datum` |
  `delete_constraint` | `status` (default).
  - `geometry`: JSON array — `line {from,to}` · `rect {at,width,height}` (4 lines bottom→right→top→left,
    indices i..i+3) · `circle {center,radius}` · `arc {center,radius,start,end deg}` · `point {at}` ·
    `polyline {points,closed}`; `construction:true` = construction geometry.
  - `constraints`: `{type, args:[...]}` (args = the rest of `Sketcher.Constraint(type, *args)`) or named
    shorthand: `Coincident {a,b}` · `Horizontal`/`Vertical {geo}` · `DistanceX`/`DistanceY {geo,pos,value}` ·
    `Radius` · `Equal` · `Parallel` · `Perpendicular` · `Tangent` · `PointOnObject` · `Block`; optional `name`.
  - Receipt: solve code / DoF / FullyConstrained / conflicting · redundant · partially_redundant · malformed
    indices (0-based) / closed / area (Wire → `Part.Face`) / bbox / geometry + constraint listings with index.
    Readable states: 全约束 / 欠约束（DoF N）/ 过约束 / 冲突 / 冗余 / 畸形 / 求解错误.
- `lib/scripts.js`: `sketchScript`, `sketchConstraintSpec`.
- Tests: unit 48 → 61; e2e adds 9k: rect 4 lines → DoF 16 → 11 constraints → solve 0 / DoF 0 → set_datum
  20→40 (area 1200) → back (600) → delete DistanceY (DoF 1) → re-add named → set by name (`40 mm`, area 800)
  → conflicting DistanceX (solve -4, conflicting [9,11]) → delete → recover DoF 0 / area 600.
- Docs: README / DETAIL / SKILL / new `references/sketch.md` / ROADMAP / PLAN / BEHAVIOR_MATRIX / locale.
- `docs/PLAN.md`: P4 marked done.
- Tool count: **31** — v0.13.0 actually registered 30 tools (docs said 29, off-by-one); + `fc_sketch` = 31.

### Notes (FreeCAD 26.3)
- `sk.solve()` is NOT DoF: 0 success / -1 solver error / -2 redundant / -3 conflicting / -4 over-constrained /
  -5 malformed. DoF is `sk.DoF`; fully constrained = solve 0 and DoF 0. After `delConstraint` DoF can be
  stale until `solve()` runs again.
- `sk.ConflictingConstraints` / `RedundantConstraints` are 1-based (observed [10,12] = 0-based #9/#11);
  the plugin subtracts 1 so the receipt matches its own 0-based constraint listing.
- `sk.Shape` is a Wire, not a Face → `Shape.Area == 0`; area = `Part.Face(wire).Area` summed over closed
  wires. `doc.recompute()` is needed after addGeometry / addConstraint before reading `Shape`.
- Origin = `Coincident(geo, pos, -1, 1)`; `renameConstraint(i, name)` then `setDatum(name, value)`; float
  values: mm for lengths, radians for angles; `App.Units.Quantity("30 mm")` also accepted.
- Empty sketch: solve 0 / DoF 0 / FullyConstrained True (receipt labels it 空草图).

## [0.13.0] - 2026-12-19

### Added
- `fc_audit_mesh` (read-only): mesh quality gate for 3D printing — meshes a Part Shape (or reads a
  Mesh::Feature's `.Mesh`, or an STL path) and reports solid (watertight) / non-manifold /
  self-intersections / invalid points / corrupted facets / invalid neighbourhood / non-uniform
  orientation / components / facets / points / edges / volume / area / avg_wall_mm → verdict
  PASS / FAIL / ERROR. `object` (default all Shape/Mesh objects), `path` (STL), linear/angular deflection.
- `fc_mesh_repair` (write): repairs a Part Shape / Mesh::Feature mesh (removeDuplicatedPoints →
  removeInvalidPoints → removeNonManifolds → fixSelfIntersections → harmonizeNormals → fillupHoles →
  removeDuplicatedFacets) and stores the result as a new Mesh::Feature (default `<object>_repaired`);
  before/after audit in the receipt; optional `path` writes an STL. Tool count 28 → 29.
- `lib/scripts.js`: `meshAuditScript`, `meshRepairScript`, shared `MESH_SNAPSHOT_PY`.
- Tests: unit 44 → 48; e2e adds 9j (bad mesh: removeFacets → FAIL → repair → PASS → audit PASS).
- Docs: README/DETAIL/SKILL/new `references/mesh-audit.md`/ROADMAP/PLAN/BEHAVIOR_MATRIX/locale.
- `docs/PLAN.md`: P3 marked done.

### Notes (FreeCAD 26.3)
- `MeshPart.meshFromShape(...)` returns a `Mesh.MeshObject`; checks: `isSolid()`,
  `hasNonManifolds()`, `hasSelfIntersections()`, `hasInvalidPoints()`, `hasCorruptedFacets()`,
  `hasInvalidNeighbourhood()`, `hasNonUniformOrientedFacets()`, `countComponents()`.
- A broken mesh: `removeFacets([0])` → `isSolid()` False, facets 11; `fillupHoles(1000, 0)` restores
  12 facets / `isSolid()` True.
- `Mesh::Feature` has no `.Shape` (only `.Mesh`); read STL via `Mesh.Mesh(path)`.
- Thin-wall: no reliable automatic check; `avg_wall_mm = 2V/A` is a heuristic only (not in verdict).

## [0.12.0] - 2026-12-19

### Added
- `fc_export_dxf`: export a document object's Shape edges (3D) or a TechDraw view's 2D visible
  edges to DXF (AC1014) via `Import.writeDXFShape(shapes, path, 14, usePolyline)` — for CAM /
  laser cutting. `objects` (default all Shape objects), `view` (DrawViewPart → 2D visible edges),
  `path` (default auto-named to exportsDir), `use_polyline` (LWPOLYLINE instead of LINE).
  Receipt: path / bytes / md5 / doc / objects / view / lines / has_entities. Tool count 27 → 28.
- `lib/scripts.js`: `dxfExportScript`.
- Tests: unit 40 → 44; e2e adds 9i (`dxf`: Shape → 9364 B / LINE 24; `dxf_2d`: view → 5676 B / LINE 4).
- Docs: README/DETAIL/SKILL/techdraw reference/ROADMAP/PLAN/BEHAVIOR_MATRIX/locale updated.

### Spike conclusion (FreeCAD 26.3)
- `TechDrawGui` has no DXF export (only `exportPageAsPdf` / `exportPageAsSvg`).
- `Import.export(objs, "x.dxf")` raises `FileNotFoundError` (external converter path, unusable).
- `Import.writeDXFShape(shapes, path, 14, usePolyline)` works; keyword args are rejected
  (`TypeError: takes no keyword arguments`) → positional only. `Import.writeDXFObject` also works.

## [0.11.0] - 2026-12-19

### Added
- `fc_techdraw_dimension`: add a TechDraw dimension (`DrawViewDimension`) to an existing page's
  projection view — `Distance` (single edge → edge length; two vertices → point distance),
  `DistanceX` / `DistanceY` (two vertices), `Radius` / `Diameter` (circular edge), `Angle` (two
  edges), `Angle3Pt` (three vertices). `refs` = 0-based subelement names (Edge0 / Vertex0);
  `x`/`y` = text position on page (optional; auto-placed beside the dimension geometry);
  `format` (FormatSpec, default `%.2w`), `measure_type` (Projected | True), `label`.
  Receipt: name / type / value (mm) / text / page / view / x / y.
- `fc_techdraw_export` gains `page`: export an existing page (no new page/view; ignores
  objects/views/scale/title/template) — the re-export step after adding dimensions.
- `lib/scripts.js`: `techDrawDimensionScript` + `techDrawScript` pageName support.
- Tests: unit 36 → 40; e2e adds 9h-4 (dimension value 20 + re-export SVG text "20").
- Docs: README/DETAIL/SKILL/ROADMAP/PLAN/BEHAVIOR_MATRIX updated; tool count 26 → 27.

### Notes (FreeCAD 26.3)
- Subelement names are 0-based in this build: `Edge0`, `Vertex0` (box front view has Edge0..3,
  Vertex0..3; cylinder top view's circular edge = Edge0).
- `dim.getRawValue()` returns mm (float); `dim.getText()` returns the formatted text.
- `dim.X/Y` are page coordinates; `getLinearPoints()`/`getArcPoints()` are view-local
  (add `view.X/Y`). `view.X` is a Quantity — take `.Value` before adding a float
  (`Quantity::operator +(): Unit mismatch` otherwise).
- `getVisibleEdges()` is empty until the page has been opened in the GUI
  (`doubleClicked` + `updateGui`).

## [0.10.1] - 2026-12-19

### Fixed
- **fc_rt_see empty receipt after TechDraw export / reload**: after `vp.doubleClicked()` (TechDraw) or
  document reload, FreeCAD's active MDI subwindow can be a TechDraw page
  (`TechDrawGui::MDIViewPage`), whose activeView has no `saveImage` → addon's
  `get_displayed_3d_view()` returns None → `fc_rt_see` returned an empty receipt.
  - `techDrawScript` now calls `FreeCADGui.activateView("Gui::View3DInventor", False)` after
    export (both success and error paths) to restore the 3D view.
  - `fc_reload_document` now switches back to the 3D view after a successful reload.
  - `fc_rt_see`, when it gets an empty receipt, now auto-heals: runs `activate3DViewScript()`
    (activateView + updateGui) and retries the screenshot once; the success text notes
    "活动视图已自动切回 3D".
  - The empty-receipt error text is now specific (active subwindow is a TechDraw page / Start page /
    spreadsheet page; no open document; doc_name not the active document) with the exact fix
    (`FreeCADGui.activateView("Gui::View3DInventor", False)` / `FreeCAD.setActiveDocument(...)`).
- `lib/scripts.js`: new `activate3DViewScript()` (prints `FC_ACTIVATE3D_JSON` / `FC_ACTIVATE3D_ERR`).
- `tests/unit.mjs`: +2 assertions (activate3D script + techDraw restore call ordering) — 36 total.
- `tests/e2e.mjs`: after TechDraw export assert screenshot works; new 9h-3 block asserts the
  empty→heal→screenshot path (page active → screenshot empty → activate3DViewScript → screenshot restored).

## [0.10.0] - 2026-12-19

Engineering-hardening release (no new tools; count stays 26), borrowing patterns from
dsh-blender-plugin.

### Added
- **Return-channel lossless-JSON gate**: every `fc_*` tool's execute now passes through
  `losslessSanitize` at a single exit (`lib/sanitize.js`, wrapped by `reg()`). Non-lossless values
  (undefined / NaN / Infinity / -0 / function / symbol / bigint) are sanitized with an annotation
  on `text` + `console.warn`, so one bad field can't make the whole tool channel unusable.
  Exceptions are caught and folded into a readable receipt (pointing at `fc_health`).
- **Daemon watchdog**: every 30s probe existing persistent daemons (`pingDaemons` in `lib/rpc.js`);
  a hung daemon (no response in 3s) is retired for lazy rebuild. Addon-unreachable-but-daemon-alive
  is not mistaken for hung.
- **Per-tool registration isolation**: a single tool's `defineTool` / register failure is logged,
  not fatal to the remaining tools (degrade rather than disappear).
- `docs/AI-INSTALL.md` (AI install prompt) + `docs/INTEGRATION.md` (host-integration contract).

### Changed
- `__internals` test seam expanded (`losslessSanitize` / `capText` / `renderOne` / `asRecord`) so
  unit tests can assert "every receipt passes the host lossless-JSON gate".
- `freecad-modeling` skill: restructured for progressive disclosure — the core pipeline stays in
  `SKILL.md`; the deep branch-specific content (FEM recipe, TechDraw lessons, spatial-comment
  lifecycle, async `commit(fn)` contract) moved to `skills/freecad-modeling/references/` and is
  read on demand, cutting the always-loaded skill body. Description sharpened (one trigger per
  branch); pipeline steps now carry explicit completion criteria; guardrail wording flipped to
  positive instructions.
- `docs/ROADMAP.md`: added an engineering-discipline subsection (TDD seams, tight debug loop,
  two-axis review) to the dev/test flow, adapted from mattpocock/skills.

## [0.9.0] - 2026-12-19

### Added
- `fc_techdraw_export`: produce a 2D engineering drawing from a 3D model via TechDraw —
  creates a drawing page (default ISO A4-landscape template `ISO/A4_Landscape_TD.svg`, with
  drawing border + title block) with projection view(s) and exports to PDF or SVG, closing the
  engineering-delivery loop (STEP for CAM, PDF for review / sign-off). Auto-fills the title
  block (title / date / scale). `views` picks directions (front/back/top/bottom/left/right/iso;
  multiple spread horizontally); `scale` auto or custom; `title` and `template` selectable.
  Tool count 25 → 26.
- `lib/scripts.js`: `techDrawScript` — the TechDraw page/view/export recipe. Hard-won lessons
  (FreeCAD 26.3): the page must be opened in the GUI (`ViewObject.doubleClicked`) and the
  scene flushed (`Gui.updateGui`) before export, else PDF raises `OSError Access violation`
  and SVG's `DrawingContent` comes out empty; view `X`/`Y` must be set *after* `addView`, or
  every view stacks at the page centre; and the title block's `EditableTexts` fails to *read*
  (`UnicodeError UTF8 conversion failure`) but assigns fine — so the script writes FC-Title /
  FC-Date / FC-SC directly without reading.
- SKILL: TechDraw section (delivery-loop positioning, the GUI-open / updateGui lesson, no DXF).

### Notes
- TechDrawGui in FreeCAD 26.3 exposes only `exportPageAsPdf` / `exportPageAsSvg` — no DXF.
- The tool adds Page/Template/View objects to the document (TechDraw drawings live in the
  document). The title block is auto-filled (title / date / scale); dimensioning is not
  automated in this release (manual / future).

## [0.8.0] - 2026-12-19

### Added
- Spatial-comment tools: `fc_comment_create` / `fc_comment_list` / `fc_comment_update` /
  `fc_comment_delete` / `fc_comment_confirm` — wrap the five FreeCADMCP `spatial_comment`
  RPC methods the plugin previously left unwrapped. Comments render as numbered 3D markers
  in the viewport and persist in a per-document sidecar. Lifecycle is
  `open → resolution_proposed → resolved`: `fc_comment_update` can only *propose* a
  resolution; final resolution goes through `fc_comment_confirm` (the addon intends that
  step for user confirmation — the tool description carries the caveat). All five methods
  are in the addon's `BLOCKED_METHODS`, so restricted-mode denials fold into friendly
  receipts. Tool count 20 → 25.

## [0.7.0] - 2026-12-18

### Added
- Parts-library tools: `fc_parts_list` / `fc_part_insert` (browse + mergeProject insert;
  path-escape rejected).
- `fc_reload_document`: reopen a document to pick up external (freecadcmd) file changes.
- `fc_export`: added the `3mf` format and tunable STL mesh precision
  (`linear_deflection` / `angular_deflection`).

## [0.6.0] - 2026-12-18

### Added
- `fc_health` now reports persistent-daemon status, FEM toolchain probe (ccx / gmsh
  availability via `femProbeScript`), and parts-library availability.
- `fc_rt_see` frame de-duplication: an identical screenshot skips re-attaching the
  image (saves vision tokens); `force=true` re-attaches regardless.
- `lib/rpc.js` exports `channelStatus()` for channel diagnostics.

### Changed
- **Daemon is now concurrent**: each RPC request is handled in its own thread (the addon
  server is `ThreadingMixIn`, already concurrent). Non-GUI methods (`ping`,
  `get_rpc_status`, `get_async_status`, `get_task_status`, `get_parts_list`) are no longer
  blocked by a long-running `execute_code`. Measured: `ping` returns in ~3 ms while a 3 s
  GUI task runs (the previous serial daemon would wait ~2.7 s).

## [0.5.0] - 2026-12-18

### Added
- `fc_fem_run`: run a CalculiX FEM solve on an existing analysis container; returns
  vonMises / displacement summaries, node count, and result object name. Uses the
  CalculiX (`ccx.exe`) and Gmsh (`gmsh.exe`) binaries bundled with FreeCAD.
- SKILL: full FEM workflow section (analysis container → material → gmsh mesh →
  constraints → solve), including the ConstraintForce "Force + References + Direction"
  lesson learned from real runs.

## [0.4.0] - 2026-12-18

### Added
- Persistent daemon channel (`runtime/fc_rpc_daemon.py`, line-JSON protocol, id
  correlation) with one-shot spawn fallback. Warm calls drop from ~200–400 ms to ~4 ms.
- `fc_snapshot` / `fc_restore`: document backup points (saveCopy) and rollback with an
  automatic `pre_restore` safety snapshot.

### Fixed
- Daemon double pending-delete starved `resolve` (caller hung forever).
- Daemon child handle now `unref`'d so short-lived scripts exit cleanly.
- `pyLit` hoisted to module scope (snapshotScript ReferenceError).

## [0.3.0] - 2026-12-18

### Added
- Structured object tools: `fc_obj_create` / `fc_obj_edit` / `fc_obj_delete` /
  `fc_obj_get` (wired to the addon object_factory + property_mapper: transaction
  rollback, validity check, restricted-mode policy).
- `fc_selection`: read the user's current GUI selection anchor.
- `fc_task_status`: poll a synchronous GUI task by `task_id` (completes the
  `fc_rt_do` timeout guidance loop).

## [0.2.0] - 2026-12-18

### Added
- `fc_rt_do_async` / `fc_rt_job`: background-thread execution for heavy OCCT work
  (addon `execute_code_async` / `get_async_status`), with the `commit(fn)` thread-safe
  write pattern documented in the SKILL.
- SKILL: async execution SOP and the persistent `_EXEC_NAMESPACE` feature.

### Changed
- `fc_export`: path-extension/format consistency check; friendly receipt when the
  document does not exist.
- `lib/rpc.js` hygiene: cached Python discovery, safer killer ordering, stderr tail on
  failure receipts.

## [0.1.1] - 2026-12-18

### Added
- `fc_rt_do` timeout receipts extract `task_id` and guide polling before retry.
- 16 KB receipt text cap (prevents script print floods).
- `fc_health` reports access policy and configuration restart status.
- `tests/e2e.mjs` full-chain assertions.

## [0.1.0] - 2026-12-18

### Added
- Initial release: 6 tools (`fc_health`, `fc_scene_info`, `fc_rt_do`, `fc_rt_see`,
  `fc_audit`, `fc_export`) + bundled `freecad-modeling` skill.
- Channel: Node → bundled Python XML-RPC helper → FreeCADMCP addon (127.0.0.1:9875).
