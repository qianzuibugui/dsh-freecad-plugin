# Spreadsheet 参数表（fc_spreadsheet）

> 要改一张表驱动整个模型（数据驱动参数化）时读这份。
> 一个工具带 `action`：`create` / `set` / `status` / `bind` / `unbind`。

## 配方：改一张表驱动 Box 尺寸

```
fc_spreadsheet: doc=flange, action=create, sheet=Params
fc_spreadsheet: doc=flange, action=set, sheet=Params, cells=[
  {"cell":"A1","value":"20","alias":"width"},
  {"cell":"B1","value":"30","alias":"depth"},
  {"cell":"C1","value":"40","alias":"height"}
]
   → ✓ cells 3 · range A1..C1 · state Up-to-date
fc_spreadsheet: doc=flange, action=bind, sheet=Params, object=Box, property=Length, alias=width
   → ✓ bind Box.Length ← Params.width = 20
fc_spreadsheet: doc=flange, action=bind, sheet=Params, object=Box, property=Width, expression="Params.depth"
fc_spreadsheet: doc=flange, action=bind, sheet=Params, object=Box, property=Height, expression="Params.height"
fc_spreadsheet: doc=flange, action=set, sheet=Params, cells=[{"cell":"A1","value":"50"}]   # 改 width
   → recompute 后 Box 体积 = 50×30×40
fc_spreadsheet: doc=flange, action=status, sheet=Params
fc_spreadsheet: doc=flange, action=unbind, sheet=Params, object=Box, property=Length
```

## action

| action | 参数 | 做什么 |
|---|---|---|
| `create` | `sheet`（默认 `Spreadsheet`） | 建 `Spreadsheet::Sheet`（重名报错） |
| `set` | `cells`（必填） | 写单元格：`{cell, value, alias?}`；`value` 以 `=` 开头 = 公式 |
| `status` | — | recompute + 读回每格 contents/value/alias、used_range、state、errors、引用清单 |
| `bind` | `object` + `property` +（`expression` 或 `alias`） | 把对象属性绑到表达式 |
| `unbind` | `object` + `property` | clearExpression（解绑，属性回到手动值） |

## cells 写法

- `{"cell":"A1","value":"20","alias":"width"}` —— 值 + 别名。
- `{"cell":"B1","value":"=width*depth"}` —— **公式**（`value` 以 `=` 开头）；可引用同表 alias。
- `value` 是数字/字符串/布尔都行（布尔 → "1"/"0"）；`null` → 清空。
- `alias` 可选；给了就 `setAlias(cell, alias)`，之后可在公式 / 表达式里用 `<sheet>.<alias>`。

## bind / unbind

- `bind`：`object` + `property` + `expression`（如 `"Params.width"` 或 `"Params.width * 2"`）；**或只给 `alias`** → 自动 `"<sheet>.<alias>"`。
- `unbind`：`object` + `property` → `clearExpression`，属性回到当前手动值。
- 绑定后改单元格 → `doc.recompute()` → 对象属性跟着变（数据驱动）。

## 回执 / 状态

- 每格：`contents`（公式原文，如 `=width * depth`）/ `value`（求值结果，数字或字符串）/ `alias`（可选）。
- `used_range`：`["A1","C1"]` 边界范围。
- `state`：`Up-to-date` 正常；含 `Invalid` = 表达式或公式出错。
- `errors`：`ERR:` 单元格列表（公式引用了不存在的 alias 等）。
- `expressions`：哪些对象属性引用了本表（`{object, property, expression}`）。
- `set` 回执带 `set_cells`（本次写了哪些格）。

## 实测坑（FreeCAD 26.3）

- `sheet.set(cell, value)` / `sheet.get(cell)`（求值）/ `sheet.getContents(cell)`（公式原文）/ `sheet.setAlias` / `sheet.getAlias`。
- `obj.setExpression(prop, "Sheet.alias")` 绑定；`obj.clearExpression(prop)` 解绑。`float(Quantity)` 可用。
- **坏表达式**：对象 `State = ['Touched','Invalid']`、保留旧值；清掉坏单元格恢复 `Up-to-date`。`doc.recompute()` 返回 1（重算了东西）vs 0（没东西）—— **不是错误标志**。
- 公式引用不存在的 alias → `sheet.get()` 返回 `"ERR: Property 'x' not found in 'Sheet'"`，`state` 含 `Invalid`。
- `getUsedCells()` 列所有非空格；`getUsedRange()` 给边界范围。
- 多个 Spreadsheet::Sheet 时 `sheet` 名必填（否则回执提示）。
