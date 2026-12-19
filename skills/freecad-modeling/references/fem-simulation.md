# FEM 仿真（fc_fem_run）：CalculiX 求解

> 做结构仿真（应力 / 位移）时读这份。FreeCAD 的差异化能力——结构仿真。
> CalculiX（ccx）与 gmsh 是 **FreeCAD 自带二进制**（`bin/ccx.exe`、`bin/gmsh.exe`），无需另装。
> 整套模型都用结构化工具（`fc_obj_create`）搭，已实测跑通。

## 完整配方（6 步）

```
# 1) 试件（Part 几何）
fc_rt_do: box = doc.addObject("Part::Feature", "Box"); box.Shape = Part.makeBox(10,10,10); doc.recompute()
# 2) 分析容器
fc_obj_create: type=Fem::AnalysisPython, name=Analysis, properties={}
# 3) 材料（带单位字符串）
fc_obj_create: type=Fem::MaterialCommon, analysis=Analysis,
    properties={"Material": {"Name": "CalculiX-Steel", "YoungsModulus": "210000 MPa", "PoissonRatio": "0.30", "Density": "7900 kg/m^3"}}
# 4) 网格（gmsh 自动划；Part = 试件对象名）
fc_obj_create: type=Fem::FemMeshGmsh, analysis=Analysis,
    properties={"Part": "Box", "CharacteristicLengthMax": 3.0}
# 5) 约束
fc_obj_create: type=Fem::ConstraintFixed, analysis=Analysis,
    properties={"References": [{"object_name": "Box", "face": "Face1"}]}
fc_obj_create: type=Fem::ConstraintForce, analysis=Analysis,
    properties={"Force": "100 N", "References": [{"object_name": "Box", "face": "Face6"}],
                "Direction": {"object_name": "Box", "face": "Face2"}}
# 6) 求解 → vonMises max/min MPa、位移 max/min mm、节点数、结果对象名
fc_fem_run: doc=..., analysis=Analysis
```

## 实测经验（别重踩）

- **ConstraintForce 三件套缺一不可**：Force（带单位）+ **References（施力面）** + Direction（方向参考）。
  缺 References 前置检查报 "has empty references"——最容易踩的坑。
- 材料 / 力的单位是带单位字符串（`"210000 MPa"`、`"100 N"`），裸数字会被拒。
- 求解器缺失会自动补（CalculiX 对象）；失败回执带 working_dir（.inp/.dat/.frd 在里面，排查求解问题看它）。
- 求解占 GUI 线程；长求解显式给 timeout（秒）。
- Face 编号（Face1..Face6）不保证固定语义；上约束前用 `fc_rt_see` 或 print BoundBox 确认哪面是哪面。