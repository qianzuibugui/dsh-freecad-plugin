# dsh-freecad-plugin

[中文](README.md) · English

**Let the AI operate FreeCAD on your own computer directly, turning a one-sentence request into a manufacturable, recomputable mechanical-part engineering package.**

Not an "AI writes code, you run it" bridge — the AI itself draws constrained sketches, pads and pockets, changes parameters and recomputes, audits the model, and exports manufacturing files. The whole loop is closed, and it can roll back when things go wrong.

```
You: "Make a Ø80×10 flange, a Ø20 through-hole in the center,
      4× Ø6 bolt holes on a Ø60 bolt circle."

The AI calls, in order:
  fc_spreadsheet      Build the parameter table (outer_d=80 / thickness=10 / bore_d=20 / pcd=60 / bolt_d=6)
  fc_sketch           Draw the outer-circle sketch (radius bound to outer_d/2)
  fc_partdesign       Pad 10mm → pocket the Ø20 through-hole → pocket the Ø6 bolt holes
  fc_rt_do            Polar pattern ×4 (PartDesign::PolarPattern)
  fc_spreadsheet      Change outer_d 80→100 → recompute → volume 45993 → 74267 mm³ (parameter-linkage check)
  fc_audit            solid-ok (it is a solid body)
  fc_audit_mesh       PASS (watertight, no self-intersections, no non-manifold)
  fc_export           STEP + STL

You get: STEP (engineering exchange) + STL (3D printing), each file with path / bytes / md5 checksums.
```

This chain is not a demo script — it is a real end-to-end test (segment 12) inside `tests/e2e.mjs`,
run on every release; all green means it passes. Volume assertions are precise to two decimal places
of the analytic value (π·(R²−r²)·t).

---

## What it can do for you

Grouped by what you want to do, not by tool-name piles:

| If you want to… | Use |
|---|---|
| **See what state FreeCAD is in** | `fc_health` (connectivity self-check) · `fc_scene_info` (open documents) · `fc_obj_get` (dimensions of a part) · `fc_selection` (what you selected) · `fc_rt_see` (screenshot to see how it looks) |
| **Draw constrained sketches** (the foundation of parametric design) | `fc_sketch`: draw geometry + add constraints + solve; the receipt tells you DoF / fully-constrained / which constraints conflict |
| **Build a parameter table; change one number to drive the whole model** | `fc_spreadsheet`: cells + alias + formulas; bind object properties to aliases |
| **Solid modeling** (pad / pocket / fillet / chamfer / pattern) | `fc_partdesign`: Pad / Pocket / Fillet / Chamfer / Pattern; failures roll back the transaction automatically, leaving no garbage |
| **Run Python directly** (for things the dedicated tools don't cover) | `fc_rt_do` (sync) · `fc_rt_do_async` (heavy work goes background; the UI never blocks) |
| **Edit a single object** | `fc_obj_create` / `fc_obj_edit` / `fc_obj_delete` (transaction rollback + validity check) |
| **Check whether the model is usable** | `fc_audit` (BRep audit: solid-ok / shell / invalid) · `fc_audit_mesh` (mesh audit: watertight / self-intersection / non-manifold → PASS/FAIL) · `fc_mesh_repair` (fix it) |
| **Produce manufacturing files** | `fc_export` (STEP/STL/GLB/3MF, tunable STL precision) |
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
to know how these 30 tools work, in which order, and which pitfalls to avoid (see below).

---

## How the AI learns these 30 tools

The plugin ships one skill: **`freecad-modeling`**. It does not stuff full manuals of all
30 tools into the AI's context (that would blow it up); it uses **progressive disclosure**:

- **SKILL.md** (always resident): four iron rules + the full pipeline SOP (health check → task card →
  mm units → modeling → viewport check → audit → FEM → export) + a tool quick-reference.
- **references/** (7 files, read only when the matching branch is reached):
  `sketch.md` (constrained-sketch recipes) · `spreadsheet.md` (parameter tables) ·
  `partdesign.md` (feature trees) · `fem-simulation.md` (the full FEM recipe) ·
  `mesh-audit.md` (mesh audit and repair) ·
  `spatial-comments.md` (comment lifecycle) · `async-execution.md` (background-execution contract).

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
| Pure functions | `tests/unit.mjs` | **78 assertions**: correctness of generated script strings (pyLit / branches / precision / marker lines) + skill parsing + the egress sanitization gate + a py_compile syntax gate for every generated script | No, seconds |
| Tool surface / docs | `tests/host.mjs` + `tests/docs.mjs` | **11 + 11 assertions**: 30-tool registration contract / argument validation / timeout budgets; README / SKILL / locale / package / matrix consistent with the tool surface | No, seconds |
| End-to-end | `tests/e2e.mjs` | **Full flow** against a real FreeCAD: modeling / audit / four-format export / async / object CRUD / FEM / snapshot restore / comments / mesh / sketch / parameter table / feature tree / pattern+chamfer / **full flange-package acceptance (through the tool layer)** | Yes, 2–4 minutes |
| Behavior matrix | `tests/BEHAVIOR_MATRIX.md` | One table tracing "every tool → underlying method → which tests cover it"; **no uncovered tool allowed** | — |

**A few engineering details:**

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

---

## Tool list (30 = 11 read + 19 write)

### Diagnostics / read-only (11)

| Tool | Description |
|---|---|
| `fc_health` | RPC reachability, addon/protocol version, daemon state, FEM toolchain, parts library, Python path — locates the broken layer in one call |
| `fc_scene_info` | Open documents + per-document object counts / type distribution / first 15 names |
| `fc_rt_see` | Active-viewport screenshot (standard views / focus object) → image attachment; frame dedup |
| `fc_audit` | Shape-object audit: valid / solids / volume / area / bounding box / face count → solid-ok / shell / invalid |
| `fc_audit_mesh` | Mesh audit (quality gate before 3D printing): watertight / non-manifold / self-intersection / bad points / orientation → PASS / FAIL |
| `fc_obj_get` | Full object serialization (all properties / Placement / Shape / ViewObject) |
| `fc_selection` | Read your GUI selection anchor (object + subelement + pick point) |
| `fc_task_status` | Sync GUI-task polling (fetch the final result by task_id after an `fc_rt_do` timeout) |
| `fc_rt_job` | Async job state (running / done / failed + traceback) |
| `fc_parts_list` | Parts-library .FCStd listing |
| `fc_comment_list` | List spatial comments (resolved ones hidden by default) |

### Execution / write (19)

| Tool | Description |
|---|---|
| `fc_rt_do` | Run Python on the GUI thread (print returned; optional timeout / rollback) |
| `fc_rt_do_async` | Run heavy work on a background thread (returns job_id immediately; document writes go through `commit(fn)`) |
| `fc_obj_create` / `fc_obj_edit` / `fc_obj_delete` | Structured create / edit / delete objects (transaction rollback + validity check + restricted-mode policy) |
| `fc_export` | glb / step / stl / 3mf export (tunable STL precision); receipt includes path + bytes + md5 |
| `fc_snapshot` / `fc_restore` | Document backup point / rollback (saveCopy + open) |
| `fc_fem_run` | CalculiX FEM solve (vonMises / displacement summary) |
| `fc_part_insert` | Insert a part from the library |
| `fc_reload_document` | Reopen a document to pick up external changes |
| `fc_comment_create` / `update` / `delete` / `confirm` | Spatial comments: 3D markers + sidecar persistence; open → proposed → resolved |
| `fc_mesh_repair` | Mesh repair (fill holes / dedupe / normals → a new Mesh::Feature) |
| `fc_sketch` | Sketcher constrained sketches: create / add (geometry + constraints) / set_datum / delete_constraint / status → solve code + DoF + fully-constrained check + area |
| `fc_spreadsheet` | Parameter tables: create / set (cells + alias + formulas) / status / bind (object property ← expression) / unbind |
| `fc_partdesign` | Feature tree: create_body / add_feature (pad / pocket / fillet / chamfer / pattern) / status; failures roll back the transaction |

---

## Configuration (the `config` block in cordis.patch.yml, all optional)

| Key | Default | Meaning |
|---|---|---|
| `rpcHost` | `127.0.0.1` | Addon RPC address |
| `rpcPort` | `9875` | Addon RPC port |
| `python` | auto-detected | Absolute path of the Python interpreter (probe order: config.python → FC_PYTHON → common install paths → PATH) |
| `exportsDir` | `~/Documents/freecad-exports` | Landing directory for `fc_export` when no path is given |

---

## Documentation

| File | For whom |
|---|---|
| [`docs/LIMITATIONS.md`](docs/LIMITATIONS.md) | **Known limitations and "what this is not"** — read before relying on exports or filing bugs |
| [`docs/ROADMAP.md`](docs/ROADMAP.md) | **Development guide and roadmap** — direction, done, next, **pitfalls hit (§4)**, dev/test workflow |
| [`docs/PLAN.md`](docs/PLAN.md) | Phased development plan (P1–P8) — deliverables, acceptance criteria, status tracking |
| [`docs/DETAIL.md`](docs/DETAIL.md) | Architecture, prerequisites, troubleshooting, tools and configuration |
| [`docs/INTEGRATION.md`](docs/INTEGRATION.md) | Host integration contract (egress sanitization gate / daemon supervision / registration isolation) |
| [`docs/AI-INSTALL.md`](docs/AI-INSTALL.md) | Install guide written for AI |
| [`CHANGELOG.md`](CHANGELOG.md) | Per-version changes (v0.1.0 → v2.0.0) |
| `skills/freecad-modeling/SKILL.md` | Modeling / FEM / delivery SOP (the AI's operations manual) |
| `tests/BEHAVIOR_MATRIX.md` | Test-coverage traceability |

---

## License

BSD-3-Clause (see [`LICENSE`](LICENSE)).
