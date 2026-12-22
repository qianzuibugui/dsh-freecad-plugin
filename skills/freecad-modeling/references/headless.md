# 无头通道（fc_headless）：批处理 / CI / 无桌面会话

> GUI 通道不可用（FreeCAD 没开、RDP 断开、会话锁定、CI runner）或要批量跑活时读这份。
> 通道与 GUI **分开**：freecadcmd 独立进程，能力面更窄——**别假装无头能截图 / 选择**。
> 无 GUI、无视口、不占 GUI 线程——批处理 / CI / 无桌面会话可用；与 GUI 通道互不影响。

## 用法

```
# 内联代码（与 script 二选一）
fc_headless: code="import FreeCAD as App, Part
b = Part.makeBox(10, 10, 10)
fc_hl_emit({'ok': True, 'result': {'volume': b.Volume}})"

# 脚本文件 + 既有文档（批处理改文件的标准入口）
fc_headless: script="D:\\jobs\\batch-export.py", doc="D:\\parts\\flange.FCStd", timeout=600
```

- `code` / `script` 互斥，至少一个；`script` 是 .py 绝对路径（读入走同一 harness）。
- `doc` 可选 .FCStd 绝对路径：freecadcmd **先打开文档再跑脚本**（文件参数在脚本参数之前）。
- `timeout` 秒，默认 300，上限 1800；到点 kill 进程（独立进程，不影响用户 GUI）。
- 独立进程 → 可并行（isConcurrencySafe=true）。每次作业都是干净的 freecadcmd 进程（无跨调用状态）。

## 协议：只认 FC_HL_JSON 标记

harness（`lib/headless.js` 生成）把用户脚本包成：

```python
import sys, json, traceback, base64
sys.stdout.reconfigure(encoding="utf-8", errors="replace")   # freecadcmd 默认 gbk！
def fc_hl_emit(obj):                                          # 用户脚本调这个回结构化结果
    print("FC_HL_JSON" + json.dumps(obj, ensure_ascii=True, default=str))
USER_SOURCE = base64.b64decode("…").decode("utf-8")           # base64 内嵌，零转义问题
try:
    exec(compile(USER_SOURCE, "<fc_headless code>", "exec"), _NS)
except BaseException:
    fc_hl_emit({"ok": False, "error": traceback.format_exc(limit=10)})
```

传输侧按行扫描 stdout，取**最后一个** `FC_HL_JSON` 标记解析 JSON。回执信封：

| 情形 | ok / code | 说明 |
|---|---|---|
| 传输成功 + 脚本 `ok:true` | `OK` | `result` 是脚本 emit 的 JSON |
| 传输成功 + 脚本异常 / `ok:false` | `SCRIPT_FAILED` | error 带 traceback（harness 兜底） |
| freecadcmd 没找到 | `HEADLESS_CHANNEL` | 修法：设 config.freecadCmdExe（或 FC_FREECAD_CMD / freecadExe 同目录推导 / 安装目录扫描） |
| 进程超时 | `HEADLESS_TIMEOUT` | 已 kill；查死循环 / 超大布尔，或调大 timeout |
| 无标记（脚本崩溃在 harness 前 / sys.exit） | `HEADLESS_NO_RESULT` | 回执带 stdout / stderr 尾部 |

## freecadcmd 探针结论（FreeCAD 26.3，2026-12-21 实测）

改无头相关代码前必读——都是真踩出来的：

- **stdout 默认 gbk**（中文 Windows）；`PYTHONIOENCODING` 环境变量对它**无效**（实测 encoding 仍是 gbk）。
  harness 必须脚本内 `sys.stdout.reconfigure(encoding="utf-8")`；标记一律 `ensure_ascii=True`（纯 ASCII，与编码彻底解耦）。
- **未捕获异常 exit code 仍是 0**——失败检测不能靠 exit code，只认结果标记。
- **用户源码 base64 内嵌**：⚠ 不能用「JSON 字符串字面量 + json.loads」——Python 解析字面量时会把
  `\n` 还原成真换行，json.loads 拿到裸源码直接报 `Expecting value`。base64 纯 ASCII、任意 UTF-8 往返安全。
- **`freecadcmd doc.FCStd script.py`**：文件参数先开文档再跑脚本；**文档名 = 文件名干**
  （`flange.FCStd` → `App.getDocument("flange")`），不是文件内部 Name。
- **ViewObject 恒为 None**：截图 / 选择 / ShapeColor 等 GUI-only 能力不可用（ShapeColor 直接
  `AttributeError: 'Part.Feature' object has no attribute 'ShapeColor'`）。`import FreeCADGui` 能过但不可用。
- **glb 导出不可用**：ImportGui 报 `Cannot load Gui module in console application`。要 glb 走 GUI 通道 fc_export。
- **stl / 3mf 是网格格式**：`Part.export` 报 `File format not supported`——必须走
  `MeshPart.meshFromShape(LinearDeflection, AngularDeflection)` + `Mesh.Mesh().write()`（stl）/
  `Mesh.export()`（3mf），与 GUI 通道 fc_export 的网格路径一致。
- **无头可用**（体积断言与解析值一致）：Part 布尔 / Sketcher solve / PartDesign 全套
  （Body 的 Origin + XY_Plane + Z_Axis 都在，pad / pocket / PolarPattern 正常计算）/ Spreadsheet
  （公式 + 中文）/ Assembly（JointObject + 求解器真的挪零件，Fixed 关节 JCS 重合语义成立）/
  事务 openTransaction / abortTransaction / 存盘重开 / step·brep·iges 导出回读。
- **不经 addon**：不受 access_policy / restricted_mode 限制——写权限自己负责。

## 批量配方（一次 spawn 跑一批，别一文件一进程）

freecadcmd 每次冷启动 ~1–2s。批处理把一批活打包进**一个脚本**一次跑完：

```python
# batch-export.py —— 批量导出：一个进程跑完所有文件
import FreeCAD as App, Part, os, json

INPUT_DIR = r"D:\parts"          # 作业参数也可以由外层脚本写死 / 读 env
FORMATS = ["step", "stl"]
results = []
for name in sorted(os.listdir(INPUT_DIR)):
    if not name.lower().endswith(".fcstd"):
        continue
    doc = App.openDocument(os.path.join(INPUT_DIR, name))
    stem = name[:-6]
    for fmt in FORMATS:
        out = os.path.join(INPUT_DIR, stem + "." + fmt)
        if fmt == "stl":
            import Mesh, MeshPart
            m = Mesh.Mesh()
            for o in doc.Objects:
                if hasattr(o, "Shape") and o.Shape and not o.Shape.isNull():
                    m.addMesh(MeshPart.meshFromShape(Shape=o.Shape,
                        LinearDeflection=0.1, AngularDeflection=0.5, Relative=False))
            m.write(out)
        else:
            Part.export([o for o in doc.Objects if hasattr(o, "Shape")], out)
        results.append({"file": name, "fmt": fmt, "out": out,
                        "bytes": os.path.getsize(out)})
    App.closeDocument(doc.Name)
fc_hl_emit({"ok": True, "result": {"count": len(results), "items": results}})
```

调用：`fc_headless: script="…\\batch-export.py", timeout=900`。

## SOP

1. **活小、要交互、要看视口** → GUI 通道（fc_rt_do / fc_rt_see）。
2. **批量 / 定时 / CI / 无桌面会话** → fc_headless：先想清楚输入（doc 参数 or 脚本内 listdir）、
   输出（文件落盘 + fc_hl_emit 汇总）、失败语义（单文件失败别炸整批——try/except 逐文件收集）。
3. **脚本异常** → 回执 `SCRIPT_FAILED` 带 traceback，按栈修脚本重跑（进程是干净的，无残留状态）。
4. **HEADLESS_CHANNEL** → freecadcmd 没找到：确认 FreeCAD 安装，或设 config.freecadCmdExe；fc_health 的 headless 行看探测结果。
5. **验收** → 数值断言优先（体积 / 包围盒 / solve 码 / 文件 bytes + md5）；无头没有视觉反馈环，这是它的确定性优点也是它的限制。
