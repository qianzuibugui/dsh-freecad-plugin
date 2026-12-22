# 交付包（fc_deliver）与只读校验（fc_deliver_verify）

> 体检通过后，用一条命令落盘制造文件 + 可追溯 manifest，再用只读校验确认文件没被替换 / 截断时读这份（v2.13.0）。
> `fc_deliver` 是**宿主侧编排**：依次调用既有工具 `fc_audit` → `fc_audit_mesh` → `fc_export`，最后写 manifest；不重写几何 / 体检 / 导出逻辑。`fc_deliver_verify` 只读 Node 文件系统与 crypto，不发 RPC、不重新体检、不导出。

## 一条命令 + 校验

```
fc_deliver: doc_name=flange, name=flange_bundle, out_dir=D:\exports\flange
   → ✓ 交付包完成（manifest @2）: D:\exports\flange\flange_bundle.manifest.json
   → D:\exports\flange\flange_bundle.step + flange_bundle.stl（回读校验）

fc_deliver_verify: manifest=D:\exports\flange\flange_bundle.manifest.json
   → ✓ 交付校验通过: ...（schema @2 · status delivered · checked 2 个导出文件）
```

交付流程（任一步失败即短路，后面的阶段不再执行）：

1. **几何体检**：`fc_audit({doc_name})`，必须 `AUDIT_PASS`（`AUDIT_WARN` / `AUDIT_FAIL` 都中止）。
2. **网格体检**：`fc_audit_mesh`，每个目标必须 `MESH_PASS`。
   - 给了 `objects` → 逐个对象查（`object=<name>`）；
   - 没给 → 对整文档查一次（`object` 省略，由 `fc_audit_mesh` 遍历全部带 Shape 对象）。
3. **导出**：按 `formats` 顺序调用 `fc_export`（`verify=true`，失败如 `EXPORT_VERIFY_FAILED` 即中止）；每件成功导出后计算 `sha256` 写入 manifest。
4. **写 manifest**：成功 → `status: "delivered"` + `completed_at`；失败 → `status: "failed"` + `failure`，仍落盘。

## fc_deliver 参数

| 参数 | 默认 | 说明 |
|---|---|---|
| `doc_name` | 活动文档 | 文档名；audit / mesh / export 都限定在该文档 |
| `objects` | 全部带 Shape 的对象 | 逗号分隔对象名（如 `Flange, Lid`）；网格逐个查，导出只导这些对象 |
| `out_dir` | config.exportsDir，再退当前目录 | 交付包输出目录（绝对路径或相对当前目录）；不存在会 `mkdir -p` |
| `name` | `deliver` | 文件名基名，只能含合法文件名字符；不能有 `/`、`\`、`:`、`*`、`?`、`"`、`<`、`>`、`|` 或 `..` |
| `formats` | `step,stl` | 逗号分隔，只支持 `step` / `stl`；重复值去重；给 `STL` 也接受（小写化）。**3mf / glb / iges / brep 请直接用 `fc_export`**，`fc_deliver` 保持 step/stl 双件套 |
| `linear_deflection` | 0.1 | STL 网格线性偏差（mm），必须 > 0；同时用于网格体检和 STL 导出 |
| `angular_deflection` | 0.5 | STL 网格角度偏差（弧度），必须 > 0；同时用于网格体检和 STL 导出 |
| `timeout` | 300 | **每件导出**的 GUI 线程超时（秒），范围 20–750（两件合计须在宿主预算内） |
| `cleanup_on_failure` | false | 失败时是否删除本次新建的导出文件；true 时要求所有目标导出文件与 manifest 都不存在（否则前置 `INVALID_ARGS`）；manifest 始终保留 |

输出文件：`<out_dir>/<name>.step`、`<out_dir>/<name>.stl`（按 formats）、`<out_dir>/<name>.manifest.json`。

## fc_deliver_verify（只读校验）

| 参数 | 默认 | 说明 |
|---|---|---|
| `manifest` | 必填 | manifest 文件路径（`<out_dir>/<name>.manifest.json`） |
| `strict` | true | true 时 @2 必须有 `sha256` / `requested_formats` / `params` / `freecad_version`；false 时只校验已存在的字段 |

校验项：

- manifest 可读且是合法 JSON；schema 必须是 `deliver-manifest@1` 或 `@2`；`status === "delivered"`；`exports` 非空。
- 每个 export：`path` 存在且文件存在；`bytes` 等于真实文件大小；`md5` 是 32 位十六进制且匹配；`sha256` 是 64 位十六进制且匹配（@2 / 已存在该字段时）；`verify.ok` 不为 false。
- @2 + strict：`requested_formats` 非空且每个格式都有对应 export；`params.linear_deflection` / `params.angular_deflection` 是有限正数；`freecad_version` 字段存在（可为 `null`）。
- 相对 `path` 以 manifest 所在目录为基准解析。

成功码 `DELIVER_VERIFY_PASS`；失败码 `DELIVER_VERIFY_FAILED`。`report.errors[]` 每项 `{index, format, path, reason, expected, actual}`，常见 `reason`：`missing`（manifest 不存在）、`bad_json`、`unsupported_schema`、`not_delivered`、`no_exports`、`missing_requested_formats`、`missing_params`、`invalid_params`、`missing_freecad_version`、`requested_format_missing`、`missing_file`、`bytes_mismatch`、`md5_mismatch`、`missing_sha256`、`sha256_mismatch`、`verify_not_ok`、`unreadable`。失败时 `error.details.reason` 是首条错误的 reason，`error.details.errors` 是全量错误。

`fc_deliver_verify` 只读、`isConcurrencySafe: () => true`、restricted 模式可用，不加入 `ADDON_WRITE_TOOLS`。它不证明几何合格或文件可被 CAD 重新打开——几何合格由 `fc_audit` / `fc_audit_mesh` 负责，导出可读性由 `fc_export` 的 `verify` 负责。

## 回执

成功：

```json
{
  "ok": true,
  "code": "DELIVER_PASS",
  "manifest": "D:/exports/flange/flange_bundle.manifest.json",
  "report": { "schema": "dsh-freecad-plugin/deliver-manifest@2", "status": "delivered", "...": "..." }
}
```

失败：`ok=false`，`code` 是下面之一，`error.details` 带 `{step, code, object?, format?}`（或 `reason`），`manifest` / `report` 仍指失败现场：

| code | 何时 | `failure.details` |
|---|---|---|
| `INVALID_ARGS` | 参数不合法（formats / name / timeout / 精度 / cleanup_on_failure 等），或 cleanup=true 时目标文件已存在 | 无（未发起 RPC；目标已存在时也不写 manifest） |
| `DELIVER_AUDIT_FAILED` | 几何体检不是 `AUDIT_PASS`，或 audit 调用抛异常 / 回执异常 | `{step:"audit", code}` |
| `DELIVER_MESH_FAILED` | 任一目标网格不是 `MESH_PASS` | `{step:"mesh", object, code}` |
| `DELIVER_EXPORT_FAILED` | 某格式导出或回读校验失败 / 抛异常 / sha256 计算失败 | `{step:"export", format, code}` 或 `reason:"hash_failed"` |
| `DELIVER_OUTPUT_FAILED` | 无法创建输出目录 | 无 manifest |
| `DELIVER_MANIFEST_FAILED` | 依赖工具缺失，或导出成功后 manifest 写入失败 | `{step:"setup", tool}` 或见回执文本 |

`error.details` 在统一信封里；manifest 里的 `failure` 是 `{code, text, details}`（文本截到 4000 字符）。

## manifest schema（`dsh-freecad-plugin/deliver-manifest@2`）

`<name>.manifest.json` 是 2 空格缩进的 UTF-8 JSON，主要字段：

| 字段 | 说明 |
|---|---|
| `schema` | 固定 `dsh-freecad-plugin/deliver-manifest@2` |
| `tool` | 固定 `fc_deliver` |
| `version` | **插件版本**（如 `2.13.0`） |
| `freecad_version` | FreeCAD 版本；拿不到写 `null`，不为版本号额外发 RPC |
| `generated_at` | 开始时间，ISO 8601 |
| `completed_at` | 成功时写入；失败时没有 |
| `doc` | 传入的 `doc_name`（未给为 `null`） |
| `objects` | 传入的对象名数组（未给为 `[]`） |
| `out_dir` | 解析后的绝对输出目录 |
| `manifest` | manifest 自身路径 |
| `requested_formats` | 实际请求的格式数组（去重后，按传入顺序） |
| `params` | `{linear_deflection, angular_deflection}`；未显式给时记录实际默认值 `0.1` / `0.5` |
| `status` | `delivered`（成功）/ `failed`（任一阶段失败）；运行中短暂为 `running` |
| `audit` | `null`（未跑到）或 `{ok, code, text}` |
| `mesh` | 数组，每项 `{object, ok, code, text}`；未指定 objects 时 `object: null` 表示整文档 |
| `exports` | 数组，每项 `{format, ok, code, path, bytes, md5, sha256, verify, text}`；`verify` 是回读校验对象；失败导出的 `sha256` 为 `null` |
| `cleanup` | 仅 `cleanup_on_failure=true` 时出现：`{requested:true, removed:[...], failed:[{path,error}]}` |
| `failure` | 失败时 `{code, text, details}` |

成功时 `exports[].code` 为 `OK`、`verify.ok` 为 `true`、`bytes > 0`、`md5` 为 32 位十六进制、`sha256` 为 64 位十六进制；STEP 与 STL 各自记录自己的 path / bytes / md5 / sha256 / verify。

`@1` 旧 manifest 不重写；`fc_deliver_verify` 同时识别 `@1` / `@2`：@1 只强制校验旧字段（path / bytes / md5 / verify），若旧记录碰巧带 `sha256` 也会校验它。

## 实测坑

- **失败也会写 manifest**：`DELIVER_AUDIT_FAILED` / `DELIVER_MESH_FAILED` / `DELIVER_EXPORT_FAILED` 的 `report.status` 都是 `failed`，`mesh` / `exports` 保留已经跑过的阶段，方便定位；不要看到 manifest 文件存在就当成功，先看 `status` 和 `code`，必要时跑 `fc_deliver_verify`。
- **默认不回滚成功的导出文件**：`cleanup_on_failure` 默认 false；例如 STEP 已写出、STL 回读校验失败时，`out_dir` 里的 STEP 仍在，`exports` 同时有成功和失败条目。传 `cleanup_on_failure=true` 时才会删除**本次新建**的导出文件（attempted 的 STEP / STL），manifest 始终保留，`cleanup.removed` / `cleanup.failed` 可核对。
- **cleanup=true 是「只许新建」**：前置检查所有目标导出文件与 manifest 是否已存在，任一存在就 `INVALID_ARGS`，不发起 RPC、不覆盖、不误删已有文件。要重跑请换 `name` 或先手动归档旧包。
- **cleanup 失败不掩盖原始失败码**：例如原始是 `DELIVER_EXPORT_FAILED`，删除文件失败时 `code` 仍是它，`cleanup.failed` 记录失败路径与错误，回执文本带 ⚠ cleanup 失败；不要把 cleanup 失败当成导出成功或原始错误消失。
- **依赖工具抛异常也会落盘**：编排层把原始 `execute` 的异常折成 `TOOL_INTERNAL_ERROR` 并继续走失败 manifest 路径（`DELIVER_*_FAILED`），不会只抛异常不留现场。
- **audit / mesh 的 `ok` 语义**：它们是查询类工具，报告「被查对象失败」时可能 `ok=true` 而 `code=AUDIT_FAIL` / `MESH_FAIL`；`fc_deliver` 判的是 `code`（必须 `AUDIT_PASS` / `MESH_PASS`），不是 `ok`。
- **`formats` 顺序就是导出顺序**：先 STEP 后 STL（默认）；只给 `stl` 时只导网格，但仍先过 audit + mesh。`3mf / glb / iges / brep` 不进入 `fc_deliver`，非法格式回执会直接指引 `fc_export`。
- **`timeout` 是每件导出**，不是整个交付包；`fc_deliver` 自身宿主超时预算见 `T.deliver`。`fc_deliver_verify` 的宿主超时是 `T.deliverVerify`（30s），它不发 RPC，不受 addon 状态影响。
- **`out_dir` 不可写**：回 `DELIVER_OUTPUT_FAILED`，此时没有 manifest 可看；检查目录权限 / 路径。
- **受限模式**：`fc_deliver` 已纳入 `ADDON_WRITE_TOOLS`，restricted 模式下和其它写工具一样被阻断（`RESTRICTED_MODE`）；`fc_deliver_verify` 只读，restricted 下仍可用。
- **校验器不重新体检**：`fc_deliver_verify` 只证明 manifest 和文件字节一致；`freecad_version: null` 合法，不代表没校验；`strict:false` 只放宽 @2 新字段要求，不放过已存在字段的不一致。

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
  cleanup_on_failure: false,
});
if (!r.ok) throw new Error(r.code + ': ' + r.text);
// r.manifest → 路径；r.report → 已落盘的 manifest 对象

const v = await tool('fc_deliver_verify').execute({ manifest: r.manifest });
if (!v.ok) throw new Error(v.code + ': ' + v.text);
// v.report.checked → 校验的导出文件数；v.report.errors → []
```
