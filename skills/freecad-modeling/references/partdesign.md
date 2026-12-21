# PartDesign 特征树（fc_partdesign）

> 要草图驱动的实体建模（Pad / Pocket / Fillet / Chamfer / Pattern）时读这份。
> 一个工具带 `action`：`create_body` / `add_feature` / `status`。失败自动事务回滚（无残留）。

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

## 回执 / 状态

- `valid` / `solids` / `volume`（mm³）/ `area`（mm²）/ `bbox`（[x,y,z] mm）/ `tip`（最后特征）/ `group`（特征链）。
- `feature` / `feature_type`（本次加的特征名 + TypeId）。
- `created`（create_body 时）。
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
