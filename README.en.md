# dsh-freecad-plugin

[中文](README.md) · English

**Current version: v3.1.1** (40 tools · 14 read + 26 write)

**Let the AI operate FreeCAD on your own computer directly, turning a one-sentence request into a manufacturable, recomputable mechanical-part engineering package.**

Not an "AI writes code, you run it" bridge — the AI itself draws constrained sketches, pads and pockets, changes parameters and recomputes, audits the model, and exports manufacturing files. The whole loop is closed, and it can roll back when things go wrong.

```
You: "Make a Ø80×10 flange, a Ø20 through-hole in the center,
      4× Ø6 bolt holes on a Ø60 bolt circle."

The AI calls, in order:
  fc_spreadsheet      Build the parameter table (outer_d=80 / thickness=10 / bore_d=20 / pcd=60 / bolt_d=6)
  fc_sketch           Draw the outer-circle sketch (radius bound to outer_d/2)
  fc_partdesign       Pad 10mm → pocket the Ø20 through-hole → pocket the Ø6 bolt holes
  fc_partdesign       Polar pattern ×4 (pattern_kind=polar → PartDesign::PolarPattern)
  fc_spreadsheet      Change outer_d 80→100 → recompute → volume 45993 → 74267 mm³ (parameter-linkage check)
  fc_audit            solid-ok (it is a solid body)
  fc_audit_mesh       PASS (watertight, no self-intersections, no non-manifold)
  fc_export           STEP + STL

You get: STEP (engineering exchange) + STL (3D printing), each file with path / bytes / md5 checksums.
```

This chain is not a demo script — it is a real end-to-end test (segment 12) inside `tests/e2e.mjs`,
run on every release; all green means it passes. Volume assertions are precise to two decimal places
of the analytic value (π·(R²−r²)·t).

Multi-part mechanisms work the same way — `fc_assembly` drives FreeCAD's built-in Assembly
workbench (Ondsel solver) with joint constraints + solving + driving, not manual placement:

```
You: "Assemble a crank-slider mechanism: base plate, crank, connecting rod, slider,
      revolute joints at the hinges, and a slide rail for the slider."

The AI calls, in order:
  fc_rt_do            Build the 4 part shapes (base / crank / rod / slider, with hinge holes)
  fc_assembly         create      → new Assembly + JointGroup
  fc_assembly         add_part ×4 → move the parts into the assembly
  fc_assembly         ground      → fix the base plate (otherwise solve returns 0 but nothing moves)
  fc_assembly         add_joint ×4 → J1..J3 revolute (hinges) + J4 slider (rail), explicit JCS
  fc_assembly         solve       → return code 0, the solver pulls the parts into place
  fc_assembly         drive       → drive J1 to 60° → crank yaw 60°, slider pin x=186.9151 (matches analytic)
  fc_assembly         explode / resume → exploded view → solve again to reassemble automatically

You get: an assembly document with joints (.FCStd) + STEP (4 solids, read-back verified).
```

This assembly chain is a real test too — `tests/e2e-assembly.mjs` assembles the crank-slider from
scratch and asserts the analytic value after driving; any break means it doesn't pass.

---

## What it can do for you

Grouped by what you want to do, not by tool-name piles:

| If you want to… | Use |
|---|---|
| **See what state FreeCAD is in** | `fc_health` (connectivity self-check) · `fc_scene_info` (open documents) · `fc_obj_get` (dimensions of a part) · `fc_selection` (what you selected) · `fc_rt_see` (screenshot to see how it looks) |
| **FreeCAD isn't running / want it started** | `fc_launch`: diagnose RPC reachability + detect FreeCAD.exe; with explicit `launch=true` it launches the GUI for you |
| **Draw constrained sketches** (the foundation of parametric design) | `fc_sketch`: draw geometry + add constraints + solve; the receipt tells you DoF / fully-constrained / which constraints conflict |
| **Build a parameter table; change one number to drive the whole model** | `fc_spreadsheet`: cells + alias + formulas; bind object properties to aliases |
| **Solid modeling** (pad / pocket / fillet / chamfer / linear + polar pattern) | `fc_partdesign`: Pad / Pocket / Fillet / Chamfer / Pattern (linear + polar); failures roll back the transaction automatically, leaving no garbage |
| **Multi-part assembly / mechanism drive** (joint constraints + solve) | `fc_assembly`: create → add_part → ground → add_joint (explicit JCS) → solve / drive / release; 9 joint types incl. Fixed / Revolute / Slider (Parallel is experimental, see LIMITATIONS) |
| **Run Python directly** (for things the dedicated tools don't cover) | `fc_rt_do` (sync) · `fc_rt_do_async` (heavy work goes background; the UI never blocks) |
| **Batch processing / CI / no desktop session** | `fc_headless`: spawn an independent freecadcmd process to run scripts — no GUI, no viewport, never blocks the GUI thread; screenshots / selection remain GUI-only (channels are separate, see LIMITATIONS) |
| **Edit a single object** | `fc_obj_create` / `fc_obj_edit` / `fc_obj_delete` (transaction rollback + validity check) |
| **Check whether the model is usable** | `fc_audit` (BRep audit: solid-ok / shell / invalid) · `fc_audit_mesh` (mesh audit: watertight / self-intersection / non-manifold → PASS/FAIL) · `fc_mesh_repair` (fix it) |
| **Produce manufacturing files** | `fc_export` (STEP/STL/GLB/3MF/IGES/BREP, tunable STL precision) |
| **Simulate** (will it break under load) | `fc_fem_run` (CalculiX static structural; FreeCAD's built-in solver) |
| **Leave sticky notes on the model** (interference marks / TODOs) | `fc_comment_*`: 3D markers + lifecycle (open → proposed → resolved); final resolution confirmation is left to you |
| **Roll back when things break** | `fc_snapshot` (save) · `fc_restore` (load) |

> **Security boundary**: `fc_rt_do` / `fc_rt_do_async` execute **arbitrary Python** inside the FreeCAD process
> (with your user's privileges) — **not a sandbox**. The addon XML-RPC endpoint (default `127.0.0.1:9875`)
> has no authentication; the plugin warns if `rpcHost` is set to a non-loopback address. Only hand this to
> a trusted agent / user.

> **Before you rely on exports, read [`docs/LIMITATIONS.md`](docs/LIMITATIONS.md).**
> Export receipts are not read-back verified yet; the document lists the known limits.

---

## Quick start (3 steps)

**1. Install FreeCAD + the addon**

- FreeCAD 26.x installed and running.
- The FreeCADMCP addon installed into the **versioned** config directory:
  `%APPDATA%\FreeCAD\v26-3\Mod\FreeCADMCP`
  (installing into the root `FreeCAD\Mod` is not scanned — a pit we hit).
- Set `auto_start_rpc: true` in `%APPDATA%\FreeCAD\v26-3\freecad_mcp_settings.json`.
- Python 3.10+ on the system.

> CalculiX (`ccx.exe`) and Gmsh (`gmsh.exe`) for FEM are FreeCAD's own binaries — no extra install.

**2. Install this plugin**

```
plugin_manager action=install_bundle target=<absolute path of this directory>
```

(pnpm-linked into the profile; after editing files, `remove_bundle` + `install_bundle` to reload.)

**3. Say your first sentence**

```
fc_health          # Self-check first: RPC up? addon present? Python found?
fc_scene_info      # See what documents are open
```

After that, just state your request. The AI uses the bundled `freecad-modeling` skill
to know how these 40 tools work, in which order, and which pitfalls to avoid (see below).

---

## How the AI learns these 40 tools

The plugin ships one skill: **`freecad-modeling`**. It does not stuff full manuals of all
40 tools into the AI's context (that would blow it up); it uses **progressive disclosure**:

- **SKILL.md** (always resident): four iron rules + the full pipeline SOP (health check → task card →
  mm units → modeling → viewport check → audit → FEM → export) + a tool quick-reference.
- **references/** (12 files, read only when the matching branch is reached):
  `sketch.md` (constrained-sketch recipes) · `spreadsheet.md` (parameter tables) ·
  `partdesign.md` (feature trees) · `assembly.md` (native assembly) · `fem-simulation.md` (the full FEM recipe) ·
  `mesh-audit.md` (mesh audit and repair) ·
  `spatial-comments.md` (comment lifecycle) · `async-execution.md` (background-execution contract) ·
  `headless.md` (headless-channel contract and probe findings) · `techdraw.md` (TechDraw drawings + dimensioning) · `enclosure.md` (enclosure generator + five-gate criteria) · `deliver.md` (fc_deliver bundle orchestration / manifest / failure short-circuit).

Every reference carries **field-tested pitfalls** — all genuinely hit, for example:

- `solve()` returning 0 means "success", **not** "0 degrees of freedom" (read DoF from `sk.DoF`)
- Conflict-constraint indices are **1-based** (the plugin receipt converts to 0-based to align with the list)
- A sketch's Shape is a wireframe, not a face → `Shape.Area == 0`; area needs `Part.Face(wire).Area`
- When a Pocket sketch lies on the bottom face with material above, `Reversed=True` is needed,
  or it cuts air
- An empty model's bounding box is `±Infinity`, which JSON cannot hold → folded to `null`

These pitfalls live in `docs/ROADMAP.md` §4 — required reading before changing code.

---

## Quality and testing (where it is more reliable than similar solutions)

**Four verification layers; any single break blocks release:**

| Layer | File | Verifies | Needs FreeCAD? |
|---|---|---|---|
| Pure functions | `tests/unit.mjs` | **219 assertions**: correctness of generated script strings (pyLit / branches / precision / marker lines) + skill parsing + the egress sanitization gate + receipt-envelope classification + a py_compile syntax gate for every generated script + the fc_launch support layer (port probe / exe detection / receipt formatting) + export readback / dry_run / measurement / capability matrix + daemon watchdog (skip while busy) + fc_measure timeout budget + **fc_assembly** (JCS / drive / heal / receipt / new codes) + **fc_enclosure** (presets / z-band / criteria / v2.6.0 per-port openings / outer fillets / seam chamfer / two-sided snaps / finger notch) + v2.6.1 quality-gate / axis measurement / transaction / detection fixes + v2.7.0 host argument validation / timeout budgets / still_running / incremental UTF-8 decoding + v2.8.0 PolarPattern / IGES·BREP export branches + v2.9.0 **headless channel** (marker parsing / base64 embedding round-trip / candidate priority / cache / fake-spawn three paths) + v2.10.0 **TechDraw** (page / views / export / back-to-3D / dimension script) + v2.12.0 **fc_deliver** (fake-RPC success / failure short-circuit / manifest) / template scripts / docName filter / structured result + v2.13.0 **deliver-integrity** (sha256 / md5 / verifyManifest failure branches) + v2.14.0 **plate / standoff template scripts + verifyManifest drawing[]** + v3.0.0 **setup doctor** (diagnoseSetup 10 checks / synthetic facts) | No, seconds |
| Tool surface / docs | `tests/host.mjs` + `tests/docs.mjs` | **69 + 19 assertions**: 40-tool registration contract / argument validation / timeout budgets / fc_headless receipt folding / TechDraw receipt parsing / fc_deliver orchestration / fc_deliver_verify verification and cleanup scope / drawing positive+negative / plate·standoff argument validation / fc_techdraw_export result; README / SKILL / locale / package / matrix consistent with the tool surface; VERSION / market-entry.json current state | No, seconds |
| End-to-end | `tests/e2e.mjs` | **Full flow** against a real FreeCAD: modeling / audit / six-format export (with readback verification) / measurement / async / object CRUD / FEM / snapshot restore / comments / mesh / sketch / parameter table / feature tree / pattern+chamfer / **TechDraw drawings (PDF/SVG + dimensions + re-export)** / **full flange-package acceptance (through the tool layer)** / **assembly e2e (`tests/e2e-assembly.mjs`: create → ground → add_joint → drive → release → explode → resume)** / **headless e2e (`tests/e2e-headless.mjs`: seven sections against a freecadcmd subprocess; no GUI needed at all)** | Yes, 2–4 minutes (except the headless section) |
| Behavior matrix | `tests/BEHAVIOR_MATRIX.md` | One table tracing "every tool → underlying method → which tests cover it"; **no uncovered tool allowed** | — |

**A few engineering details:**

- **Unified receipt envelope (ok / code / error.code)**: every tool's `execute` value carries `ok`
  (did this call succeed) and `code` (a stable upper-snake outcome code such as `INVALID_ARGS` /
  `RPC_UNREACHABLE` / `AUDIT_FAIL`); on failure it also carries `error: { code, message, details? }`
  (details may hold `task_id` / `solve` / `dof` / `mutation_outcome`). `text` is unchanged, and
  `output.render` appends one line to the model-visible text: `envelope: ok=… · code=…` —
  **prompts branch on the code instead of matching Chinese text**. The code table lives in
  `lib/envelope.js` (`CODES`; success sub-codes include `AUDIT_PASS` / `AUDIT_WARN` / `MESH_PASS` /
  `SKETCH_UNDERCONSTRAINED` / `LAUNCH_READY`). Query tools that successfully report a failed
  target still return `ok: true` — read `code` / `text` for the verdict.
  Since v2.11.0 every return path of all 40 tools declares its outcome explicitly via `lib/receipt.js`
  (`ok(code, text, extra)` / `fail(code, text, extra)`); `classifyReceipt()` only remains as a fallback
  for legacy tools / third-party extensions. The tool list lives in `lib/manifest.js`; `npm run docs:gen`
  regenerates the tool tables in README / README.en / DETAIL / BEHAVIOR_MATRIX (`docs:check` +
  `tests/docs.mjs` assert no drift).
- **Egress sanitization gate**: if a receipt handed to the AI contains `NaN` / `Infinity` /
  `undefined`, the whole communication channel crashes. The plugin folds them into safe values
  at the exit and marks them "sanitized" — one bad field must not take down the channel.
- **Timeout ≠ failure**: FreeCAD computation runs on the GUI thread and blocks the UI (normal).
  A timeout receipt explicitly says "the task is still running, do not resend", preventing
  repeated resends from locking FreeCAD up.
- **Background threads never touch documents**: heavy work goes through `fc_rt_do_async`, but a
  background thread writing documents directly would fight the UI thread and deadlock FreeCAD.
  Every write must queue to the main thread via `commit(fn)` — a contract written into code and docs.
- **Transaction rollback**: every feature of `fc_partdesign` and every change of `fc_obj_*` is
  wrapped in a transaction; failures `abortTransaction` automatically, leaving no half-made garbage.
- **Export readback verification**: `fc_export` reopens the file it wrote (STEP / IGES / BREP via `Part.read`,
  STL/3MF via `Mesh.Mesh`, GLB via `Import.insert` into a temporary document) and reports
  `exists / bytes / valid / solids / faces / volume / bbox`, comparing volume and bounding box
  against the source objects; failure returns `ok=false` + `EXPORT_VERIFY_FAILED`. `verify=false`
  skips it, but delivery should pass by default.
- **Capability matrix**: `fc_health` reports rpc / gui_dispatch / sync_exec / async_jobs /
  viewport / fem / parts / launch / headless / export / access and every tool as `ok / degraded /
  unavailable / unknown`, with detail + fix when missing — explicit unsupported rather than
  failing halfway.
  Under `access_policy=restricted` the export / fem / parts capability rows are degraded just like the
  corresponding write-tool rows; FEM probe results are TTL-cached for 5 minutes and skipped when the GUI
  is busy (`T.health` = 60s).
- **dry_run preflight**: write actions of `fc_sketch` / `fc_spreadsheet` / `fc_partdesign` / `fc_assembly` accept
  `dry_run=true`: they run and validate on a temporary document copy, leaving the original
  untouched; the receipt says `dry_run: true · 已回滚`.
- **Measurement / interference checks**: `fc_measure` supports `distance` (objects or
  Face/Edge/Vertex), `angle` (edges/faces), `diameter` (circular edges / arcs / cylindrical
  faces), and `interference` (a+b or pairwise `objects` overlap volume); a hit returns
  `INTERFERENCE_FOUND`. The `timeout` argument (seconds) defaults to 300 and caps at 1800 —
  a 45-pair gear interference check took 121s in practice, beyond the addon's 90s default.
- **v2.11.0 P2 cleanup**: TechDraw page size is derived from the template (A3 landscape 420×297 covered by e2e; receipts carry `page_w / page_h`); `T.launch → T.asyncLaunch` and `WRITE_TOOLS → ADDON_WRITE_TOOLS` (manifest 24 writes = 23 addon writes + fc_headless); concurrent fc_headless jobs on the same document get a ⚠ in the receipt; `npm run clean:out [-- --keep N] [-- --dry-run]` keeps only the newest N timestamped test artifacts.
- **v2.12.0 delivery and templates**: `fc_deliver` runs `fc_audit` (must be AUDIT_PASS) → `fc_audit_mesh` (MESH_PASS per object) → `step` / `stl` export (readback verified) → `<name>.manifest.json` (version / time / document / objects / audit receipts / per-file path·bytes·md5·verify) in one command. It stops at the first failure and still persists the manifest with `status=failed` + `failure`. `fc_partdesign action=template` ships parametric flange (outer diameter / bore / thickness / equally spaced bolt holes) and L-bracket (base / wall / mounting holes) templates; invalid arguments return `INVALID_ARGS` in the host layer, are re-validated in the script, and failures roll back the transaction. `fc_audit` accepts `doc_name`; `fc_export` returns structured `result` + `verify` on both success and `EXPORT_VERIFY_FAILED`; fixes the shadowed failure variable in `fc_audit` and the missing import in `fc_launch`. A DSH settings card edits all six config fields (volatile, effective immediately).
- **v2.13.0 delivery verification**: `fc_deliver` keeps the `step` / `stl` pair; its manifest is now `deliver-manifest@2` with `freecad_version` (null when unavailable) / `requested_formats` / `params{linear_deflection, angular_deflection}` / per-file `sha256`. New read-only `fc_deliver_verify` (39th tool, 14 read + 25 write) checks schema @1/@2, `status=delivered`, non-empty exports, file existence, and bytes / md5 / sha256; it does not re-audit, export, or call RPC. `cleanup_on_failure` defaults to false; when true it removes only files created by this call, refuses up-front with `INVALID_ARGS` if a target exists, and always keeps the manifest. `3mf / glb / iges / brep` remain `fc_export` formats, and `fc_deliver`'s invalid-format message points there.
- **CI**: `.github/workflows/ci.yml` runs `npm test` + `e2e-headless` (windows-latest installs FreeCAD and
  runs a real freecadcmd subprocess); GUI e2e (e2e / assembly / enclosure) runs in
  `.github/workflows/nightly-gui.yml` on a self-hosted runner with a visible desktop session.

---

<!-- docs:gen:readme-en-tools:start -->
## Tool list (40 = 14 read + 26 write)

### Diagnostics / read-only (14)

| Tool | Description |
|---|---|
| `fc_health` | RPC reachability, addon/protocol version, daemon state, FEM toolchain, parts library, Python path, headless channel + capability matrix (per-capability / per-tool state with detail + fix) |
| `fc_launch` | FreeCAD launch diagnostics / start: probe host:port + ping addon; launch=false diagnoses only (FreeCAD.exe + addon probe), launch=true spawns detached and waits for readiness (ready / port open but addon silent / port not open) |
| `fc_scene_info` | Open documents + per-document object counts / type distribution / first 15 names |
| `fc_rt_see` | Active-viewport screenshot (standard views / focus object) → image attachment; frame dedup |
| `fc_audit` | Shape-object audit: valid / solids / volume / area / bounding box / face count → solid-ok / shell / invalid, overall PASS / WARN / FAIL; doc_name limits the audit to one document (omitted = all open documents) |
| `fc_deliver_verify` | Read-only delivery verification: read manifest, verify schema @1/@2 / status=delivered / non-empty exports / file existence / bytes / md5 / sha256; no re-audit, export, or RPC |
| `fc_rt_job` | Async job status polling (running / done / failed + traceback; omit job_id to list all) |
| `fc_obj_get` | Full object serialization (all properties / Placement / Shape / ViewObject; auto-summary when oversized) |
| `fc_selection` | Read the user GUI selection anchor (object_name + subelement + position) |
| `fc_task_status` | Sync GUI task polling (fetch the final result by task_id after an fc_rt_do timeout) |
| `fc_parts_list` | Parts-library .FCStd listing (relative paths; empty when not installed) |
| `fc_comment_list` | List spatial comments (resolved hidden by default; filter by status / object_name / thread_id) |
| `fc_audit_mesh` | Mesh audit (quality gate before 3D printing): solid / non-manifold / self-intersection / invalid points / neighbourhood / orientation / components / facets / volume / area → PASS / FAIL |
| `fc_measure` | Measurement / interference checks: distance (shortest distance between objects or Face/Edge/Vertex) · angle (edge/face angle + acute) · diameter (circle edge/arc/cylinder) · interference (a+b or pairwise objects overlap volume); timeout in seconds (default 300, max 1800) |

### Execution / write (26)

| Tool | Description |
|---|---|
| `fc_rt_do` | Run Python on the GUI thread (print returned; optional timeout / rollback) |
| `fc_export` | glb / step / stl / 3mf / iges / brep export (tunable STL precision), receipt has path + bytes + md5; readback verification by default, failure → EXPORT_VERIFY_FAILED |
| `fc_deliver` | Delivery-bundle orchestration: fc_audit (must be AUDIT_PASS) → fc_audit_mesh (each target must be MESH_PASS) → step/stl export (default both, verify=true) + optional TechDraw drawing (drawing_format pdf/svg/both, GUI-only) → write <name>.manifest.json (schema @2: requested_formats / params / exports[] / drawing[] / per-file path+bytes+md5+sha256+verify); stops at the first failure and keeps the failed manifest |
| `fc_rt_do_async` | Run heavy OCCT work on a background thread (returns job_id immediately; document writes go through commit(fn)) |
| `fc_obj_create` | Structured object creation: TypeId + property dict (transaction rollback + validity check + restricted-mode policy) |
| `fc_obj_edit` | Structured object property edit (single transaction, full rollback on failure) |
| `fc_obj_delete` | Delete an object (referenced objects are refused) |
| `fc_snapshot` | Document backup point (saveCopy current state; path + bytes + md5 receipt) |
| `fc_restore` | Roll back from a snapshot (auto pre_restore safety snapshot → close document → reopen snapshot) |
| `fc_fem_run` | CalculiX FEM solve (vonMises / displacement summary; ccx / gmsh from FreeCAD bundled binaries) |
| `fc_part_insert` | Insert a part from the library (mergeProject; path traversal refused) |
| `fc_reload_document` | Reopen a document to pick up external changes (reopened name = file stem) |
| `fc_comment_create` | Create a spatial comment (3D marker + sidecar persistence; omit anchor to use the current GUI selection) |
| `fc_comment_update` | Update comment text / kind / status / resolution note (status only open / resolution_proposed) |
| `fc_comment_delete` | Delete a comment (viewport marker + sidecar record removed together) |
| `fc_comment_confirm` | Confirm resolution (marks resolved; requires resolution_proposed first; addon intends user confirmation) |
| `fc_mesh_repair` | Mesh repair: dedupe / drop invalid points → removeNonManifolds → fixSelfIntersections → harmonizeNormals → fillupHoles → new Mesh::Feature (before / after audit receipt) |
| `fc_sketch` | Sketcher constrained sketches: create / add / set_datum / delete_constraint / status → solve code + DoF + FullyConstrained + conflicting/redundant indices + closed + area + bbox; dry_run rollback |
| `fc_spreadsheet` | Spreadsheet parameter table: create / set (cells + alias + formulas) / status / bind (object property ← expression) / unbind; dry_run rollback |
| `fc_partdesign` | PartDesign feature tree: create_body / add_feature (pad / pocket / fillet / chamfer / pattern) / template (parametric flange / L-bracket / plate / standoff) / status; pattern supports linear and polar (PolarPattern); failure rolls back the transaction; dry_run preflight |
| `fc_assembly` | Native Assembly (Ondsel solver): create / add_part / ground / add_joint (9 joint types, explicit JCS) / solve / status / drive / release / suppress / delete / explode / resume; failure rolls back the transaction; dry_run preflight |
| `fc_enclosure` | Enclosure generator contract op: board dimensions → automatic box + snap-fit in one call with five acceptance criteria (fit / holes / snap / audit / mesh); board presets rpi4b / rpi5 / zero2w or board_w/h + ports; closure snap / press; dry_run preflight |
| `fc_cam` | CAM flat-end-mill contract op (2.5D): face / pocket / profile; stock = model bounding box; one call builds Job + ToolController + op + recompute + quality gates (compute / bounds / post) + optional G-code post export (default processor generic) |
| `fc_headless` | Headless channel: spawn an independent freecadcmd process to run Python (inline code or script file; optional doc .FCStd opened first). No GUI / viewport / GUI-thread use; failures map to HEADLESS_CHANNEL / TIMEOUT / NO_RESULT / SPAWN |
| `fc_techdraw_export` | TechDraw drawing export (GUI channel): create a page (default ISO A4 landscape template + title block) + projected views (views: front/back/top/bottom/left/right/iso) → PDF/SVG; auto-fill title block; page re-exports an existing page; format only pdf/svg |
| `fc_techdraw_dimension` | TechDraw dimensioning (GUI channel): add a DrawViewDimension to a projected view on an existing page — Distance / DistanceX / DistanceY / Radius / Diameter / Angle / Angle3Pt; refs are 0-based subelement names; page / view auto-selected; x / y text position |
<!-- docs:gen:readme-en-tools:end -->

---

## Configuration (the `config` block in cordis.patch.yml, all optional)

| Key | Default | Meaning |
|---|---|---|
| `rpcHost` | `127.0.0.1` | Addon RPC address |
| `rpcPort` | `9875` | Addon RPC port |
| `python` | auto-detected | Absolute path of the Python interpreter (probe order: config.python → FC_PYTHON → common install paths → PATH) |
| `exportsDir` | `~/Documents/freecad-exports` | Landing directory for `fc_export` when no path is given |
| `freecadExe` | auto-scanned | Absolute path of FreeCAD.exe for `fc_launch` (defaults to scanning `FreeCAD*\bin\FreeCAD.exe` under Program Files, Program Files (x86), and `%LOCALAPPDATA%\Programs`) |
| `freecadCmdExe` | auto-derived | Absolute path of freecadcmd.exe for the `fc_headless` headless channel (defaults: config → `FC_FREECAD_CMD` → freecadExe's directory → install-directory scan; when not found fc_headless returns `HEADLESS_CHANNEL` + fix) |

> All six settings can also be edited in the **DSH Settings → Plugins → dsh-freecad-plugin** configuration card (volatile, effective immediately without restart); `cordis.patch.yml` still works.

---

## Documentation

| File | For whom |
|---|---|
| [`docs/LIMITATIONS.md`](docs/LIMITATIONS.md) | **Known limitations and "what this is not"** — read before relying on exports or filing bugs |
| [`docs/ROADMAP.md`](docs/ROADMAP.md) | **Development guide and roadmap** — direction, done, next, **pitfalls hit (§4)**, dev/test workflow |
| [`docs/PLAN-v3.0.md`](docs/PLAN-v3.0.md) | **Latest development plan (v3.0.0 release & deployment, delivered)** — setup doctor, release gate, release workflow, migration guide; acceptance record |
| [`docs/PLAN-v2.13.md`](docs/PLAN-v2.13.md) | Development plan (v2.13 → v3.0.0, all delivered) — delivery package 2.0, drawings and templates, release and deployment |
| [`docs/MIGRATION.md`](docs/MIGRATION.md) | **Upgrade & release manual** — semver rules, upgrade steps, manifest @1→@2, setup:check / release:check / release flow |
| [`docs/PLAN.md`](docs/PLAN.md) | Historical development plan (v0.11 → v1.0, P1–P8) — deliverables, acceptance criteria, status tracking |
| [`docs/DETAIL.md`](docs/DETAIL.md) | Architecture, prerequisites, troubleshooting, tools and configuration |
| [`docs/INTEGRATION.md`](docs/INTEGRATION.md) | Host integration contract (egress sanitization gate / daemon supervision / registration isolation) |
| [`docs/AI-INSTALL.md`](docs/AI-INSTALL.md) | Install guide written for AI |
| [`CHANGELOG.md`](CHANGELOG.md) | Per-version changes (v0.1.0 → v2.13.0) |
| `skills/freecad-modeling/SKILL.md` | Modeling / FEM / delivery SOP (the AI's operations manual) |
| `tests/BEHAVIOR_MATRIX.md` | Test-coverage traceability |

---

## License

BSD-3-Clause (see [`LICENSE`](LICENSE)).
