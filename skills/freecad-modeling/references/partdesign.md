# PartDesign 特征树（fc_partdesign）

> 要草图驱动的实体建模（Pad / Pocket / Fillet / Chamfer / Pattern）或内置参数化模板（法兰盘 / L 形支架）时读这份。
> 一个工具带 `action`：`create_body` / `add_feature` / `template` / `status`。失败自动事务回滚（无残留）。

## 配方：20×30×10 板 + 通孔 + 圆角

```
fc_partdesign: doc=flange, action=create_body, body=Body
   → ✓ 空 Body（正常）：加第一个特征后才有实体
# 草图用 fc_sketch 或 fc_rt_do 建（profile 必须是 Sketcher::SketchObject）
fc_partdesign: doc=flange, action=add_feature, body=Body, feature=pad, profile=Rect, length=10
   → ✓ valid true · solids 1 · volume 6000 mm³ · feature Pad
fc_partdesign: doc=flange, action=add_feature, body=Body, feature=pocket, profile=Hole, type=ThroughAll, reversed=true
   → ✓ volume ≈ 5214.6（6000 − π·5²·10）
fc_partdesign: doc=flange, action=add_feature, body=Body, feature=fillet, radius=2
   → ✓ volume 变小（圆角削掉边角）· 仍 valid
fc_partdesign: doc=flange, action=status, body=Body
```

## action

| action | 参数 | 做什么 |
|---|---|---|
| `create_body` | `body`（默认 `Body`） | 建 `PartDesign::Body`（重名报错） |
| `add_feature` | `feature` + 各特征参数 | 建特征 + 挂到 Body + recompute → 回执 |
| `template` | `template`（`flange` / `bracket`）+ 模板尺寸参数 | 建 Body + 模板特征链 + recompute → 回执；`dry_run=true` 同样可用 |
| `status` | — | recompute + 读 valid / solids / volume / area / bbox / tip / group |

## feature 参数

| feature | 必填 | 可选 |
|---|---|---|
| `pad` | `profile`（草图）+ `length`（mm） | `reversed` / `midplane` |
| `pocket` | `profile` + `type`（Length 默认 / ThroughAll / UpToFace / UpToFirst）+ `length`（type=Length 时） | `reversed` / `midplane` |
| `fillet` | `radius`（mm） | `base`（`[特征名, [边名…]]`；不给 = UseAllEdges） |
| `chamfer` | `size`（mm） | `angle`（度）/ `base`（同 fillet） |
| `pattern` | `originals`（`[特征名…]`）+（linear）`spacing`（相邻副本间距 mm）/（polar）`angle`（总角度 deg，默认 360，范围 (0, 360]） | `pattern_kind`（`linear` 默认 / `polar`）/ `occurrences`（默认 2）/ `direction`（轴对象名；linear 默认 Body X 轴，polar 默认 Body Z 轴）/ `reversed` |

- `profile` 必须是 `Sketcher::SketchObject`（用 `fc_sketch` 建，或 `fc_rt_do` 里 `addObject` + `addGeometry` + 约束）。
- `base` 的边名在**上一个特征**的 Shape 上（`Edge1` / `Edge3` …，0 基还是 1 基看 FreeCAD 的边命名——PartDesign 用 `Edge1` 起）。
- `direction` 不给 → linear 用 Body 的 X 轴、polar 用 Body 的 Z 轴（`body.Origin.OriginFeatures` 里 Role=`X_Axis` / `Z_Axis`）。
- **法兰螺栓孔**（v2.8.0 起走工具层）：`feature=pattern` + `pattern_kind=polar` + `originals=[螺栓孔 pocket]` + `angle=360` + `occurrences=4`——不再需要 `fc_rt_do` 裸写 PolarPattern。

## 模板（v2.12.0：action=template）

不建草图，直接生成一个完整的 `PartDesign::Body` + 原生特征链（可继续 `add_feature` / 手工编辑）。
`body` 可选（默认 `Flange` / `Bracket`）；`dry_run=true` 在临时副本执行后回滚。

### flange（法兰盘）

参数与默认值：

| 参数 | 默认 | 约束 |
|---|---|---|
| `outer_dia` | 80 | > 0 |
| `inner_dia` | 0 | 0 ≤ inner_dia < outer_dia（0 = 无中心孔） |
| `thickness` | 10 | > 0 |
| `bolt_count` | 0 | 0–64 的整数（0 = 无螺栓孔，1 = 单孔） |
| `bolt_circle_dia` | 0 | bolt_count > 0 时必须 > 0；且 bolt_circle_dia + bolt_dia < outer_dia |
| `bolt_dia` | 0 | bolt_count > 0 时必须 > 0；inner_dia > 0 时还需 bolt_circle_dia − bolt_dia > inner_dia |

特征链：`FlangeDisk`（`PartDesign::AdditiveCylinder`，半径 outer_dia/2、高 thickness）→ 可选 `FlangeBore`
（`SubtractiveCylinder`，半径 inner_dia/2，z 从 −1 起、高 thickness+2，贯穿）→ 可选 `FlangeBoltHole`
（`SubtractiveCylinder`，位置 (bolt_circle_dia/2, 0, −1)，半径 bolt_dia/2、高 thickness+2）→
当 `bolt_count ≥ 2` 时 `FlangeBoltPattern`（`PolarPattern`，Z 轴，Angle=360，Occurrences=bolt_count）。

体积（mm³，贯穿孔都在实体内的前提下）：

```
V = π/4 · thickness · (outer_dia² − inner_dia² − bolt_count · bolt_dia²)
```

例：`fc_partdesign action=template template=flange outer_dia=80 inner_dia=30 thickness=10 bolt_count=4 bolt_circle_dia=60 bolt_dia=8`
→ 4 个特征（FlangeDisk / FlangeBore / FlangeBoltHole / FlangeBoltPattern），valid true、solids 1、体积 **41186.28 mm³**。
默认值（无孔实心圆盘 Ø80×10）体积 = π/4·80²·10 ≈ 50265.48 mm³。

### bracket（L 形支架）

参数与默认值：

| 参数 | 默认 | 约束 |
|---|---|---|
| `length` | 60 | > 0（X 向长度） |
| `width` | 40 | > 0（Y 向进深） |
| `height` | 40 | > 0；必须 > thickness（立壁高 = height − thickness） |
| `thickness` | 6 | > 0；必须 < width（立壁要落在底板上） |
| `hole_count` | 2 | 0–8 的整数（0 = 无安装孔） |
| `hole_dia` | 6 | hole_count > 0 时必须 > 0；须 < width − 2×thickness；且 length/(hole_count+1) > hole_dia |

特征链：`BracketBase`（`AdditiveBox`，原点，Length=length、Width=width、Height=thickness）→
`BracketWall`（`AdditiveBox`，位置 (0, 0, thickness)，Length=length、Width=thickness、Height=height−thickness）→
`hole_count` 个 `BracketHole`（`SubtractiveCylinder`，位置 (x, width/2, −1)，半径 hole_dia/2、高 thickness+2，
其中 x = length·(i+1)/(hole_count+1)，i = 0…hole_count−1，沿 X 均布）。

体积（mm³）：

```
V = length·width·thickness + length·thickness·(height − thickness) − hole_count·π/4·hole_dia²·thickness
  = length·thickness·(width + height − thickness) − hole_count·π/4·hole_dia²·thickness
```

默认值 → `BracketBase` / `BracketWall` / 2×`BracketHole`，valid true、solids 1、体积 **26300.708 mm³**。

### 校验与回滚

- 非法参数在 **host 层**就返回 `INVALID_ARGS`（不发起 RPC）：模板名不认识、非数字 / 非正数、整数越界、孔位关系不满足等。
- 脚本端再校验一遍（防御绕过 host 的直调）；生成过程包在 `openTransaction` / `commitTransaction` 里，
  任何异常或结果 `valid != true` / `solids == 0` 都 `abortTransaction` 回滚，不留半成品 Body。
- 回执在普通状态字段之外带 `template`（`flange` / `bracket`）、`params`（实际生效参数）与 `created: true`。

## 回执 / 状态

- `valid` / `solids` / `volume`（mm³）/ `area`（mm²）/ `bbox`（[x,y,z] mm）/ `tip`（最后特征）/ `group`（特征链）。
- `feature` / `feature_type`（本次加的特征名 + TypeId）。
- `created`（create_body 时）。
- `template` / `params` / `created`（action=template 时；`formatPartDesignStatus` 会多显示一行 `template <name> · params <JSON>`）。
- **空 Body**：`valid false` + `empty true` + 提示「加 pad / pocket 后才有实体」——不是错误。
- **失败**：`✗ <原因>`，且**已自动回滚**（openTransaction → abortTransaction，无残留对象、体积 / tip 不变）。

## 实测坑（FreeCAD 26.3）

- **Pocket 方向**：XY（底面）草图 + 材料在上方 → 要 `reversed=true` 才切进材料；`ThroughAll` 不反转会切空气（体积不变）或切穿。
- **Fillet / Chamfer**：`base` 不给 = `UseAllEdges=True`（所有边倒角 / 倒角）；给 `base` 只倒指定边。边名在上一特征的 Shape 上。
- **LinearPattern**：阵列副本落在实体外时是 **no-op**（valid、体积不变）——预期，不是 bug。要切出第二个孔，`spacing` 要让副本落在材料内。
  工具用 `Mode="Spacing"` + `Spacings=[spacing]*(occurrences-1)` 实现「相邻副本间距」；FreeCAD 默认 `Mode="Extent"` 时 `Length` 是总跨度，不是间距。
- **PolarPattern**（v2.8.0，`pattern_kind=polar`）：`Mode="Extent"` + `Angle`（总角度）+ `Occurrences`。
  FreeCAD 26.3 实测角度语义：**Angle=360 时按 Occurrences 均布**（避免首尾重叠；360°/4 → 0°/90°/180°/270°），
  **部分角度按 Angle/(Occurrences-1) 含两端点**（90°/3 → 0°/45°/90°）。轴用 `Axis=(轴对象, [""])`（与 LinearPattern 的 `Direction` 同形式）。
  孔阵列的副本落在实体外同样是 no-op（valid、体积不变）。
- **空 Body** 的 `Shape.isNull()` 为 True；**空 Shape 的 BoundBox 是 ±Infinity** → 回执折成 `null`（JSON 不接受 Infinity）。
- **事务回滚**：前置检查失败（profile 不存在 / 参数缺）在开事务**之前**抛；特征计算失败（State 含 Invalid）在事务内 `abortTransaction()`。
- **宿主把 `json` 型数组参数（`originals` / `base`）传成 JSON 字符串** → `index.js` 先折成数组再给脚本。
- 特征对象名默认自动（`Pad` / `Pocket` / `Fillet001` …）；重名会报错，可给 `feature_name`。
