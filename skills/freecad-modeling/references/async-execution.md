# 异步执行（fc_rt_do_async + fc_rt_job）：重活走后台线程

> 重活（大布尔 / 放样 / 大装配）超出 GUI 耐心，或 `fc_rt_do` 已超时时读这份。

## 用法

```
fc_rt_do_async: <code>              # 立即返回 job_id，不占 GUI 线程
fc_rt_job: job_id="job-…"           # 轮询：running / done / failed（+error/traceback）
```

## 线程安全契约（违反会卡死 FreeCAD，RPC 随之失联）

后台线程不在 GUI 线程上，不得直接碰文档与视图——赋 `obj.Shape`、`doc.recompute()`、`doc.addObject()`、`doc.save()`、`ViewObject` 都会与 GUI 线程竞争。写文档唯一正确姿势是注入的 `commit(fn)`（`fn` 跑在 GUI 线程）：

```python
import FreeCAD, Part
doc = FreeCAD.getDocument("flange")
base = doc.getObject("Flange").Shape                 # 读 shape：后台可以
fused = base.fuse(Part.makeBox(10,10,10)).removeSplitter()   # 慢活在这里算

def apply():                                          # 这个函数跑在 GUI 线程
    d = FreeCAD.getDocument("flange")
    o = d.getObject("Flange")
    o.Shape = fused
    d.recompute()

commit(apply)                                         # 阻塞到 GUI 线程执行完
```

## 持久命名空间

所有 `fc_rt_do` / `fc_rt_do_async` 调用共享同一个模块级命名空间（addon `_EXEC_NAMESPACE`）——这次调用定义的变量，下次调用（含换工具）直接可用，不用每次重新取文档。`commit` helper 也常驻其中（只在异步 worker 里调用才有意义）。

## print 不回传

异步 worker 的 `print()` 只留在 FreeCAD 控制台，不进回执。结果要么用 `commit` 写进文档，要么存变量、随后用 `fc_rt_do` print 出来核对。

## SOP

启动（`fc_rt_do_async`）→ `fc_rt_job` 轮询（running 就稍后再 poll，**别重复提交**）→ done 后 `fc_rt_see` 看一眼 + `fc_audit` 验收。