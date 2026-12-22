# 升级与发布手册（MIGRATION）

> 适用版本：**v3.0.0**。本文回答两件事：**从旧版本升上来要做什么**，以及**怎么发一个新版本**。
> 用户向功能说明看 [README.md](../README.md)；架构与工具细节看 [DETAIL.md](DETAIL.md)；开发路线图看 [ROADMAP.md](ROADMAP.md)。

---

## 一、语义化版本规则（本插件怎么 bump）

| 变更类型 | 版本号 | 例子 |
|---|---|---|
| 破坏性：工具改名 / 删参数 / 改回执契约 / 改 manifest schema 且旧产物不可校验 | **major** | v2.0.0 移除 TechDraw/DXF；v3.0.0 引入发布门禁（不改运行时契约） |
| 增量：新工具 / 新参数（带默认值）/ 新回执字段 / 新文档 | **minor** | v2.15.0 新增 `fc_cam` |
| 修复：行为修正、错误文案、测试补齐 | **patch** | v2.6.1 质量门纠偏 |

判断口径：**AI 按旧文档写的调用还能原样跑通、旧交付 manifest 还能校验** → 不是破坏性变更。
manifest `@1 → @2` 是「只加字段」的增量（@2 加 `requested_formats` / `params` / 每件 `sha256`），`fc_deliver_verify` 对两代都能校验，所以走 minor（v2.13.0）而不是 major。

## 二、从旧版本升级（profile 用户）

1. **更新 bundle**：在 DSH 插件管理里把 `dsh-freecad-plugin` 更新到目标版本（或 `plugin_manager install_bundle` 指定版本）。
2. **何时要重载插件**：改了插件代码 / 工具注册（`index.js`、`lib/**`、工具数变化）→ **必须重载或重启 DSH** 才生效；只改配置卡里的 6 个字段（freecadExe / freecadCmdExe / python / exportsDir / rpcHost / rpcPort）→ **volatile 即时生效，无需重启**。
3. **升级后先跑**：`fc_health`（运行时能力矩阵）或终端 `npm run setup:check`（安装诊断，见 §四）。报错先跑 `fc_health` 定位是哪一层断了。
4. **旧交付产物**：`@1` manifest 不需要转换；用 `fc_deliver_verify` 校验时会按 schema 字段分别核对（`@1` 无 sha256 项则跳过该项，见 manifest 内 `schema` 字段）。

## 三、各版本迁移要点（v2.12 → v3.0）

- **v2.12.0 交付包**：`fc_deliver` 一条命令跑完 体检 → 逐对象网格体检 → step/stl 导出（回读校验）→ `<name>.manifest.json`；失败短路但 manifest 仍落盘 `status=failed`。`fc_partdesign action=template` 提供 flange / bracket 模板。
- **v2.13.0 交付校验**：manifest 升 `@2`（加 `requested_formats` / `params` / 每件 `sha256`）；新增只读 `fc_deliver_verify`；`cleanup_on_failure` **默认 false**，true 时只删本次新建文件并前置拒绝已存在目标——升级后不要依赖旧的「失败自动清场」行为。
- **v2.14.0 工程图并入交付**：`fc_deliver` 新增可选 `drawing_format`（none / pdf / svg / both，GUI-only TechDraw，manifest `drawing[]`，失败 `DELIVER_DRAWING_FAILED`）；模板新增 plate / standoff。**默认不开 drawing，旧调用结果不变。**
- **v2.15.0 CAM**：新增 `fc_cam`（2.5D 平面立铣：face / pocket / profile + compute / bounds / post 质量门 + 可选 G-code 落盘）。工具数 39 → 40。
- **v3.0.0 发布与部署**：新增 `npm run setup:check`（安装诊断）、`npm run release:check`（发布门禁）、`release.yml`（仅手动触发）、本文档。**运行时工具面不变（仍 40 个工具），无破坏性变更。**

## 四、安装诊断 `setup:check`（v3.0.0）

```bash
npm run setup:check            # 人读输出；有 FAIL → exit 1
npm run setup:check -- --json  # 机器可读 { ok, checks, summary }
```

只读探测，**不下载、不安装、不改 profile、不访问外网**（RPC 只连配置的本地地址）。检查项：Node（基线 = package.json `engines.node`，当前 ≥ 24）/ bundle 识别 / 版本一致性 / FreeCAD.exe / freecadcmd / Python / addon 目录 / RPC（端口 + addon 应答）/ exportsDir / git 状态。每个 FAIL / WARN 都带 `fix` 修复步骤。

CLI 读不到 DSH 配置卡，用同名环境变量镜像覆盖：`DSH_FREECAD_EXE` / `DSH_FREECADCMD` / `DSH_PYTHON` / `DSH_EXPORTS_DIR` / `DSH_RPC_HOST`（默认 127.0.0.1）/ `DSH_RPC_PORT`（默认 9875）。

与 `fc_health` 分工：`fc_health` 给**运行时**能力矩阵（在 DSH 里跑，含每工具状态）；`setup:check` 给**安装前 / 终端**诊断（不依赖 DSH 宿主）。

## 五、发布流程（v3.0.0）

**门禁（本机先跑）**：

```bash
npm run release:check                  # 版本三处一致 + docs:check + unit/host/docs
node scripts/pack-check.mjs           # npm pack 内容门（可选，CI 会跑）
```

**GitHub 发布（手动，两步审批）**：

1. Actions → **Release** → *Run workflow*；可填 `version`（必须与 package.json / CHANGELOG / market-entry 一致，留空则只校验一致性）；`publish` 默认 false（只跑门禁 + 出 tarball 工件）。
2. 勾选 `publish` 后，workflow 停在 **`npm-release` environment 的人工审批**——仓库管理员需先在 *Settings → Environments* 创建 `npm-release` 并设 required reviewer，同时配置 secret `NPM_TOKEN`（npm 自动化令牌）。未配置时不会误发。
3. 审批通过后：`npm publish --access public` + 从 CHANGELOG 对应版本段生成 GitHub Release（`scripts/changelog-notes.mjs`）。

**绝不**：push / tag 自动触发发布；workflow 打印 token；绕过审批直接 publish。

## 六、nightly GUI e2e 运行手册

见 [INTEGRATION.md](INTEGRATION.md) §「GUI nightly 与发布运行手册」：self-hosted runner 标签、FreeCAD / addon 前置、触发方式、失败处理。