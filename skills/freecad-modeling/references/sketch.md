# Sketcher 约束草图（fc_sketch）

> 要画草图（几何 + 约束 + 全约束校验 / 改约束值）时读这份。
> 一个工具带 `action`：`create` / `add` / `set_datum` / `delete_constraint` / `status`。

## 配方：20×30 全约束矩形

```
fc_sketch: doc=flange, action=create, sketch=Rect
fc_sketch: doc=flange, action=add, sketch=Rect, geometry=[{"type":"rect","at":[0,0],"width":20,"height":30}]
   → geometry 4 · DoF 16 · closed true · area 600 · bbox 20×30
fc_sketch: doc=flange, action=add, sketch=Rect, constraints=[
  {"type":"Coincident","a":[0,2],"b":[1,1]},   # 角点：0 终点 ↔ 1 起点
  {"type":"Coincident","a":[1,2],"b":[2,1]},
  {"type":"Coincident","a":[2,2],"b":[3,1]},
  {"type":"Coincident","a":[3,2],"b":[0,1]},
  {"type":"Horizontal","geo":0}, {"type":"Horizontal","geo":2},
  {"type":"Vertical","geo":1}, {"type":"Vertical","geo":3},
  {"type":"Coincident","a":[0,1],"b":[-1,1]},   # 起点固定到原点
  {"type":"DistanceX","geo":0,"pos":2,"value":20},
  {"type":"DistanceY","geo":1,"pos":2,"value":30}
]
   → ✓ 全约束（DoF 0）· solve 0 · constraints 11 · area 600
fc_sketch: doc=flange, action=set_datum, sketch=Rect, index=9, value=40   # DistanceX 20→40
   → area 1200 · bbox 40×30；再改回 20 → area 600
fc_sketch: doc=flange, action=status, sketch=Rect
```

## action

| action | 参数 | 做什么 |
|---|---|---|
| `create` | `sketch`（默认 `Sketch`） | 建 `Sketcher::SketchObject`（重名报错） |
| `add` | `geometry` 和/或 `constraints` | 加几何 / 约束 → solve → 回执 |
| `set_datum` | `index`（0 基索引或约束名）+ `value` | 改约束值 → solve → 回执（`changed: {index, from, to}`） |
| `delete_constraint` | `index` | 删约束 → solve → 回执（`deleted_constraint`） |
| `status` | — | solve + 读 DoF / FullyConstrained / 冲突 / 面积 |

## geometry（JSON 数组，每项 `{type,...}`）

| type | 字段 |
|---|---|
| `line` | `from:[x,y]`, `to:[x,y]` |
| `rect` | `at:[x,y]`, `width`, `height` → 4 条线，顺序 **下→右→上→左**，索引 i..i+3 |
| `circle` | `center:[x,y]`, `radius` |
| `arc` | `center`, `radius`, `start`, `end`（**度**） |
| `point` | `at:[x,y]` |
| `polyline` | `points:[[x,y],...]`, `closed`（默认 true） |

`construction:true` → 构造线；`[x,y]` 可带第三个 z。

## constraints（JSON 数组，每项 `{type, args}` 或命名写法）

- **原样**：`{"type":"Coincident","args":[0,2,1,1]}` — args 就是 `Sketcher.Constraint(type, *args)` 的其余参数。
- **命名糖**：
  - `{"type":"Coincident","a":[0,2],"b":[1,1]}`（a/b = [几何, 点]）
  - `{"type":"Horizontal","geo":0}` / `{"type":"Vertical","geo":0}`
  - `{"type":"DistanceX","geo":0,"pos":2,"value":20}` / `DistanceY`
  - `{"type":"Radius","geo":4,"value":5}` · `{"type":"Equal","geo":0,"geo2":2}` · `{"type":"PointOnObject","geo":0,"pos":1,"geo2":-1}`
  - `Parallel` / `Perpendicular` / `Tangent`：`{geo, geo2}` · `Block`：`{geo}`
- 可选 `name`（如 `"height"`）→ `sk.renameConstraint(idx, name)`，之后可 `set_datum index:"height"`。
- 点位置 pos：**1=起点，2=终点**（圆弧还有 3=圆心）；**-1 是原点**（`{"type":"Coincident","a":[0,1],"b":[-1,1]}` 把点固定到原点）。
- 常用 args：`Coincident [i,2,j,1]`（i 终点 ↔ j 起点）· `Horizontal [i]` · `Vertical [i]` · `DistanceX [0,2,20]`（x 坐标）· `DistanceY [1,2,30]`。

## 回执 / 状态

- `solve`：**不是 DoF**。0 成功 / -1 求解错误 / -2 冗余 / -3 冲突 / -4 过约束 / -5 畸形。
- `dof`：`sk.DoF`；`fully_constrained`：`sk.FullyConstrained`。**全约束 = solve 0 且 DoF 0**。
- `conflicting` / `redundant` / `partially_redundant` / `malformed`：**0 基**索引（已把 FreeCAD 的 1 基 -1，与 constraints 清单对齐）。
- `closed` / `area`（mm²，闭合 wire → `Part.Face(wire).Area` 求和）/ `bbox`（[x,y,z] mm）。
- `geometry` / `constraints` 清单（带 `i` 索引；命名约束带 `name`）。
- 欠约束回执：`⚠ 欠约束（DoF N）· solve 0` → 继续 `add constraints` 直到 DoF 0。
- 过约束回执：`✗ 过约束（solve -4）· DoF -1` + `⚠ conflicting [i,j]` → 用 `delete_constraint index=<i>` 删一条再 `status`。
- 空草图：solve 0 / DoF 0（回执标「空草图」）——不是真的建好了。

## 实测坑（FreeCAD 26.3）

- `sk.Shape` 是 **Wire** 不是 Face → `Shape.Area == 0`；面积用 `Part.Face(wire).Area`。`addGeometry` / `addConstraint` 后要 `doc.recompute()` 才有 Shape。
- **删约束后 DoF 可能是 stale** → 先 `solve()` 再读 `DoF` / `FullyConstrained`。
- `ConflictingConstraints` / `RedundantConstraints` 是 **1 基**（实测：加冲突 DistanceX 后报 [10,12]，实际 0 基 #9/#11；删 #11 恢复 solve 0）。插件回执已转 0 基。
- `setDatum(index, value)` 接受索引或名字；float：线性 mm / 角度 **rad**；也可传带单位字符串 `"30 mm"` / `"45 deg"`。
- `sk.addConstraint(list)` 也收数组；`sk.renameConstraint(i, name)`。
- 加约束前先看 `geometry` 清单的索引（`add` 回执的 `added_geometry` / `added_constraints` 给出新索引）。
