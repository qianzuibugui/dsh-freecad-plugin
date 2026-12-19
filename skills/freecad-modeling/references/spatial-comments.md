# 空间注释（fc_comment_*）：3D 标记与解决方案流

> 在模型里做标记（干涉 / 待修 / 审批注记）时读这份。
> 注释在 FreeCAD 视口渲染成编号标记（open=橙、resolution_proposed=绿），随文档 sidecar 持久化（sidecar 路径在回执里）。

## 锚点四种给法（fc_comment_create 的 anchor）

- 不传 → 用 FreeCAD GUI 当前选择（先让用户选中对象 / 面 / 边 / 点）。
- `{"object_name":"Box"}` → 对象级（位置自动取包围盒中心）。
- `{"object_name":"Box","subelement":"Face1"}` → 子元素级（Face/Edge/Vertex + 编号）。
- `{"type":"point","position":{"x":0,"y":0,"z":0}}` → 自由点。

## 生命周期：`open → resolution_proposed → resolved`

- 建注释一律从 `open` 开始。
- `fc_comment_update` 只能把 status 设成 `open` 或 `resolution_proposed`（提出解决方案，方案写进 resolution_note）——**不能直接设 resolved**。
- `fc_comment_confirm` 才最终标记 resolved，且要求注释已是 resolution_proposed。
- ⚠ addon 的设计意图是「解决方案由用户在 FreeCAD UI 里确认」——AI 通常只应 propose；confirm 留给用户明确授权时代为执行，别擅自把用户的注释标成已解决。

## 示例

```
fc_comment_create:  doc=flange, text="这个孔位和轴干涉了", anchor={"object_name":"Shaft","subelement":"Face3"}
fc_comment_list:    doc=flange                       # 默认不含已解决；include_resolved=true 可含
fc_comment_update:  doc=flange, comment_id="…", status="resolution_proposed", resolution_note="把孔径放大 2mm"
fc_comment_confirm: doc=flange, comment_id="…"       # 用户授权后
fc_comment_delete:  doc=flange, comment_id="…"
```

**注意**：这 5 个方法都在 addon 的 BLOCKED_METHODS 里——受限模式下会被拒，回执会提示关闭受限模式后重试。