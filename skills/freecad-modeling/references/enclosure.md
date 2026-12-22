# 外壳生成（fc_enclosure）—— 板子尺寸 → 自动出盒 + 卡扣，五关验收判据

> 给 Raspberry Pi 4B / 5 / Zero 2 W 或自定义尺寸的板子做一个带卡扣（或压合）的盒子时读这份。
> 这是**场景生成器**（契约 op），不是通用外壳黑箱：异形 / 大量嵌套的外壳回落 `fc_rt_do` / `fc_partdesign`。
> 一次调用新建 `Base` + `Lid` 两个对象；失败或判据未过自动事务回滚（`rolled_back`），不留垃圾。

## 用法

```
fc_enclosure: board="rpi4b"
fc_enclosure: board="rpi5", closure="snap", doc_name="pi5_case"
fc_enclosure: board="zero2w", closure="press", title="Pi Zero 2 W 外壳"
fc_enclosure: board_w=85, board_h=56, mount_pitch_x=58, mount_pitch_y=49, \
              ports={"front":[["usbc",11.2],["hdmi",25.8]],"right":[["eth",10.2]]}
fc_enclosure: board="rpi4b", dry_run=true        # 预检：临时副本执行后回滚，原文档不动
```

- **board**：预设名 `rpi4b` / `rpi5` / `zero2w`，展开成尺寸 / 孔距 / 接口 / `cav_z`；显式参数优先。
- 无预设时必填四个板参：`board_w`、`board_h`、`mount_pitch_x`、`mount_pitch_y`；其余落默认值。
- **ports**：接口布局 `{"front":[["usbc",11.2],["hdmi",25.8]],"right":[["eth",10.2],["usb_stack",29.05]]}`；
  位置 = 板局部坐标（front = y=0 长边，right = x=板宽 短边，back / left 同理）。类型见 `PORT_SIZES`：
  `usbc` / `hdmi` / `mini_hdmi` / `micro_usb` / `eth` / `usb_stack`（单个 USB-A 叠层）/ `audio`。
- **closure**：`snap`（默认，悬臂卡扣：45° lead-in 斜坡 + undercut 卡肩）/ `press`（压合定位唇）。
- **timeout**：可选（秒，默认 300，上限 1800）；超时回执 `TIMEOUT_STILL_RUNNING` 带 `task_id`，先 `fc_task_status` 取结果。

## board 预设（官方机械图 / STEP 实测校过）

| 预设 | 板尺寸 | 孔距 | 板厚 | 接口 | cav_z |
|---|---|---|---|---|---|
| `rpi4b` | 85 × 56 | 58 × 49 | 1.5 | front: usbc 11.2, hdmi 26.0 / 39.5, audio 54.0；right: eth 45.75, usb_stack 8.6 / 27.3 | 27.0 |
| `rpi5` | 85 × 56 | 58 × 49 | 1.5 | front: usbc 11.2, hdmi 25.8 / 39.2；right: eth 10.2, usb_stack 29.05 / 47.0 | 27.0 |
| `zero2w` | 65 × 30 | 58 × 23 | 1.6 | front: mini_hdmi 12.4, micro_usb 41.4 / 54.0 | 16.0 |

- 安装孔默认：`mount_inset=3.5`、`mount_dia=2.75`（M2.5）、`pilot_dia=2.2`、`standoff_h=5`、`standoff_od=6`。
- 外形 / 内腔默认：`wall=2.4`、`floor=2.4`、`clearance=0.5`。
- rpi4b 的 USB / 网口在 **right** 边（旧版错写 left，官方 DXF 实测确认）；Pi 5 的 USB/ETH 也在 right，但位置不同。
- zero2w 三个接口都在同一条长边（front）；没有 right 边接口。

## 五关验收判据（机读 criteria）

| 判据 | 通过条件 |
|---|---|
| `fit` | 板子装得进内腔：每边间隙、板-底盒干涉体积、z 净空（实测几何） |
| `holes` | 实测 4 个安装孔 + 孔距 == 期望（`pitch_x` / `pitch_y`） |
| `snap` | 抬盖测试：自由抬升 → 咬合位移，重叠体积 > 0，**逐边** engaged（`per_side`） |
| `press` | 压合闭合重叠体积 > 0 且就位（`seat_ok`） |
| `audit` | Base / Lid 都是有效实体（valid、solids > 0、体积 > 0） |
| `mesh` | 水密（solid）+ 无自交 / 非法点 / 坏面 |

- 全过 → `ok=true · code=ENCLOSURE_PASS`；`criteria.*.pass` 逐关可读。
- 某关不过 → `ENCLOSURE_FIT_FAILED`（fit / holes / press 失败）/ `SNAP_NOT_ENGAGED`（snap 失败）/
  `ENCLOSURE_AUDIT_FAILED` / `ENCLOSURE_MESH_FAILED` / `ENCLOSURE_FAILED`（构建 / 参数 / 回执解析）。
- 判据未过 → 事务回滚（`rolled_back=true`），文档里不留下本次新建的对象。

## 造型（v2.6.0）

- **接口独立开窗**：每个接口按 `PORT_SIZES` 的真实高度独立开窗（孔底加 `port_clearance` 默认 0.4 mm），
  孔角圆角 `port_fillet`（默认 0.8）、外口 45° 倒角 `port_chamfer`（默认 0.4）。
- **z 带避让**：接口开孔带（`dims.port_band`，实际开孔包络）与卡扣窗口带自动错开，零冲突；
  腔高不够会报 `snap_sides 与接口带冲突` 并建议加大 `cav_z`（`press` 不受此限）。
- **外圆角 / 倒角**：外竖边 `corner_radius`（默认 2.4，自动 ≤ wall，0 = 关）、接缝 `seam_chamfer`（默认 0.5，底盒顶边 + 顶盖底边）、
  底边 / 顶边倒角。
- **卡扣**：默认只保留 2 个，`snap_sides=auto` 选端口最少的对边（并列取 left/right），也可显式给
  `left,right` 等逗号列表；`snap_gap` / `snap_hook` / `snap_lip` / `snap_lead_in` 可调。
- **指槽**：无卡扣边默认切 8 × 1.2 mm 指槽/撬口（跨接缝上下各半）；`finger_notch=false` 关闭，
  `notch_width` / `notch_height` 可调。

## 回执

- `doc` / `closure` / `base` / `lid`（name、volume、faces、solids）/ `dims`（out、cav、port_band、style）/
  `criteria` / `all_pass` / `dry_run` / `rolled_back` / `note`（重复调用时的实际对象名如 `Base001` / `Lid001`）。
- `dims.port_band` 是实际开孔 z 包络（不是名义带）；`dims.style` 带造型参数回读。
- 写入后建议 `fc_audit` + `fc_audit_mesh` 复核；`dry_run=true` 时回执 `reverted: true`，原文档零残留。

## 实测坑

- host 层参数校验（v2.7.0）：数值必须有限为正；ports 形状 / 边界 / 同边重叠；`snap_sides` 合法边名；
  snap 窗口带与接口带冲突 → 全部 `INVALID_ARGS`，不发起 RPC。
- 五个「0 = 关闭」参数允许 0：`corner_radius`、`seam_chamfer`、`port_clearance`、`port_fillet`、`port_chamfer`。
- 相邻接口开窗刚好贴边不算重叠。
- `pilot_dia < standoff_od`，安装孔不越板边。
- 重复调用：已有 `Base` / `Lid` → 新对象 `Base001` / `Lid001`，`note` 写明实际对象名。
- 判据是真实几何探针（fit 实测间隙 / 干涉 / z 净空，holes 实测孔数与孔距，snap 抬盖测试逐边，mesh 纳入自交 / 非法点 / 坏面）。
