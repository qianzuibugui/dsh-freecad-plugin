# dsh-freecad-plugin · P2 执行计划：CAM 平面立铣（v2.15.0）

> 基线：v2.14.0（2026-12-22）· 39 工具（14 读 + 25 写）· unit 203 / host 64 / docs 19 · 真实 GUI e2e 全绿。
> 本文是 **P2 阶段**的执行计划。P0 = v2.13.0、P1 = v2.14.0 已交付（见 [`ROADMAP.md`](ROADMAP.md)）；
> 原计划的「v3.0.0 发布与部署」顺延为 P3，本阶段不做。

## 0. 目标与边界

### 0.1 阶段目标

把「能建模、能交付」推进到「**能编程加工**」：给定一个零件，用平底立铣刀生成 2.5D 刀路并后处理 G-code。

- **平面立铣**＝2.5D 平底立铣刀铣削：面铣（face / 去顶）、型腔铣（pocket）、轮廓铣（profile /  contours）。
- 一次调用 = 建 Job + 平底刀 ToolController + 一个加工 op + 重算 + 质量门 + （可选）G-code 落盘。

### 0.2 工程原则（沿用 v2.11+）

1. **契约 op**：host 先校验参数（非法 `INVALID_ARGS` 不发 RPC），脚本端再校验 + 分阶段失败码。
2. **质量门固定**：compute（刀路非空）→ bounds（刀路 bbox 落在 stock + 刀半径包络内）→ post（G-code 非空）。
   任一门不过 → `CAM_FAILED`，回执带 stage / message，不假装成功。
3. **诚实边界**：不做仿真（GUI 能力）、不做 3D 曲面 / 钻孔 / 螺纹 / 多轴 / 转台（「只关注平面立铣」）；
   stock 默认 = model 包围盒（实心块）；精加工 / 残料模型 / 刀路仿真留后续。
4. **无头可算**：op 计算与 post 在 freecadcmd 实测可用（v2.15 探针）；fc_cam 走 GUI RPC 通道（与其它写工具一致）。

### 0.3 非目标（本阶段明确不做）

- 3D 曲面铣（Surface / Waterline / PlanarSurface）、钻孔（Drilling）、螺纹（ThreadMilling / Tapping）、
   engraving / vcarve / flute、转台 / 多轴、槽铣 slot（Pocket 覆盖大部分场景）。
- 刀路仿真 / 碰撞检查动画（GUI 能力，不自动化）；刀具库管理（只用参数化平底刀直径）。
- G-code 进 `fc_deliver` manifest（留 v2.16+ 评估）。

## 1. 交付物

| ID | 工作包 | 交付物 | 验收 |
|---|---|---|---|
| WP1 | `fc_cam` 工具 | `lib/tools/cam.js` + `lib/scripts/cam.js` + `lib/cam-args.js`（第 40 个工具，写） | host fake RPC：三种 op 成功 / 非法参数 / 分阶段失败 |
| WP2 | 注册与码表 | `tool-specs.js` TOOL_ORDER + `manifest.js` + `envelope.js`（CAM_PASS / CAM_FAILED）+ `capabilities.js` ADDON_WRITE_TOOLS | 工具面 40 = 14 读 + 26 写；docs:check 无漂移 |
| WP3 | 测试 | unit（cam-args / camScript）+ host（编排 / 失败码）+ e2e 段（真实 GUI：face / pocket / profile + G-code 落盘） | 全绿 |
| WP4 | 文档 | README×2 / DETAIL / ROADMAP / PLAN / MATRIX / SKILL / locale×2 / market-entry / CHANGELOG + 版本 2.15.0 | docs:check 无漂移 |

## 2. 接口契约

### 2.1 参数

| 参数 | 类型 | 说明 |
|---|---|---|
| `op` | string（必填） | `face` / `pocket` / `profile` |
| `model` | string（必填） | 被加工对象名（提供几何：pocket 底面 / profile 侧壁 / 包围盒 = stock） |
| `depth` | number（必填） | 切削深度 mm（自 stock 顶面起） |
| `tool_dia` | number（必填） | 平底立铣刀直径 mm |
| `tool_number` | number | 刀号（默认 1） |
| `stepover` | number | 步距 %（1–95；仅 face / pocket） |
| `stepdown` | number | 轴向切深 mm（默认 = depth，单刀） |
| `side` | string | `outside` / `inside`（仅 profile，默认 outside） |
| `faces` | json[] | 显式面名覆盖自动选择（仅 pocket / profile） |
| `feed_xy` / `feed_z` / `rapid_xy` / `rapid_z` | number | 进给 / 快移 mm/min（默认 900 / 450 / 3000 / 1500） |
| `spindle` / `spindle_dir` | number / string | 主轴转速 rpm（默认 6000）/ `cw` / `ccw`（默认 cw） |
| `post` | string | 后处理器名（默认 `generic`；存在性由脚本端校验） |
| `gcode_path` | string | G-code 落盘路径（相对路径按 config.exportsDir 解析；不给 = 只算刀路不写文件） |
| `doc_name` / `job_name` / `timeout` | — | 同其它工具惯例 |

### 2.2 几何自动选择

- **face**：不选面——铣 stock 顶面到 `stock_top - depth`（StartDepth=stock_top，FinalDepth=stock_top−depth，StepDown 分层）。
- **pocket**：自动选 Z = stock_top−depth 的水平面（容差 0.05）作 pocket 底面；选不到 → `CAM_FAILED(geometry)`，可用 `faces` 覆盖。
- **profile**：自动选全高竖直面（ZMin≈bb.ZMin 且 ZMax≈bb.ZMax 且 XLength 或 YLength ≈ 0）作轮廓；选不到 → `CAM_FAILED(geometry)`。

### 2.3 质量门与回执

- `compute`：`op.Path.Commands` 非空（DepthsException 等 → 空刀路 → 失败）。
- `bounds`：切削刀路（G1）bbox ⊆ stock bbox 外扩 `tool_dia/2 + 0.5`（face 另加 +4 容纳 ZigZag lead-in 空切），Z ∈ [stock_top−depth−1, stock_top+10+1]。
- `post`：给了 `gcode_path` 时 G-code 非空且含 G0/G1。
- 成功 `CAM_PASS`；任一失败 `CAM_FAILED`（`error.details.stage`）。回执 `result` 带 job / commands / cycle_time / path_bbox / gates / gcode。

## 3. 版本与计数

- 版本 `2.15.0`（package.json 单一真源；`tests/host.mjs` 的版本断言同步）。
- 工具面 39 → **40**（14 读 + 26 写）；`ADDON_WRITE_TOOLS` 24 → 25。
- 测试计数：unit / host 增加后同步 README×2 / DETAIL / ROADMAP / MATRIX。
