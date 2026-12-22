# PLAN v3.0.0 · 发布与部署（P3）

> 依据 [PLAN-v2.13.md](PLAN-v2.13.md) §5 执行；原排期因 P2（v2.15.0 CAM）顺延，实际执行日 2026-12-22。
> 本文档是执行计划 + 验收记录存档；路线图状态看 [ROADMAP.md](ROADMAP.md)，变更看 [CHANGELOG.md](../CHANGELOG.md)。

## 0. 范围与边界

**做什么**：把「本机能跑」变成「换一台机器也能按文档装好、按流程发版、按同一套门禁回归」。

- WP3.1 `npm run setup:check` 安装诊断（只读，不装东西）。
- WP3.2 `release.yml` 发布 workflow（仅 workflow_dispatch + 环境审批）+ 本机 `release:check` 门禁。
- WP3.3 `docs/MIGRATION.md` + INTEGRATION nightly 运行手册。
- WP3.4 版本收口 3.0.0 + 文档/测试同步。

**不做什么**：不自动 publish（npm 发布永远要人工审批）；不新增运行时依赖；不新增工具（工具面保持 40）；不动 manifest schema；不写死机器绝对路径 / token 进文档。

## 1. WP3.1 setup doctor

| 文件 | 职责 |
|---|---|
| `lib/setup-doctor.js`（新） | `diagnoseSetup(facts)` 纯逻辑：10 项检查（node / bundle / version-consistency / freecad-exe / freecadcmd / python / addon-dir / rpc / exports-dir / git），每项 `{id, state: ok\|warn\|fail, detail, fix?}`；`ok = 无 fail` |
| `scripts/setup-doctor.mjs`（新） | CLI 探测适配：复用 `lib/launch.js`（findFreeCADExe / detectAddonDir / probePort）、`lib/headless.js`（probeFreecadCmd）、`lib/rpc.js`（findPython / rpcCall / disposeDaemons）；`--json`；环境变量覆盖 DSH_*；退出码 0/1/2 |
| `package.json` | scripts 加 `setup:check` |

**验收**：
- [x] 本机 `npm run setup:check` 全 PASS（FreeCAD 26.3 在线）；
- [x] 伪造缺失（config 写坏 / exportsDir 改名 / RPC 端口错）→ 对应 FAIL 且 fix 可执行，exit 1；
- [x] `--json` 可解析；无外网请求（RPC 只连 127.0.0.1:9875）。

## 2. WP3.2 发布 workflow 与门禁

| 文件 | 职责 |
|---|---|
| `scripts/release-check.mjs`（新） | 本机 / CI 共用门禁：版本三处一致（package.json = CHANGELOG 顶 = market-entry versions[0]，`--expect` 可选）→ `docs:check` → unit/host/docs；exit 0/1/2 |
| `scripts/pack-check.mjs`（新） | `npm pack --dry-run --json` 内容门：入口 / lib / runtime / skills references / docs / locale 关键条目齐全 |
| `scripts/changelog-notes.mjs`（新） | 发布说明提取：CHANGELOG 当前版本段 → release-notes.md；缺段 exit 1 |
| `.github/workflows/release.yml`（新） | 仅 `workflow_dispatch`（inputs：version 可选 / publish 默认 false）；gates job（windows-latest：release:check + pack-check + 打包工件上传）；publish job（`if: inputs.publish` + `environment: npm-release` 审批 + `npm publish` + gh release） |
| `package.json` | scripts 加 `release:check` |

**验收**：
- [x] `npm run release:check` 本机全绿；`--expect` 不一致时 exit 1；
- [x] `node scripts/pack-check.mjs` 通过（files 白名单含 client.js / lib/config.js / references / docs）；
- [x] release.yml 只有 workflow_dispatch 触发；publish 段挂 `npm-release` environment（审批在仓库侧配置）；无 token 字面量；
- [ ] GitHub 上实跑一次 gates（本机无法代跑；MIGRATION §五有步骤）。

## 3. WP3.3 迁移与运行手册

- [x] `docs/MIGRATION.md`：semver 规则 / 升级步骤与「何时重载」/ manifest @1→@2 / v2.13 cleanup / v2.14 drawing / v2.15 CAM / v3.0 发布流程 / setup:check 用法。
- [x] `docs/INTEGRATION.md` 新增「GUI nightly 与发布运行手册」：runner 标签、前置、触发、工件、失败处理（与现有 nightly-gui.yml / release.yml 一致，不含 token / 机器绝对路径）。

## 4. WP3.4 版本收口

- [x] package.json → 3.0.0（description 同步）；CHANGELOG `[3.0.0]`；ROADMAP v3.0.0 段移入已完成；PLAN.md 更新注记 + 尾行；README×2 / SKILL / MATRIX 头 / market-entry versions[0] 同步；host.mjs 版本断言 → 3.0.0。
- [x] unit 新增 `diagnoseSetup` 纯逻辑用例（合成 facts：健康 / 缺 exe / RPC down / 版本不一致 / legacy addon）。
- [x] `npm run docs:gen` 重生成工具表与 DETAIL 标题；`docs:check` 无漂移。
- [x] 回归：unit / host / docs 全绿；e2e 不涉工具面变化，抽验健康段。

## 5. DoD（v3.0.0）

- [x] `npm run setup:check` 本机健康；伪造缺失给可执行修复；`--json` 稳定；
- [x] `release.yml` 非发布路径可过门禁设计；版本不一致失败；发布需手动审批（environment）；
- [x] `npm pack` 清单完整（pack-check 门）；
- [x] MIGRATION.md 与 nightly 运行手册完成；`docs:check` 全绿；
- [x] 工具数保持 40；不新增运行时依赖；
- [ ] GitHub Actions 实跑 gates 一次（需仓库权限，用户手动）。