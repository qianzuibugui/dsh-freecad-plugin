# 网格体检 + 修复（fc_audit_mesh / fc_mesh_repair）

> 3D 打印交付前（导出 STL 之前）读这份。
> `fc_audit` 查 BRep（实体 / 体积 / isValid）；这里查**网格**质量：watertight / 非流形 / 自交 / 非法点 / 朝向。

## 体检：fc_audit_mesh（只读）

```
fc_audit_mesh: doc=flange, object=Flange          # Part Shape → 网格化 → 体检
fc_audit_mesh: doc=flange, object=MeshFeature      # Mesh::Feature → 直接体检它的 Mesh
fc_audit_mesh: path="…/part.stl"                  # 读 STL 文件体检（忽略 object / doc_name）
fc_audit_mesh: doc=flange                          # 不给 object → 文档里所有带 Shape / Mesh 的对象
```

- 返回字段：`solid` / `non_manifold` / `self_intersections` / `invalid_points` / `corrupted_facets` /
  `invalid_neighbourhood` / `non_uniform_oriented` / `components` / `facets` / `points` / `edges` /
  `volume_mm3` / `area_mm2` / `avg_wall_mm`。
- **verdict**：`PASS`（全部干净）/ `FAIL`（任一问题）/ `ERROR`。
- `avg_wall_mm = 2V/A`（启发式，仅供参考）；**薄壁没有专门的可靠检测**。
- `linear_deflection` / `angular_deflection` 控制 Shape→网格的精度（默认 0.1 / 0.5）。

## 修复：fc_mesh_repair（写）

```
fc_mesh_repair: doc=flange, object=BadMesh                       # → 新 Mesh::Feature BadMesh_repaired
fc_mesh_repair: doc=flange, object=Flange, name=Flange_mesh, path="…/flange.stl"
```

- 步骤：removeDuplicatedPoints → removeInvalidPoints →（有则）removeNonManifolds →
  （有则）fixSelfIntersections → harmonizeNormals →（非 solid 则）fillupHoles → removeDuplicatedFacets。
- 回执：`name`（新 Mesh::Feature 对象名）/ `source` / `steps` / `before` / `after` / `path`。
- `hole_length`（默认 1000）是 fillupHoles 的洞边长上限。
- 修完用 `fc_audit_mesh(object=新名)` 复核 → verdict `PASS`。

## 实测（FreeCAD 26.3）

- `MeshPart.meshFromShape(Shape=…, LinearDeflection=0.1, AngularDeflection=0.5, Relative=False)` 返回 `Mesh.MeshObject`。
- 检查方法：`isSolid()` / `hasNonManifolds()` / `hasSelfIntersections()` / `hasInvalidPoints()` /
  `hasCorruptedFacets()` / `hasInvalidNeighbourhood()` / `hasNonUniformOrientedFacets()` / `countComponents()`；
  计数 `CountFacets` / `CountPoints` / `CountEdges`；`Volume` / `Area`。
- 删一面（`removeFacets([0])`）→ `isSolid()` False、facets 11；`fillupHoles(1000, 0)` → 回 12 面、`isSolid()` True。
- `Mesh::Feature` 没有 `.Shape`（只有 `.Mesh`）；Part::Feature 有 `.Shape`。
- 读 STL：`Mesh.Mesh(path)`。
