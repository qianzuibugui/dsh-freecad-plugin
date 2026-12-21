# dsh-freecad-plugin · AI 安装提示词

> 把这段提示词交给你的 AI agent（或自己照着读），即可完成 安装 → 配置 → 验证。
> 人向使用说明见 [`README.md`](../README.md)；工具与配置细节见 [`DETAIL.md`](DETAIL.md)。

## 一句话版（可直接粘贴给 AI）

> 安装 dsh-freecad-plugin bundle（绝对路径见下），确认 FreeCAD 26.x 已启动、FreeCADMCP addon 的 RPC 在 127.0.0.1:9875 监听，然后用 `fc_health` 验证各层可达；哪层断了就按回执里的修法提示修。
> bundle 路径：`<本仓库绝对路径>\bundles\dsh-freecad-plugin`

## 前置条件（先逐项确认）

1. **FreeCAD 26.x 已安装并启动**。
2. **FreeCADMCP addon 装在版本化配置目录**：`%APPDATA%\FreeCAD\v26-3\Mod\FreeCADMCP`
   （根目录 `FreeCAD\Mod` 不会被扫描——踩过的坑）。
3. **addon 自动启动 RPC**：`%APPDATA%\FreeCAD\v26-3\freecad_mcp_settings.json` 里 `auto_start_rpc: true`。
4. **Python 3.10+**（探测顺序：config.python → FC_PYTHON → 常见安装路径 → PATH）。

## 安装

```
# 本地开发（link 源；改代码后须 remove+install 重载，宿主不热加载）
plugin_manager action=install_bundle target=<bundle 绝对路径>

# 或 npm（已发布版本）
plugin_manager action=install_bundle target=dsh-freecad-plugin@latest
```

`application: applied` 即生效。工具面随 bundle 加载；随包 freecad-modeling skill 自动注册。

## 配置（全部可选，写进 cordis.patch.yml 的 config 段）

| 键 | 默认 | 何时改 |
|---|---|---|
| `rpcHost` | `127.0.0.1` | addon 监听别的地址 |
| `rpcPort` | `9875` | addon 监听别的端口 |
| `python` | 自动探测 | Python 探测失败时给绝对路径 |
| `exportsDir` | `~/Documents/freecad-exports` | fc_export 默认落盘目录 |
| `freecadExe` | 自动扫描 | fc_launch 拉起 GUI 用的 FreeCAD.exe（缺省扫 Program Files / (x86) / `%LOCALAPPDATA%\Programs` 下 `FreeCAD*\bin\FreeCAD.exe`） |
| `freecadCmdExe` | 自动推导 | fc_headless 无头通道用的 freecadcmd.exe（缺省：config → `FC_FREECAD_CMD` → freecadExe 同目录 → 安装目录扫描；只要求 FreeCAD 已安装，不需要 GUI 运行） |

## 验证（装完必跑）

```
fc_health
```

- **✓ 输出** = 各层可达：RPC 可达 + addon/协议版本 + 持久 daemon 状态 + GUI dispatch + FEM 工具链（ccx/gmsh）+ 零件库 + Python 路径 + 无头通道（freecadcmd 探测）。
- **✗ 输出** = 按回执里的「修法」定位：FreeCAD 没开 / addon RPC 没起 / Python 找不到 / freecadcmd 没找到（只影响无头通道，GUI 通道不受影响）。

## 常见断点

- **connection refused** → FreeCAD 没开，或 addon 没起 RPC（查 `auto_start_rpc`）。
- **无法启动 Python** → 设 config.python 为绝对路径，或设环境变量 `FC_PYTHON`。
- **fc_rt_see 返回空** → FreeCAD 没有可见 3D 视口（最小化 / 无显示会话），恢复窗口再截。
- **fc_headless 报 HEADLESS_CHANNEL** → freecadcmd.exe 没找到（只影响无头通道）：确认 FreeCAD 已安装，或设 config.freecadCmdExe / 环境变量 `FC_FREECAD_CMD`。

排查详见 [`DETAIL.md`](DETAIL.md) 故障排查节；开发与重载流程见 [`ROADMAP.md`](ROADMAP.md)。