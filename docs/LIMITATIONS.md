# 已知限制（LIMITATIONS）

> 报 bug、决定要不要把图纸下厂、评估能不能用于你的场景之前，先读这份。
> 内容全部是实测事实（Windows 11 + FreeCAD 26.3），不是推测。

## 它是什么，不是什么

**是**：让 AI 直接操作本机 FreeCAD 的直连桥接 + 工程交付助手——
真 GUI 实时交互（视口截图 / 选择锚点 / 3D 空间注释）、失败可回滚、数据全留本机。

**不是**：

- **不是出图工具。** v2.0.0 的工具面不含 2D 工程图 / DXF 导出，只做 3D 建模与导出；
  需要工程图请直接用 FreeCAD GUI 的绘图工作台，或等后续版本恢复。
- **不是 CAD 内核。** 所有几何都靠 FreeCAD 算；FreeCAD 打不开的文件，这里也打不开。
- **不是无头服务。** 需要 FreeCAD GUI 正在运行（目前没有 freecadcmd 无头通道）。

## 前提与环境

- FreeCAD 26.x（26.3 实测）已安装**并正在运行**，FreeCADMCP addon 已配置
  `auto_start_rpc: true`。addon 必须装在**版本化**配置目录
  `%APPDATA%\FreeCAD\v26-3\Mod\FreeCADMCP`——装到根目录 `FreeCAD\Mod` 不会被扫描。
- 已验证组合：Windows 11 + FreeCAD 26.3 + DSH Desktop。其他系统 / 版本未验证。
- RPC 是 `127.0.0.1:9875` 单实例；改端口需 addon 与插件两边配置一致。
- `fc_rt_see` 需要可见视口：FreeCAD 最小化到无显示时返回空（会自动重试一次）。

## 执行模型

- `fc_rt_do` 同步占 GUI 线程——执行期间 FreeCAD 窗口卡住是**正常现象**。
  超时回执带 `task_id`（任务可能还在跑），**不要重发**；用 `fc_task_status` 轮询结果。
- **rollback 的边界**：`fc_rt_do rollback=true` 只恢复 undo 可记录的改动；
  Boolean / 删面这类拓扑改动回不去。risky 操作前先 `fc_snapshot`。
- 执行命名空间跨调用持久（变量不用每次重取）——给变量加任务前缀，避免互相覆盖。
- 文档名会净化 / 去重（`My Doc` → `My_Doc`，重名加后缀），后续调用一律用回执里的实际名。

## 导出

- `fc_export` 只支持 **glb / step / stl / 3mf** 四种；2D 工程图 / DXF 不在 v2.0.0 工具面内。
  **IGES / BREP 不直接支持**——需要时用 `fc_rt_do` + `Part.export` 绕行。
- STL 是网格化导出（默认线性偏差 0.1 mm / 角度 0.5 rad，可调）；glb 面向展示。
- 导出回执含 path / bytes / md5，但**没有回读校验**——
  「导出成功」不等于「文件能打开且是有效实体」（改进中，见文末）。

## FEM 仿真

- `fc_fem_run` 只做 **CalculiX 线性静态结构**，回执是 vonMises / 位移摘要；
  非线性、热、模态、疲劳都不做。
- 完整的 FEM 模型要先搭好：分析容器 + 材料 + 网格 + 约束（都用 `fc_obj_create` 建）。
  `ConstraintForce` 的 **Force + References + Direction 三件套缺一不可**，缺 References 会被拒。
- 求解占 GUI 线程；长求解显式给 `timeout`（秒）。失败回执带 `working_dir`（.inp / .dat / .frd 排查用）。
- Face 编号（Face1..Face6）不保证固定语义——上约束前先 `fc_rt_see` 或 print BoundBox 确认哪面是哪面。

## 注释与零件库

- `fc_comment_confirm` 本意是**用户自己点**确认解决；AI 不应擅自把用户的注释标成已解决。
- 注释经 sidecar JSON 持久化（不存进 FCStd 文件内部）。
- `fc_parts_list` 读零件库目录；未装 FreeCAD 零件库插件时返回空。插入走 `mergeProject`。

## 数据安全

- 快照是**文件级** FCStd 副本（默认 `~/Documents/freecad-snapshots`）；
  恢复前自动做 `pre_restore` 安全快照。**安全快照失败默认中止恢复、不关闭当前文档**（`force=true` 可跳过）。
- `fc_reload_document` 重载前自动做 `pre_reload` 安全快照；失败则中止重载（`force=true` 可跳过）。
- `fc_sketch` / `fc_spreadsheet` 的写操作也包事务，失败 `abortTransaction` 回滚。
- 无遥测、无云端、无网络请求——模型与导出全部留在本机（XML-RPC 只连本机 `127.0.0.1`）。

## 安全边界

- `fc_rt_do` / `fc_rt_do_async` 在 FreeCAD 进程内执行**任意 Python**，权限 = 当前用户权限，**不是沙箱**；
  只应交给可信的 agent / 用户。
- addon XML-RPC（默认 `127.0.0.1:9875`）无认证；`rpcHost` 配成非 loopback 时插件会警告，请只在可信网络使用。

## 已知短板（改进中）

对照 `docs/ROADMAP.md` 与 2026-12-19 竞品调研：

1. 导出无回读校验（计划：导出后重开文件，逐项报 exists / bytes / solids / volume / valid）。
2. 回执缺统一机器可读错误码（当前靠 verdict 文本 + 中文渲染，提示词只能匹配文本）。
3. 无设置页卡片（目前只能改 `cordis.patch.yml`）。
4. 无 freecadcmd 无头通道（依赖 GUI 常开，无一键装 FreeCAD 引导）。
