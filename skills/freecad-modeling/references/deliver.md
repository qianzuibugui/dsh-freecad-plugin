# 交付包（fc_deliver）

> 体检通过后，用一条命令落盘制造文件 + 可追溯回执时读这份（v2.12.0）。
> `fc_deliver` 是**宿主侧编排**：依次调用既有工具 `fc_audit` → `fc_audit_mesh` → `fc_export`，最后写 manifest；不重写几何 / 体检 / 导出逻辑。

## 一条命令

```
fc_deliver: doc_name=flange, name=flange_bundle, out_dir=D:\exports\flange
   → ✓ 交付包完成: D:\exports\flange\flange_bundle.manifest.json
   → D:\exports\flange\flange_bundle.step + flange_bundle.stl（回读校验）
```

流程（任一步失败即短路，后面的阶段不再执行）：

1. **几何体检**：`fc_audit({doc_name})`，必须 `AUDIT_PASS`（`AUDIT_WARN` / `AUDIT_FAIL` 都中止）。
2. **网格体检**：`fc_audit_mesh`，每个目标必须 `MESH_PASS`。
   - 给了 `objects` → 逐个对象查（`object=<name>`）；
   - 没给 → 对整文档查一次（`object` 省略，由 `fc_audit_mesh` 遍历全部带 Shape 对象）。
3. **导出**：按 `formats` 顺序调用 `fc_export`（`verify=true`，失败如 `EXPORT_VERIFY_FAILED` 即中止）。
4. **写 manifest**：成功 → `status: "delivered"` + `completed_at`；失败 → `status: "failed"` + `failure`，仍落盘。

## 参数

| 参数 | 默认 | 说明 |
|---|---|---|
| `doc_name` | 活动文档 | 文档名；audit / mesh / export 都限定在该文档 |
| `objects` | 全部带 Shape 的对象 | 逗号分隔对象名（如 `Flange, Lid`）；网格逐个查，导出只导这些对象 |
| `out_dir` | config.exportsDir，再退当前目录 | 交付包输出目录（绝对路径或相对当前目录）；不存在会 `mkdir -p` |
| `name` | `deliver` | 文件名基名，只能含合法文件名字符；不能有 `/`、`\`、`:`、`*`、`?`、`"`、`<`、`>`、`|` 或 `..` |
| `formats` | `step,stl` | 逗号分隔，只支持 `step` / `stl`；重复值去重；给 `STL` 也接受（小写化） |
| `linear_deflection` | 0.1 | STL 网格线性偏差（mm），必须 > 0；同时用于网格体检和 STL 导出 |
| `angular_deflection` | 0.5 | STL 网格角度偏差（弧度），必须 > 0；同时用于网格体检和 STL 导出 |
| `timeout` | 300 | **每件导出**的 GUI 线程超时（秒），范围 20–750（两件合计须在宿主预算内） |

输出文件：`<out_dir>/<name>.step`、`<out_dir>/<name>.stl`（按 formats）、`<out_dir>/<name>.manifest.json`。

## 回执

成功：

```json
{
  "ok": true,
  "code": "DELIVER_PASS",
  "manifest": "D:/exports/flange/flange_bundle.manifest.json",
  "report": { "schema": "dsh-freecad-plugin/deliver-manifest@1", "status": "delivered", "...": "..." }
}
```

失败：`ok=false`，`code` 是下面之一，`error.details` 带 `{step, code, object?, format?}`，`manifest` / `report` 仍指失败现场：

| code | 何时 | `failure.details` |
|---|---|---|
| `INVALID_ARGS` | 参数不合法（formats / name / timeout / 精度等） | 无（未创建目录、未发起 RPC） |
| `DELIVER_AUDIT_FAILED` | 几何体检不是 `AUDIT_PASS`，或 audit 调用抛异常 / 回执异常 | `{step:"audit", code}` |
| `DELIVER_MESH_FAILED` | 任一目标网格不是 `MESH_PASS` | `{step:"mesh", object, code}` |
| `DELIVER_EXPORT_FAILED` | 某格式导出或回读校验失败 / 抛异常 | `{step:"export", format, code}` |
| `DELIVER_OUTPUT_FAILED` | 无法创建输出目录 | 无 manifest |
| `DELIVER_MANIFEST_FAILED` | 依赖工具缺失，或导出成功后 manifest 写入失败 | `{step:"setup", tool}` 或见回执文本 |

`error.details` 在统一信封里；manifest 里的 `failure` 是 `{code, text, details}`（文本截到 4000 字符）。
注意：`fc_deliver` 的失败 `code` 是 `DELIVER_*`，而各阶段原始回执码（`AUDIT_FAIL` / `MESH_FAIL` / `EXPORT_VERIFY_FAILED` / `TOOL_INTERNAL_ERROR` 等）保留在 `details.code`、manifest 的对应阶段条目和回执文本里。

## manifest schema（`dsh-freecad-plugin/deliver-manifest@1`）

`<name>.manifest.json` 是 2 空格缩进的 UTF-8 JSON，主要字段：

| 字段 | 说明 |
|---|---|
| `schema` | 固定 `dsh-freecad-plugin/deliver-manifest@1` |
| `tool` | 固定 `fc_deliver` |
| `version` | 插件版本（如 `2.12.0`） |
| `generated_at` | 开始时间，ISO 8601 |
| `completed_at` | 成功时写入；失败时没有 |
| `doc` | 传入的 `doc_name`（未给为 `null`） |
| `objects` | 传入的对象名数组（未给为 `[]`） |
| `out_dir` | 解析后的绝对输出目录 |
| `manifest` | manifest 自身路径 |
| `status` | `delivered`（成功）/ `failed`（任一阶段失败）；运行中短暂为 `running` |
| `audit` | `null`（未跑到）或 `{ok, code, text}` |
| `mesh` | 数组，每项 `{object, ok, code, text}`；未指定 objects 时 `object: null` 表示整文档 |
| `exports` | 数组，每项 `{format, ok, code, path, bytes, md5, verify, text}`；`verify` 是回读校验对象 |
| `failure` | 失败时 `{code, text, details}` |

成功时 `exports[].code` 为 `OK`、`verify.ok` 为 `true`、`bytes > 0`、`md5` 为 32 位十六进制；STEP 与 STL 各自记录自己的 path / bytes / md5 / verify。

## 实测坑

- **失败也会写 manifest**：`DELIVER_AUDIT_FAILED` / `DELIVER_MESH_FAILED` / `DELIVER_EXPORT_FAILED` 的 `report.status` 都是 `failed`，`mesh` / `exports` 保留已经跑过的阶段，方便定位；不要看到 manifest 文件存在就当成功，先看 `status` 和 `code`。
- **前面成功的文件不会回滚**：例如 STEP 已写出、STL 回读校验失败时，`out_dir` 里的 STEP 仍在，`exports` 同时有成功和失败条目；是否交付由调用方决定。
- **依赖工具抛异常也会落盘**：编排层把原始 `execute` 的异常折成 `TOOL_INTERNAL_ERROR` 并继续走失败 manifest 路径（`DELIVER_*_FAILED`），不会只抛异常不留现场。
- **audit / mesh 的 `ok` 语义**：它们是查询类工具，报告「被查对象失败」时可能 `ok=true` 而 `code=AUDIT_FAIL` / `MESH_FAIL`；`fc_deliver` 判的是 `code`（必须 `AUDIT_PASS` / `MESH_PASS`），不是 `ok`。
- **`formats` 顺序就是导出顺序**：先 STEP 后 STL（默认）；只给 `stl` 时只导网格，但仍先过 audit + mesh。
- **`timeout` 是每件导出**，不是整个交付包；`fc_deliver` 自身宿主超时预算见 `T.deliver`。
- **`out_dir` 不可写**：回 `DELIVER_OUTPUT_FAILED`，此时没有 manifest 可看；检查目录权限 / 路径。
- **受限模式**：`fc_deliver` 已纳入 `ADDON_WRITE_TOOLS`，restricted 模式下和其它写工具一样被阻断（`RESTRICTED_MODE`）。

## 最小示例（工具面直调）

```js
const r = await tool('fc_deliver').execute({
  doc_name: 'flange',
  objects: 'Flange',
  out_dir: 'D:/exports/flange',
  name: 'flange_bundle',
  formats: 'step,stl',
  linear_deflection: 0.1,
  angular_deflection: 0.5,
  timeout: 300,
});
if (!r.ok) throw new Error(r.code + ': ' + r.text);
// r.manifest → 路径；r.report → 已落盘的 manifest 对象
```
