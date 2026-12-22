# 零件库（fc_parts_list / fc_part_insert）

浏览与插入标准件 / 自建件。本文是「库怎么读、库怎么建」的完整约定与实测坑。

## 插件怎么读库

- **库目录**：`%APPDATA%\FreeCAD\v26-3\Mod\parts_library`（即 `FreeCAD.getUserAppDataDir()/Mod/parts_library`）。
- **`fc_parts_list`**：递归 `os.walk` 收集**大写 `.FCStd`**，返回相对路径（可含分类子目录）。
  ⚠ **大小写敏感**：小写 `.fcstd` 不会被列出（addon 用 `endswith(".FCStd")`，实测验证）——自建库扩展名必须大写。
- **`fc_part_insert(relative_path)`**：`mergeProject` 插入活动文档（无文档自动新建）；`commonpath` 防越界——绝对路径、`..` 越出库外一律拒绝。
- 未装库 / 空库：`fc_parts_list` 回 `NO_PARTS`（合法形态，不是错误）；`fc_health` 的 parts 行标 degraded 并给 fix。

## 建库三条路

| 路 | 做法 | 适用 |
|---|---|---|
| A 社区库全量 | Addon Manager 搜 `parts_library` 安装 | 要全社区库；约 5GB、慢、git 易失败 |
| B 社区库按需 | `git clone --filter=blob:none --sparse` + `sparse-checkout set <分类目录>` | 只要某几类（紧固件 / 电气等） |
| C 自建小库（推荐） | 建库目录 + 分类子目录 + 放 `.FCStd` | 插件零配置立即生效；本插件日常推荐 |

社区库 = [FreeCAD/FreeCAD-library](https://github.com/FreeCAD/FreeCAD-library)（[Wiki](https://wiki.freecad.org/Parts_Library_Workbench)）：.FCStd/.stp 容器 + `PartsLibrary.FCMacro` 浏览器 + `build_index.py` 在线索引（BIM Workbench 的 Library 工具可免安装在线读）。

## 自建库约定（沿用社区 README）

- 按 family/type 分子目录；零件**参数化、尽量简单**（原始体 + 布尔，插入后尺寸仍可编辑）。
- `.FCStd` + `.step` 双格式（可选 `.stl`，便于 git 平台预览）。
- 作者与许可写进文档属性（`doc.Comment`；社区默认 CC-BY 3.0）。
- 文件名不用重音字符；`Private/` 目录（社区宏约定）不被 git push，可放私人件。

## 库即代码（本机实践）

工作区 `parts-library/`：`catalog.json`（声明式零件：`add` / `fuse` / `cut` 步骤 + `pos` 平移）+ `build_library.py`（幂等构建器）+ `README.md`。
加零件 = catalog 加一条 + 重跑构建器（可进 git、可 review、可复现）。

无头跑构建器（不占 GUI）：`fc_headless` 里 exec `build_library.py` 后**逐零件** `build_part` + 逐次 `fc_hl_emit`。
⚠ **headless 标记坑**：重 stdout（大量 OCCT 导出统计）后只在结尾 emit 一次，FC_HL_JSON 标记可能丢失（v3.1.1 实测；harness 已加 result 文件双通道恢复，但批处理脚本按零件逐次 emit 更稳）。

## GUI 浏览器（可选）

社区 `PartsLibrary.FCMacro`（仓库根目录）拷到 `App.getUserMacroDir()`；首次运行询问库目录（存
`User parameter:Plugins/parts_library` 的 `destination`，可经 `fc_rt_do` 预置免对话框）；双击插入：
`.FCStd` 走 mergeProject、`.stp/.step/.brep` 走 `Part.show`。