# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.16.0] - 2026-12-19

### Added
- `fc_partdesign` (write): PartDesign feature tree — `action` = `create_body` | `add_feature` | `status` (default).
  - `create_body`: new `PartDesign::Body` (default `Body`).
  - `add_feature`: `feature` = `pad` | `pocket` | `fillet` | `chamfer` | `pattern`.
    - `pad`: `profile` (sketch) + `length` (mm) + `reversed`/`midplane`.
    - `pocket`: `profile` + `type` (Length default | ThroughAll | UpToFace | UpToFirst) + `length` (when Length) + `reversed`/`midplane`.
    - `fillet`: `radius` (mm) + `base` ([feature, [edges…]] or omit → UseAllEdges).
    - `chamfer`: `size` (mm) + `angle` (deg, optional) + `base`.
    - `pattern`: `originals` ([features…]) + `spacing` (mm) + `occurrences` (default 2) + `direction` (axis object, default Body X).
  - `status`: recompute + valid / solids / volume / area / bbox / tip / group.
  - **Transaction rollback**: every `add_feature` runs inside `openTransaction`; on failure (including
    invalid feature State) it `abortTransaction()`s → no residue. Receipt on failure is readable.
- `lib/scripts.js`: `partDesignScript`.
- Tests: unit 67 → 76; e2e adds 9m: create_body → rect sketch → pad (6000) → pocket ThroughAll (≈5214.6)
  → fillet UseAllEdges (smaller, still valid) → open-wire pad fails → rollback leaves no residue → cleanup.
- Docs: README / DETAIL / SKILL / new `references/partdesign.md` / ROADMAP / PLAN / BEHAVIOR_MATRIX / locale.
- `docs/PLAN.md`: P6 marked done.

### Notes (FreeCAD 26.3)
- `doc.addObject("PartDesign::Body", name)` → `body.addObject(sketch)` → `PartDesign::Pad` with `Profile` +
  `Length`; `body.Tip` follows the last feature. `body.Group` lists the feature chain.
- **Pocket direction**: a sketch on the XY (bottom) plane with material above needs `Reversed=True` to cut
  into the material (ThroughAll otherwise cuts nothing / away from material).
- **Fillet / Chamfer**: `Base = (feature, ["Edge1", …])` or `UseAllEdges = True` (omit base). Edge names are
  on the *previous* feature's shape.
- **LinearPattern**: `Originals = [features]`, `Direction = (axisObj, [""])`, `Length` = spacing, `Occurrences`.
  Patterning a pocket whose copies fall outside the solid is a no-op (valid, unchanged volume) — expected.
- **Empty Body** has no Shape yet (`Shape.isNull()`); receipt marks it 空 Body (normal) instead of erroring.
- **Empty-shape BoundBox is ±Infinity** → folded to `null` in the receipt (JSON can't carry Infinity).
- **Transaction rollback**: `doc.openTransaction()` → build feature → on error `doc.abortTransaction()` +
  `doc.recompute()`; the failed feature object is removed, volume/tip unchanged. Pre-check failures (missing
  profile / bad params) are raised before the transaction opens.
- Host delivers `json`-typed array params (`originals`, `base`) as a **JSON string**, not a real array →
  normalized to an array in `index.js` before passing to the script (else `json.loads` double-encodes).

## [0.15.0] - 2026-12-19

### Added
- `fc_spreadsheet` (write): Spreadsheet parameter table — `action` = `create` | `set` | `status` | `bind` | `unbind`
  (default `status`).
  - `cells`: `[{cell:'A1', value:'20', alias:'width'}, {cell:'B1', value:'=width*depth'}]` — `value` starting with
    `=` is a formula; `alias` optional (→ `setAlias`).
  - `bind`: object + property + expression (e.g. `Box.Length ← "Params.width"`), or `alias` only → auto
    `"<sheet>.<alias>"`. `unbind`: clearExpression.
  - Receipt: per-cell `contents` (formula text) / `value` (evaluated) / `alias`, `used_range`, `state`
    (Invalid = expression/formula error), `errors` (ERR: cells), `expressions` (which object properties reference
    this sheet).
- `lib/scripts.js`: `spreadsheetScript`.
- Tests: unit 61 → 67; e2e adds 9l: create Params → set 3 cells + aliases → bind ParamBox Length/Width/Height
  (alias fallback + explicit expression) → status (3 expressions) → change width 20→50 → recompute → volume
  60000 → unbind → cleanup.
- Docs: README / DETAIL / SKILL / ROADMAP / PLAN / BEHAVIOR_MATRIX / locale.
- `docs/PLAN.md`: P5 marked done.

### Notes (FreeCAD 26.3)
- `sheet.set(cell, value)` / `sheet.get(cell)` (evaluated) / `sheet.getContents(cell)` (formula text) /
  `sheet.setAlias(cell, name)` / `sheet.getAlias(cell)`.
- `obj.setExpression(prop, "Sheet.alias")` binds; `obj.clearExpression(prop)` unbinds. `float(Quantity)` works.
- A bad expression leaves the object `State = ['Touched','Invalid']` and keeps the old value; clearing the bad
  cell restores `Up-to-date`. `doc.recompute()` returns 1 (recomputed something) vs 0 (nothing) — not an error flag.
- Cell formulas referencing a missing alias return `"ERR: Property 'x' not found in 'Sheet'"` via `sheet.get()`.
- `getUsedCells()` lists all non-empty cells; `getUsedRange()` gives the bounding range.

## [0.14.0] - 2026-12-19

### Added
- `fc_sketch` (write): Sketcher constraint sketches — `action` = `create` | `add` | `set_datum` |
  `delete_constraint` | `status` (default).
  - `geometry`: JSON array — `line {from,to}` · `rect {at,width,height}` (4 lines bottom→right→top→left,
    indices i..i+3) · `circle {center,radius}` · `arc {center,radius,start,end deg}` · `point {at}` ·
    `polyline {points,closed}`; `construction:true` = construction geometry.
  - `constraints`: `{type, args:[...]}` (args = the rest of `Sketcher.Constraint(type, *args)`) or named
    shorthand: `Coincident {a,b}` · `Horizontal`/`Vertical {geo}` · `DistanceX`/`DistanceY {geo,pos,value}` ·
    `Radius` · `Equal` · `Parallel` · `Perpendicular` · `Tangent` · `PointOnObject` · `Block`; optional `name`.
  - Receipt: solve code / DoF / FullyConstrained / conflicting · redundant · partially_redundant · malformed
    indices (0-based) / closed / area (Wire → `Part.Face`) / bbox / geometry + constraint listings with index.
    Readable states: 全约束 / 欠约束（DoF N）/ 过约束 / 冲突 / 冗余 / 畸形 / 求解错误.
- `lib/scripts.js`: `sketchScript`, `sketchConstraintSpec`.
- Tests: unit 48 → 61; e2e adds 9k: rect 4 lines → DoF 16 → 11 constraints → solve 0 / DoF 0 → set_datum
  20→40 (area 1200) → back (600) → delete DistanceY (DoF 1) → re-add named → set by name (`40 mm`, area 800)
  → conflicting DistanceX (solve -4, conflicting [9,11]) → delete → recover DoF 0 / area 600.
- Docs: README / DETAIL / SKILL / new `references/sketch.md` / ROADMAP / PLAN / BEHAVIOR_MATRIX / locale.
- `docs/PLAN.md`: P4 marked done.
- Tool count: **31** — v0.13.0 actually registered 30 tools (docs said 29, off-by-one); + `fc_sketch` = 31.

### Notes (FreeCAD 26.3)
- `sk.solve()` is NOT DoF: 0 success / -1 solver error / -2 redundant / -3 conflicting / -4 over-constrained /
  -5 malformed. DoF is `sk.DoF`; fully constrained = solve 0 and DoF 0. After `delConstraint` DoF can be
  stale until `solve()` runs again.
- `sk.ConflictingConstraints` / `RedundantConstraints` are 1-based (observed [10,12] = 0-based #9/#11);
  the plugin subtracts 1 so the receipt matches its own 0-based constraint listing.
- `sk.Shape` is a Wire, not a Face → `Shape.Area == 0`; area = `Part.Face(wire).Area` summed over closed
  wires. `doc.recompute()` is needed after addGeometry / addConstraint before reading `Shape`.
- Origin = `Coincident(geo, pos, -1, 1)`; `renameConstraint(i, name)` then `setDatum(name, value)`; float
  values: mm for lengths, radians for angles; `App.Units.Quantity("30 mm")` also accepted.
- Empty sketch: solve 0 / DoF 0 / FullyConstrained True (receipt labels it 空草图).

## [0.13.0] - 2026-12-19

### Added
- `fc_audit_mesh` (read-only): mesh quality gate for 3D printing — meshes a Part Shape (or reads a
  Mesh::Feature's `.Mesh`, or an STL path) and reports solid (watertight) / non-manifold /
  self-intersections / invalid points / corrupted facets / invalid neighbourhood / non-uniform
  orientation / components / facets / points / edges / volume / area / avg_wall_mm → verdict
  PASS / FAIL / ERROR. `object` (default all Shape/Mesh objects), `path` (STL), linear/angular deflection.
- `fc_mesh_repair` (write): repairs a Part Shape / Mesh::Feature mesh (removeDuplicatedPoints →
  removeInvalidPoints → removeNonManifolds → fixSelfIntersections → harmonizeNormals → fillupHoles →
  removeDuplicatedFacets) and stores the result as a new Mesh::Feature (default `<object>_repaired`);
  before/after audit in the receipt; optional `path` writes an STL. Tool count 28 → 29.
- `lib/scripts.js`: `meshAuditScript`, `meshRepairScript`, shared `MESH_SNAPSHOT_PY`.
- Tests: unit 44 → 48; e2e adds 9j (bad mesh: removeFacets → FAIL → repair → PASS → audit PASS).
- Docs: README/DETAIL/SKILL/new `references/mesh-audit.md`/ROADMAP/PLAN/BEHAVIOR_MATRIX/locale.
- `docs/PLAN.md`: P3 marked done.

### Notes (FreeCAD 26.3)
- `MeshPart.meshFromShape(...)` returns a `Mesh.MeshObject`; checks: `isSolid()`,
  `hasNonManifolds()`, `hasSelfIntersections()`, `hasInvalidPoints()`, `hasCorruptedFacets()`,
  `hasInvalidNeighbourhood()`, `hasNonUniformOrientedFacets()`, `countComponents()`.
- A broken mesh: `removeFacets([0])` → `isSolid()` False, facets 11; `fillupHoles(1000, 0)` restores
  12 facets / `isSolid()` True.
- `Mesh::Feature` has no `.Shape` (only `.Mesh`); read STL via `Mesh.Mesh(path)`.
- Thin-wall: no reliable automatic check; `avg_wall_mm = 2V/A` is a heuristic only (not in verdict).

## [0.12.0] - 2026-12-19

### Added
- `fc_export_dxf`: export a document object's Shape edges (3D) or a TechDraw view's 2D visible
  edges to DXF (AC1014) via `Import.writeDXFShape(shapes, path, 14, usePolyline)` — for CAM /
  laser cutting. `objects` (default all Shape objects), `view` (DrawViewPart → 2D visible edges),
  `path` (default auto-named to exportsDir), `use_polyline` (LWPOLYLINE instead of LINE).
  Receipt: path / bytes / md5 / doc / objects / view / lines / has_entities. Tool count 27 → 28.
- `lib/scripts.js`: `dxfExportScript`.
- Tests: unit 40 → 44; e2e adds 9i (`dxf`: Shape → 9364 B / LINE 24; `dxf_2d`: view → 5676 B / LINE 4).
- Docs: README/DETAIL/SKILL/techdraw reference/ROADMAP/PLAN/BEHAVIOR_MATRIX/locale updated.

### Spike conclusion (FreeCAD 26.3)
- `TechDrawGui` has no DXF export (only `exportPageAsPdf` / `exportPageAsSvg`).
- `Import.export(objs, "x.dxf")` raises `FileNotFoundError` (external converter path, unusable).
- `Import.writeDXFShape(shapes, path, 14, usePolyline)` works; keyword args are rejected
  (`TypeError: takes no keyword arguments`) → positional only. `Import.writeDXFObject` also works.

## [0.11.0] - 2026-12-19

### Added
- `fc_techdraw_dimension`: add a TechDraw dimension (`DrawViewDimension`) to an existing page's
  projection view — `Distance` (single edge → edge length; two vertices → point distance),
  `DistanceX` / `DistanceY` (two vertices), `Radius` / `Diameter` (circular edge), `Angle` (two
  edges), `Angle3Pt` (three vertices). `refs` = 0-based subelement names (Edge0 / Vertex0);
  `x`/`y` = text position on page (optional; auto-placed beside the dimension geometry);
  `format` (FormatSpec, default `%.2w`), `measure_type` (Projected | True), `label`.
  Receipt: name / type / value (mm) / text / page / view / x / y.
- `fc_techdraw_export` gains `page`: export an existing page (no new page/view; ignores
  objects/views/scale/title/template) — the re-export step after adding dimensions.
- `lib/scripts.js`: `techDrawDimensionScript` + `techDrawScript` pageName support.
- Tests: unit 36 → 40; e2e adds 9h-4 (dimension value 20 + re-export SVG text "20").
- Docs: README/DETAIL/SKILL/ROADMAP/PLAN/BEHAVIOR_MATRIX updated; tool count 26 → 27.

### Notes (FreeCAD 26.3)
- Subelement names are 0-based in this build: `Edge0`, `Vertex0` (box front view has Edge0..3,
  Vertex0..3; cylinder top view's circular edge = Edge0).
- `dim.getRawValue()` returns mm (float); `dim.getText()` returns the formatted text.
- `dim.X/Y` are page coordinates; `getLinearPoints()`/`getArcPoints()` are view-local
  (add `view.X/Y`). `view.X` is a Quantity — take `.Value` before adding a float
  (`Quantity::operator +(): Unit mismatch` otherwise).
- `getVisibleEdges()` is empty until the page has been opened in the GUI
  (`doubleClicked` + `updateGui`).

## [0.10.1] - 2026-12-19

### Fixed
- **fc_rt_see empty receipt after TechDraw export / reload**: after `vp.doubleClicked()` (TechDraw) or
  document reload, FreeCAD's active MDI subwindow can be a TechDraw page
  (`TechDrawGui::MDIViewPage`), whose activeView has no `saveImage` → addon's
  `get_displayed_3d_view()` returns None → `fc_rt_see` returned an empty receipt.
  - `techDrawScript` now calls `FreeCADGui.activateView("Gui::View3DInventor", False)` after
    export (both success and error paths) to restore the 3D view.
  - `fc_reload_document` now switches back to the 3D view after a successful reload.
  - `fc_rt_see`, when it gets an empty receipt, now auto-heals: runs `activate3DViewScript()`
    (activateView + updateGui) and retries the screenshot once; the success text notes
    "活动视图已自动切回 3D".
  - The empty-receipt error text is now specific (active subwindow is a TechDraw page / Start page /
    spreadsheet page; no open document; doc_name not the active document) with the exact fix
    (`FreeCADGui.activateView("Gui::View3DInventor", False)` / `FreeCAD.setActiveDocument(...)`).
- `lib/scripts.js`: new `activate3DViewScript()` (prints `FC_ACTIVATE3D_JSON` / `FC_ACTIVATE3D_ERR`).
- `tests/unit.mjs`: +2 assertions (activate3D script + techDraw restore call ordering) — 36 total.
- `tests/e2e.mjs`: after TechDraw export assert screenshot works; new 9h-3 block asserts the
  empty→heal→screenshot path (page active → screenshot empty → activate3DViewScript → screenshot restored).

## [0.10.0] - 2026-12-19

Engineering-hardening release (no new tools; count stays 26), borrowing patterns from
dsh-blender-plugin.

### Added
- **Return-channel lossless-JSON gate**: every `fc_*` tool's execute now passes through
  `losslessSanitize` at a single exit (`lib/sanitize.js`, wrapped by `reg()`). Non-lossless values
  (undefined / NaN / Infinity / -0 / function / symbol / bigint) are sanitized with an annotation
  on `text` + `console.warn`, so one bad field can't make the whole tool channel unusable.
  Exceptions are caught and folded into a readable receipt (pointing at `fc_health`).
- **Daemon watchdog**: every 30s probe existing persistent daemons (`pingDaemons` in `lib/rpc.js`);
  a hung daemon (no response in 3s) is retired for lazy rebuild. Addon-unreachable-but-daemon-alive
  is not mistaken for hung.
- **Per-tool registration isolation**: a single tool's `defineTool` / register failure is logged,
  not fatal to the remaining tools (degrade rather than disappear).
- `docs/AI-INSTALL.md` (AI install prompt) + `docs/INTEGRATION.md` (host-integration contract).

### Changed
- `__internals` test seam expanded (`losslessSanitize` / `capText` / `renderOne` / `asRecord`) so
  unit tests can assert "every receipt passes the host lossless-JSON gate".
- `freecad-modeling` skill: restructured for progressive disclosure — the core pipeline stays in
  `SKILL.md`; the deep branch-specific content (FEM recipe, TechDraw lessons, spatial-comment
  lifecycle, async `commit(fn)` contract) moved to `skills/freecad-modeling/references/` and is
  read on demand, cutting the always-loaded skill body. Description sharpened (one trigger per
  branch); pipeline steps now carry explicit completion criteria; guardrail wording flipped to
  positive instructions.
- `docs/ROADMAP.md`: added an engineering-discipline subsection (TDD seams, tight debug loop,
  two-axis review) to the dev/test flow, adapted from mattpocock/skills.

## [0.9.0] - 2026-12-19

### Added
- `fc_techdraw_export`: produce a 2D engineering drawing from a 3D model via TechDraw —
  creates a drawing page (default ISO A4-landscape template `ISO/A4_Landscape_TD.svg`, with
  drawing border + title block) with projection view(s) and exports to PDF or SVG, closing the
  engineering-delivery loop (STEP for CAM, PDF for review / sign-off). Auto-fills the title
  block (title / date / scale). `views` picks directions (front/back/top/bottom/left/right/iso;
  multiple spread horizontally); `scale` auto or custom; `title` and `template` selectable.
  Tool count 25 → 26.
- `lib/scripts.js`: `techDrawScript` — the TechDraw page/view/export recipe. Hard-won lessons
  (FreeCAD 26.3): the page must be opened in the GUI (`ViewObject.doubleClicked`) and the
  scene flushed (`Gui.updateGui`) before export, else PDF raises `OSError Access violation`
  and SVG's `DrawingContent` comes out empty; view `X`/`Y` must be set *after* `addView`, or
  every view stacks at the page centre; and the title block's `EditableTexts` fails to *read*
  (`UnicodeError UTF8 conversion failure`) but assigns fine — so the script writes FC-Title /
  FC-Date / FC-SC directly without reading.
- SKILL: TechDraw section (delivery-loop positioning, the GUI-open / updateGui lesson, no DXF).

### Notes
- TechDrawGui in FreeCAD 26.3 exposes only `exportPageAsPdf` / `exportPageAsSvg` — no DXF.
- The tool adds Page/Template/View objects to the document (TechDraw drawings live in the
  document). The title block is auto-filled (title / date / scale); dimensioning is not
  automated in this release (manual / future).

## [0.8.0] - 2026-12-19

### Added
- Spatial-comment tools: `fc_comment_create` / `fc_comment_list` / `fc_comment_update` /
  `fc_comment_delete` / `fc_comment_confirm` — wrap the five FreeCADMCP `spatial_comment`
  RPC methods the plugin previously left unwrapped. Comments render as numbered 3D markers
  in the viewport and persist in a per-document sidecar. Lifecycle is
  `open → resolution_proposed → resolved`: `fc_comment_update` can only *propose* a
  resolution; final resolution goes through `fc_comment_confirm` (the addon intends that
  step for user confirmation — the tool description carries the caveat). All five methods
  are in the addon's `BLOCKED_METHODS`, so restricted-mode denials fold into friendly
  receipts. Tool count 20 → 25.

## [0.7.0] - 2026-12-18

### Added
- Parts-library tools: `fc_parts_list` / `fc_part_insert` (browse + mergeProject insert;
  path-escape rejected).
- `fc_reload_document`: reopen a document to pick up external (freecadcmd) file changes.
- `fc_export`: added the `3mf` format and tunable STL mesh precision
  (`linear_deflection` / `angular_deflection`).

## [0.6.0] - 2026-12-18

### Added
- `fc_health` now reports persistent-daemon status, FEM toolchain probe (ccx / gmsh
  availability via `femProbeScript`), and parts-library availability.
- `fc_rt_see` frame de-duplication: an identical screenshot skips re-attaching the
  image (saves vision tokens); `force=true` re-attaches regardless.
- `lib/rpc.js` exports `channelStatus()` for channel diagnostics.

### Changed
- **Daemon is now concurrent**: each RPC request is handled in its own thread (the addon
  server is `ThreadingMixIn`, already concurrent). Non-GUI methods (`ping`,
  `get_rpc_status`, `get_async_status`, `get_task_status`, `get_parts_list`) are no longer
  blocked by a long-running `execute_code`. Measured: `ping` returns in ~3 ms while a 3 s
  GUI task runs (the previous serial daemon would wait ~2.7 s).

## [0.5.0] - 2026-12-18

### Added
- `fc_fem_run`: run a CalculiX FEM solve on an existing analysis container; returns
  vonMises / displacement summaries, node count, and result object name. Uses the
  CalculiX (`ccx.exe`) and Gmsh (`gmsh.exe`) binaries bundled with FreeCAD.
- SKILL: full FEM workflow section (analysis container → material → gmsh mesh →
  constraints → solve), including the ConstraintForce "Force + References + Direction"
  lesson learned from real runs.

## [0.4.0] - 2026-12-18

### Added
- Persistent daemon channel (`runtime/fc_rpc_daemon.py`, line-JSON protocol, id
  correlation) with one-shot spawn fallback. Warm calls drop from ~200–400 ms to ~4 ms.
- `fc_snapshot` / `fc_restore`: document backup points (saveCopy) and rollback with an
  automatic `pre_restore` safety snapshot.

### Fixed
- Daemon double pending-delete starved `resolve` (caller hung forever).
- Daemon child handle now `unref`'d so short-lived scripts exit cleanly.
- `pyLit` hoisted to module scope (snapshotScript ReferenceError).

## [0.3.0] - 2026-12-18

### Added
- Structured object tools: `fc_obj_create` / `fc_obj_edit` / `fc_obj_delete` /
  `fc_obj_get` (wired to the addon object_factory + property_mapper: transaction
  rollback, validity check, restricted-mode policy).
- `fc_selection`: read the user's current GUI selection anchor.
- `fc_task_status`: poll a synchronous GUI task by `task_id` (completes the
  `fc_rt_do` timeout guidance loop).

## [0.2.0] - 2026-12-18

### Added
- `fc_rt_do_async` / `fc_rt_job`: background-thread execution for heavy OCCT work
  (addon `execute_code_async` / `get_async_status`), with the `commit(fn)` thread-safe
  write pattern documented in the SKILL.
- SKILL: async execution SOP and the persistent `_EXEC_NAMESPACE` feature.

### Changed
- `fc_export`: path-extension/format consistency check; friendly receipt when the
  document does not exist.
- `lib/rpc.js` hygiene: cached Python discovery, safer killer ordering, stderr tail on
  failure receipts.

## [0.1.1] - 2026-12-18

### Added
- `fc_rt_do` timeout receipts extract `task_id` and guide polling before retry.
- 16 KB receipt text cap (prevents script print floods).
- `fc_health` reports access policy and configuration restart status.
- `tests/e2e.mjs` full-chain assertions.

## [0.1.0] - 2026-12-18

### Added
- Initial release: 6 tools (`fc_health`, `fc_scene_info`, `fc_rt_do`, `fc_rt_see`,
  `fc_audit`, `fc_export`) + bundled `freecad-modeling` skill.
- Channel: Node → bundled Python XML-RPC helper → FreeCADMCP addon (127.0.0.1:9875).
