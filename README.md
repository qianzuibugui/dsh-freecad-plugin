# dsh-freecad-plugin

DSH × FreeCAD 直连插件：让 AI agent 通过 **33 个 `fc_*` 工具**直接驱动本机 FreeCAD，
完成参数化建模、结构仿真（FEM）与交付导出。体验对齐 `dsh-blender-plugin`。

```
DSH host（Node）→ lib/rpc.js（持久 daemon 优先，一次性 spawn 回退）
  → runtime/fc_rpc_daemon.py（行 JSON 协议，纯 stdlib）
    → XML-RPC 127.0.0.1:9875 → FreeCADMCP addon（FreeCAD 26.x，GUI 线程分发）
```

## 前置条件

1. **FreeCAD 26.x** 已安装并启动。
2. **FreeCADMCP addon** 已装入版本化配置目录：`%APPDATA%\FreeCAD\v26-3\Mod\FreeCADMCP`
   （根目录 `FreeCAD\Mod` 不会被扫描）。
3. addon 自动启动 RPC：`%APPDATA%\FreeCAD\v26-3\freecad_mcp_settings.json` 里 `auto_start_rpc: true`。
4. 系统里有 **Python 3.10+**（探测顺序：config.python → FC_PYTHON → 常见安装路径 → PATH）。

> FEM 求解所需的 CalculiX（`ccx.exe`）与 Gmsh（`gmsh.exe`）是 FreeCAD 自带二进制，无需另装。

## 安装

```
plugin_manager action=install_bundle target=<本目录绝对路径>
```

（pnpm link 进 profile；改文件后 `remove_bundle` + `install_bundle` 重载。）

## 工具（33 个）

| 类别 | 工具 |
|---|---|
| 诊断 / 只读 | `fc_health` · `fc_scene_info` · `fc_rt_see` · `fc_audit` · `fc_audit_mesh` · `fc_obj_get` · `fc_selection` · `fc_task_status` · `fc_rt_job` · `fc_parts_list` · `fc_comment_list` |
| 执行 / 写入 | `fc_rt_do`（GUI 线程）· `fc_rt_do_async`（后台线程）· `fc_obj_create` · `fc_obj_edit` · `fc_obj_delete` · `fc_export` · `fc_snapshot` · `fc_restore` · `fc_fem_run` · `fc_part_insert` · `fc_reload_document` · `fc_comment_create` · `fc_comment_update` · `fc_comment_delete` · `fc_comment_confirm` · `fc_techdraw_export` · `fc_techdraw_dimension` · `fc_export_dxf` · `fc_mesh_repair` · `fc_sketch`（约束草图）· `fc_spreadsheet`（参数表）· `fc_partdesign`（特征树：Pad / Pocket / Fillet / Chamfer / Pattern + 事务回滚） |

随包 **`freecad-modeling`** skill：健康检查 → 任务卡 → mm 单位 → 建模 → 视口核对 →
几何体检 → FEM → 导出 的完整流水线 SOP（含 FreeCAD 特有坑与实测经验）。

## 配置（cordis.patch.yml 的 config 段，全部可选）

| 键 | 默认 | 说明 |
|---|---|---|
| `rpcHost` | `127.0.0.1` | addon RPC 地址 |
| `rpcPort` | `9875` | addon RPC 端口 |
| `python` | 自动探测 | Python 解释器绝对路径 |
| `exportsDir` | `~/Documents/freecad-exports` | `fc_export` 未指定 path 时的落盘目录 |

## 文档

- [`docs/ROADMAP.md`](docs/ROADMAP.md)：**开发指南与路线图**——大方向、已做什么、接下来做什么、注意事项、开发测试流程。
- [`docs/PLAN.md`](docs/PLAN.md)：**分阶段开发计划**（v0.11 → v1.0）——交付物、验收判据、规模、依赖、状态跟踪。
- [`docs/DETAIL.md`](docs/DETAIL.md)：架构、前置条件、故障排查、工具与配置。
- [`CHANGELOG.md`](CHANGELOG.md)：版本历史。
- `skills/freecad-modeling/SKILL.md`：建模 / FEM / 交付 SOP。

## License

BSD-3-Clause（见 [`LICENSE`](LICENSE)）。
