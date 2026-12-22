# 原生装配 Assembly（fc_assembly）—— 关节约束 + 求解 + 驱动

FreeCAD 自带 Assembly 工作台（Ondsel 求解器）的薄封装。把「建装配体 → 加零件 → 加关节 → solve → 驱动」
从每次手写 `JointObject` 内部 API 变成几条工具调用。**显式 JCS**：关节的坐标系由你在零件局部坐标里给
（point + Z 轴方向），不依赖 UI 拾取面 / 顶点。

> 适用：机构演示（曲柄滑块 / 四连杆）、装配干涉核对、配合位形验证、运动学驱动。
> 不适用（v2.2.0 未封装，用 `fc_rt_do` 兜底）：Gears / Belt / RackPinion / Screw 耦合关节、Simulation 时间轴、动力学。

---

## 一句话流程

```
fc_assembly action=create  doc_name=doc assembly=Assembly
fc_assembly action=add_part doc_name=doc source=Crank        # 把已有对象移进装配
fc_assembly action=ground   doc_name=doc part1=Base           # 固定件（必须有）
fc_assembly action=add_joint doc_name=doc joint=J1 type=Revolute part1=Base part2=Crank \
    point1=[50,50,14] point2=[10,8,4]                        # JCS 原点（各自零件局部坐标）
fc_assembly action=solve    doc_name=doc                     # → solve 返回码 + 零件位姿
fc_assembly action=drive    doc_name=doc joint=J1 value=60   # Revolute：角度 deg；Slider：距离 mm
fc_assembly action=status   doc_name=doc                     # 零件 + 关节清单
```

零件先按装配位形摆好（Placement 给对），再加关节 → `solve()` 应保持不动（或微调）。
`drive` 之后 `status` 里会显示 `driven(Revolute→Fixed, value=60°)`。

---

## action 一览

| action | 必填 | 做什么 |
|---|---|---|
| `create` | — | 新建 `Assembly::AssemblyObject` + `JointGroup`（`assembly` 默认 `Assembly`，`joints` 默认 `Joints`）。已存在则复用（`created:false`） |
| `add_part` | `source` | 把已有对象加进装配。默认**移入**（`asm.addObject`）；`link=true` → 建 `App::Link`（`part` 给链接名，默认 `Link_<source>`，可多实例）。`placement={"position":[x,y,z],"axis":[x,y,z],"angle":deg}` 可同时设位姿 |
| `ground` | `part1` | 建 GroundedJoint 固定零件（`joint` 给 Ground 对象名，默认 `Ground_<part>`）。**没有 ground → solve 返回 0 但机构不动** |
| `add_joint` | `joint` `type` `part1` `part2` | 建关节。`point1/point2` = JCS 原点（各自零件局部坐标，默认 `[0,0,0]`）；`axis1/axis2` = JCS 的 **Z 轴**（转轴 / 滑动轴，局部方向，默认 `[0,0,1]`）；`x_axis1/x_axis2` = JCS 的 X 方向（定 roll，Fixed 用）；`ref1/ref2` = 子元素锚点（默认 `Face1`）；`value` = Distance(mm)/Angle(deg) 的值；`suppressed=true` 建后即抑制 |
| `solve` | — | 重算 + `assembly.solve()` → 返回码 |
| `status` | — | 只读：零件（pos / yaw / grounded / connected / volume）+ 关节（type / refs / suppressed / driven / value） |
| `drive` | `joint` `value` | 驱动 Revolute（角度 deg）或 Slider（距离 mm）→ 临时改 Fixed + 改 JCS → solve；可反复 drive（绝对值） |
| `release` | `joint` | 还原被 drive 的关节（原类型 + 原 Placement）→ solve |
| `suppress` | `joint` | `suppressed=true/false` → solve |
| `delete` | `joint` | 删关节（包事务）→ solve |
| `explode` | `moves` | `moves=[{"part":"Crank","offset":[0,0,20]}, ...]`：先 Suppress 全部关节，再挪零件（爆炸图） |
| `resume` | — | 取消全部 Suppressed → solve（explode 之后拉回装配位） |

`timeout`（秒，默认 300、上限 1800）：GUI 线程预算，大装配 / 闭环多关节可放宽。
`dry_run=true`：在文档临时副本（`saveCopy` + `FreeCAD.open`）上执行并回滚，原文档不动；回执带 `dry_run: true · 已回滚`。

### 关节类型（v2.2.0 支持的 9 种）

`Fixed` · `Revolute` · `Cylindrical` · `Slider` · `Ball` · `Distance` · `Parallel` · `Perpendicular` · `Angle`

`Gears` / `Belt` / `RackPinion` / `Screw` 不在白名单内（直接报「不支持的关节类型」）——它们需要额外的
radius / pitch 参数，用 `fc_rt_do` 手写 JointObject 兜底。

- **求解器边界（FreeCAD 26.3 实测）**：`Parallel` 为 **experimental**——强制力依赖初始位形：两 JCS 恰垂直且共轴时 `solve` 返回 0 但不挪零件（请用一般初始位形如 45°，或改用 Fixed / Revolute）；`Perpendicular` 不能处理两 JCS 平行的初始位形（JointObject.preventParallel 的限制）。

---

## 关节坐标（JCS）怎么给

`point` / `axis` / `x_axis` 都是**被引用零件自身的局部坐标**（不是全局）。

- 铰点 / 滑块销：`point1` 给 part1 局部坐标，`point2` 给 part2 局部坐标；两边的**全局** JCS 原点在装配位形下应重合。
- 转轴 / 滑动轴：`axis1`、`axis2` 是各自 JCS 的 **Z 轴**（局部方向）。两边方向要对齐（同向）。
  - 全局 Z 转轴 → `axis=[0,0,1]`（默认）。
  - 沿全局 +X 滑动 → JCS 的 Z 要指向 +X：`axis=[1,0,0]`（封装内部会用最短弧把 Z 转到该方向）。
- `Fixed` 关节的 roll 也重要：用 `x_axis1/x_axis2` 指定 JCS 的 X 方向（局部）。不给时用最短弧旋转（Z→axis），确定性但 roll 未必合你意。
- 滑块 JCS 的 X 方向 = 滑动方向参考；`axis` 才是滑动轴。

### 示例：曲柄滑块（crank-slider）的 4 个关节

| 关节 | 类型 | part1 → part2 | point1 → point2（局部） | axis |
|---|---|---|---|---|
| J1_BaseCrank | Revolute | Base → Crank | (50,50,14) → (10,8,4) | 默认 Z |
| J2_CrankRod | Revolute | Crank → Rod | (60,8,4) → (0,6,−4) | 默认 Z |
| J3_RodSlider | Revolute | Rod → Slider | (120,6,−4) → (20,15,4) | 默认 Z |
| J4_SliderBase | Slider | Slider → Base | (20,15,4) → (210.668,50,14) | 两边都用 `[1,0,0]`（Z→全局 +X） |

> 注意 J4 是 `part1=Slider`（运动件）→ 驱动值符号与 side 有关（见下）。

---

## drive 的语义

- `Revolute`：`value` = 相对角度（deg）。0 = 两个 JCS 坐标系对齐（frames coincide）。
- `Slider`：`value` = 沿 JCS 的 Z 轴、从 JCS1 原点到 JCS2 原点的**有符号距离**（mm）。
- 内部实现：把该关节临时改 `Fixed`，再把运动侧（非 grounded 的那一侧）的 JCS Placement 转 / 移，
  再把运动件直接放到「满足该 Fixed 关节」的位形 → `solve()` 让闭环里其余关节跟上。
- 驱动侧 = **非 grounded** 的那一侧（自动判断；两侧都 grounded 或都未 grounded 会报错）。
  所以先 `ground` 一个零件是必须的。
- 反复 `drive` 用**绝对值**（不是增量）。`release` 还原到 drive 之前（原类型 + 原 Placement）。
- 驱动后回执带 `achieved`（实测相对值）。`achieved ≠ value` → `ok=false · code=ASSEMBLY_DRIVE_FAILED`。
- **角度按模 360 比较**（v2.2.1）：FreeCAD 的 `getYawPitchRoll()` 把 yaw 折到 (−180, 180]，
  drive 195° 读回来是 −165°。`_asm_err()` 取最短角差，`achieved` 报成与目标等价的角（195° 报 195，不报 −165）；
  Slider 的 mm 仍是线性差。整圈旋转可以直接 drive 0 → 15 → … → 360。

### 实测数值（曲柄滑块：θ → 滑块销 x）

| θ (deg) | Rod yaw (deg) | 滑块销 x (mm) |
|---|---|---|
| 0 | 0 | 220.0 |
| 30 | −12.0247 | 210.6682 |
| 60 | −21.152 | 186.9151 |
| 90 | −24.6243 | 159.0871 |

解析式：`x = 50 + 50cosθ + √(120² − (50sinθ)²)`。驱动 J1 到 60 后 `Slider.pos.x = 166.9151`
（销 x = pos.x + 20 = 186.9151）。

---

## solve 返回码

| 码 | 含义 |
|---|---|
| 0 | 成功 |
| −1 | 求解器错误 |
| −2 | 冗余约束 |
| −3 | 约束冲突 |
| −4 | 过约束 |
| −5 | 约束畸形 |
| −6 | 没有固定件（没有 grounded 零件） |

非 0 → `ok=false · code=ASSEMBLY_SOLVE_FAILED`（`error.details.solve` 带码）。
`ok=true` 但 `⚠ 没有 grounded 零件` → 机构不会动，先 `ground`。

---

## 实测坑（FreeCAD 26.3 / Ondsel 求解器）

1. **`JointObject.Joint(j, index)` 用索引**，不是字符串；封装已用 `JointObject.JointTypes.index(type)`。
2. **必须 `Detach1 = Detach2 = True` + 显式 `Placement1/Placement2`**。否则求解器会用面引用重算 JCS，
   你的 point / axis 会被覆盖。
3. **`Reference1/Reference2` 不能是空子元素**：`(obj, [])` 时求解器会忽略该关节（solve 返回 0 但什么也不动）。
   封装默认取 `Face1` 作锚点。Detach 下引用只作锚点，**面的选择不影响几何**（已实测 face 交换结果一致）。
4. **没有 grounded 零件**：`getGroundedParts()` 只认 Placement 只读的零件（GroundedJoint 做的事）；
   Origin 永远算 ground → `solve()` 返回 0 但机构不动。先 `ground`。
5. **重开文档后关节 Invalid**（FreeCAD 26.3 实测）：保存 / 重开（`fc_reload_document` 或重开文件）后，
   关节的 `ViewObject.Proxy` 会变成 `int(1)` → `joint.execute → redrawJointPlacements` 抛
   `'int' object has no attribute 'redrawJointPlacements'` → 关节 Invalid 被 `getJoints()` 过滤 →
   **solve 返回 0 但零件不动**。`fc_assembly` 每次 solve / drive / add_joint 前会 `_asm_heal()`：
   把坏掉的 `ViewObject.Proxy` 置 `None`（关节标记不再显示，不影响求解）→ 回执带 `healed: [...]`。
6. **只改关节 Placement 再 solve 可能不动**：Newton 首步收敛（`isConvergedToNumericalLimit` 的
   `dxNormIterNoOld` 取的是同一个索引，退化）。`drive` 因此会**把运动件直接放到满足 Fixed 关节的位形**
   `G_other × driven_plc⁻¹` 再 solve；仍不达标时给运动件 5° / 1mm 的小扰动再解一次（回执 `nudged: true`）。
7. **Revolute 的绕轴角度是自由 DOF**：直接改零件 Placement / 手动旋转再 solve，求解器可能收敛到
   **另一个**角度（甚至翻转）——所以驱动必须走 `drive`（固定该 DOF 为目标值）。
8. **空子元素 / 相同零件**：`part1 == part2` 的关节会被忽略或报错；给两个不同零件。
9. **改完脚本要重新 exec**（`exec(compile(open(p).read(), p, "exec"), globals())`），否则跑的是旧函数（手写脚本时）。
10. **重开文档名 = 文件名干**：`App.openDocument(path)` / `fc_reload_document` 后 doc 名可能变成 `crank_slider`
    （不是 `CrankSlider`）；后续调用一律用回执里的实际文档名。
11. **GroundedJoint 对象没有 `Suppressed`**（只有 JointObject 有）→ 遍历关节别假设都有。
12. **`explode` 必须先 Suppress 关节**，否则 `doc.recompute()` 的自动 solve 会把零件拉回去；`explode` 封装已做，
    之后用 `resume` 恢复。
13. **消隐 / 显示**：`detach` + 显式 JCS 的关节不会显示 JCS 标记（正常）；用 `fc_rt_see` 看几何即可。
14. **`-0`**：求解后的 Placement 可能带 `-0` → 出口消毒门会记一条 fix（正常，不影响数值）。

---

## 验收建议

```
fc_assembly action=solve   doc_name=doc                # solve 0
fc_audit                                                # 全部 solid-ok
fc_measure action=interference doc_name=doc objects=["Base","Crank","Rod","Slider"] tolerance=0.001
                                                        # 期望 0 干涉（接触面最小距离 0）
fc_export format=step doc_name=doc ...                  # 回读 valid / solids / volume 一致
```

- 干涉检查用 `tolerance=0.001` mm³ 之类；关节处接触 = min_distance 0 但不重叠。
- 爆炸图：`explode` → `fc_rt_see` 截图 → `resume` 回装配位。
- 曲柄滑块回归：`drive J1 60` → Crank yaw 60°、Rod yaw −21.152°、滑块销 x 186.9151（解析式对得上）。

---

## 与 fc_rt_do 的关系

`fc_assembly` 是薄封装：底层仍是 `Assembly::AssemblyObject` + `JointObject`（Python proxy）。
封装没覆盖的（耦合关节、Simulation、`exportAsASMT`）照旧用 `fc_rt_do` 写 Python 兜底；
本文「实测坑」同样是手写脚本时的避坑清单。
