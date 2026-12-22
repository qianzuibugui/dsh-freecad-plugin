/**
 * dsh-freecad-plugin —— 统一回执信封（v2.8.0）。
 *
 * 背景（2026-12-19 竞品调研，见 default-workspace/插件市场调研与对比-20261219.md）：
 * dsh-cad-studio / dsh-cad-freecad 的工具回执统一带 `ok` 与机器可读 `code`，
 * 提示词可以按 code 分支，而不是去匹配中文文本（「✗ …」「总体: FAIL」）。
 *
 * 本模块把同样的契约加到全部 fc_* 工具上（工具面以 lib/tool-specs.js 的 TOOL_ORDER 为准），且**不改原有 text**（向后兼容）：
 *   { ok: boolean, code: string, text: string, ...原字段, error?: { code, message, details? } }
 *
 * 语义：
 *   - ok：这次调用是否成功（能按结果继续）。参数错 / RPC 错 / 脚本错 / 质量门 FAIL → false。
 *     查询类工具（fc_rt_job / fc_task_status / fc_audit*）报告被查询对象失败时 ok 仍可为 true——
 *     因为「查询成功」与「被查的东西没问题」是两件事；结论看 code / text。
 *   - code：结果码，稳定的大写蛇形；失败时与 error.code 相同；成功是 OK 或子状态码（如 AUDIT_PASS）。
 *   - error：仅 ok=false 时出现；message 是短原因（text 第一行），details 附可机读上下文
 *     （task_id / job_id / solve / dof / mutation_outcome）。
 *   - text：原来的中文渲染，原样保留。
 *
 * 分类在 guardToolExecute 的统一出口做（纯函数、无 IO，可单测）；
 * 模型看到的文本由 tool-specs.js 的 renderOne 追加一行 `envelope: ok=… · code=…`。
 */

export const ENVELOPE_VERSION = 1;

/**
 * 结果码目录：code → { ok, summary }。
 * ok=true 的是成功 / 子状态码，ok=false 的是失败码（与 error.code 一致）。
 */
export const CODES = Object.freeze({
    // ── 成功 / 子状态 ──
    OK: { ok: true, summary: '调用成功' },
    AUDIT_PASS: { ok: true, summary: '几何体检 PASS：全部为有效实体' },
    AUDIT_WARN: { ok: true, summary: '几何体检 WARN：有非实体对象（shell / surface）' },
    MESH_PASS: { ok: true, summary: '网格体检 PASS' },
    DELIVER_PASS: { ok: true, summary: '交付包 PASS：audit + mesh 全过，step/stl 已导出并回读校验，manifest 已写' },
    DELIVER_VERIFY_PASS: { ok: true, summary: '交付校验 PASS：manifest 与导出文件存在且 bytes / md5 / sha256 一致' },
    ENCLOSURE_PASS: { ok: true, summary: '外壳生成 PASS：fit / holes / snap / audit / mesh 五关判据全过' },
    CAM_PASS: { ok: true, summary: 'CAM 平面立铣 PASS：刀路已算（compute）/ 包络合规（bounds）/ G-code 已落盘（post，若请求）' },
    SKETCH_UNDERCONSTRAINED: { ok: true, summary: '草图 solve 0 但仍有自由度（欠约束）' },
    LAUNCH_READY: { ok: true, summary: 'FreeCAD 已在运行且 addon RPC 就绪' },
    LAUNCHED_READY: { ok: true, summary: 'FreeCAD 已拉起且 addon RPC 就绪' },
    NO_DOCUMENTS: { ok: true, summary: '没有打开的 FreeCAD 文档（查询成功，列表为空）' },
    NO_SHAPES: { ok: true, summary: '没有带 Shape 的对象可体检（文档是空的）' },
    NO_MESH: { ok: true, summary: '没有可体检的网格' },
    NO_PARTS: { ok: true, summary: '零件库未安装或为空' },
    NO_JOBS: { ok: true, summary: '没有异步任务记录' },
    NO_TASKS: { ok: true, summary: '没有最近任务历史' },

    // ── 失败 ──
    INVALID_ARGS: { ok: false, summary: '参数缺失或非法：必填没给 / JSON 解析失败 / 枚举不认识 / 格式不支持 / 后缀不一致' },
    RPC_UNREACHABLE: { ok: false, summary: 'addon RPC 不可达：FreeCAD 没开、addon 没起或端口不对' },
    RPC_FAILED: { ok: false, summary: 'RPC 调用返回错误（addon 侧失败或超时）' },
    EXEC_FAILED: { ok: false, summary: '执行的 Python 报错 / 失败' },
    NO_RECEIPT: { ok: false, summary: '脚本没有产出回执（exec 可能报错）' },
    RECEIPT_PARSE_FAILED: { ok: false, summary: '回执 / 结果解析失败' },
    TIMEOUT_STILL_RUNNING: { ok: false, summary: 'GUI 线程任务超时但仍在跑（带 task_id，别重发）' },
    RESTRICTED_MODE: { ok: false, summary: 'addon 处于受限模式（restricted_mode），写操作被拒绝' },
    TRANSACTION_BLOCKED: { ok: false, summary: '文档事务阻塞（旧 addon 的粘性 HasPendingTransaction），先 fc_reload_document' },
    EXPORT_FAILED: { ok: false, summary: '导出失败' },
    EXPORT_VERIFY_FAILED: { ok: false, summary: '导出文件回读校验失败（文件已写出，但重开后不完整 / 无效 / 与源几何不一致）' },
    FEM_FAILED: { ok: false, summary: 'FEM 求解失败' },
    AUDIT_FAIL: { ok: false, summary: '几何体检 FAIL：有无效对象' },
    MESH_FAIL: { ok: false, summary: '网格体检 / 修复 FAIL（非流形 / 自交 / 不水密…）' },
    SPREADSHEET_FAILED: { ok: false, summary: 'Spreadsheet 操作失败 / 有错误单元格' },
    SHAPE_INVALID: { ok: false, summary: 'PartDesign 结果无效（Shape invalid / 无实体）' },
    SKETCH_OVERCONSTRAINED: { ok: false, summary: '草图过约束（solve -4）' },
    SKETCH_CONFLICT: { ok: false, summary: '草图约束冲突（solve -3）' },
    SKETCH_REDUNDANT: { ok: false, summary: '草图冗余约束（solve -2）' },
    SKETCH_MALFORMED: { ok: false, summary: '草图约束畸形（solve -5）' },
    SKETCH_SOLVE_ERROR: { ok: false, summary: '草图求解错误（solve -1）' },
    LAUNCH_NOT_RUNNING: { ok: false, summary: 'FreeCAD 未运行（端口无监听）' },
    LAUNCH_PORT_SILENT: { ok: false, summary: '端口有监听但 addon RPC 不应答' },
    LAUNCH_EXE_NOT_FOUND: { ok: false, summary: '找不到 FreeCAD.exe' },
    LAUNCH_SPAWN_FAILED: { ok: false, summary: 'spawn FreeCAD.exe 失败' },
    LAUNCH_TIMEOUT: { ok: false, summary: '拉起后等待 addon 就绪超时（端口没开）' },
    MEASURE_FAILED: { ok: false, summary: '测量 / 干涉检查失败（参数引用、几何读取或检查未完成）' },
    INTERFERENCE_FOUND: { ok: false, summary: '干涉检查发现重叠体积（质量检查未通过）' },
    ASSEMBLY_FAILED: { ok: false, summary: '装配操作失败（装配 / 零件 / 关节不存在，参数非法，或操作报错）' },
    ASSEMBLY_SOLVE_FAILED: { ok: false, summary: '装配求解失败（solve 返回非 0：冲突 / 过约束 / 冗余 / 没有固定件…）' },
    ASSEMBLY_DRIVE_FAILED: { ok: false, summary: 'drive 没生效：solve 返回 0 但实测关节值 ≠ 目标值（求解器没收敛到目标位形）' },
    ENCLOSURE_FAILED: { ok: false, summary: '外壳生成失败（构建 / 参数 / 回执解析）' },
    ENCLOSURE_FIT_FAILED: { ok: false, summary: '外壳判据未过：板子装不进内腔或安装孔距对不上（看 criteria.fit / criteria.holes）' },
    SNAP_NOT_ENGAGED: { ok: false, summary: '卡扣没锁住：抬盖测试全程无干涉，钩子没被卡肩挡下（看 criteria.snap）' },
    ENCLOSURE_AUDIT_FAILED: { ok: false, summary: '外壳几何体检 FAIL：Base / Lid 不是有效实体（看 criteria.audit）' },
    ENCLOSURE_MESH_FAILED: { ok: false, summary: '外壳网格体检 FAIL：非水密 / 非 manifold / 自交（看 criteria.mesh）' },
    // v2.15.0：fc_cam 平面立铣失败码（stage ∈ doc / model / geometry / compute / bounds / post / script）。
    CAM_FAILED: { ok: false, summary: 'CAM 平面立铣失败（看 error.details.stage：doc / model / geometry / compute / bounds / post / script）' },
    // v2.10.x：fc_headless 的失败码（此前 tool-specs 直接拼 HEADLESS_<KIND>，CODES 里没有 → 码表漂移）。
    HEADLESS_CHANNEL: { ok: false, summary: '无头通道不可用：找不到 freecadcmd.exe（设 config.freecadCmdExe 或确认 FreeCAD 已安装）' },
    HEADLESS_TIMEOUT: { ok: false, summary: '无头进程超时（已 kill；脚本可能只做了一半）' },
    HEADLESS_NO_RESULT: { ok: false, summary: '无头进程结束但没有产出 FC_HL_JSON 结果标记（脚本崩溃 / 没调 fc_hl_emit）' },
    HEADLESS_SPAWN: { ok: false, summary: 'spawn freecadcmd 失败' },
    HEADLESS_INTERNAL: { ok: false, summary: '无头通道内部异常（临时脚本写入失败等）' },
    SCRIPT_FAILED: { ok: false, summary: '无头脚本执行失败（脚本 fc_hl_emit ok:false 或抛异常）' },
    COMMENT_FAILED: { ok: false, summary: '空间注释操作失败' },
    OBJECT_FAILED: { ok: false, summary: '结构化对象操作失败' },
    NO_SELECTION: { ok: false, summary: '当前没有选择：让用户在 FreeCAD 里选中对象 / 面 / 边 / 点后重试' },
    TOOL_INTERNAL_ERROR: { ok: false, summary: '工具内部异常（guardToolExecute 兜底）' },
    TOOL_FAILED: { ok: false, summary: '未归类的失败（看 text）' },
    // v2.11.0：显式码补齐（fc_rt_see / fc_comment_* 的边界分支）。
    NO_VIEW: { ok: false, summary: '视口截图为空：活动子窗口不是 3D 视图、没有文档，或 doc_name 不是活动文档' },
    ATTACHMENT_FAILED: { ok: false, summary: '截图已拿到，但图片附件回传失败（宿主 attachments 服务不可用 / 不支持 image/png）' },
    // v2.12.0：fc_deliver 交付包失败码（任一步失败即停，manifest 保留失败现场）。
    DELIVER_OUTPUT_FAILED: { ok: false, summary: '交付包输出目录无法创建' },
    DELIVER_AUDIT_FAILED: { ok: false, summary: '交付中止：几何体检未通过（需 AUDIT_PASS）' },
    DELIVER_MESH_FAILED: { ok: false, summary: '交付中止：网格体检未通过（需每个目标 MESH_PASS）' },
    DELIVER_EXPORT_FAILED: { ok: false, summary: '交付中止：STEP/STL 导出或回读校验失败' },
    DELIVER_MANIFEST_FAILED: { ok: false, summary: '交付 manifest 写入失败（或编排依赖缺失）' },
    DELIVER_DRAWING_FAILED: { ok: false, summary: '交付中止：工程图（TechDraw PDF/SVG）导出失败' },
    DELIVER_VERIFY_FAILED: { ok: false, summary: '交付校验失败：manifest 不可读 / 非法 JSON / 字段缺失 / 文件或哈希不一致' },
});

/**
 * rpcCall 的失败回执（kind: connection / timeout / fault / internal / bad-request）→ 结果码。
 * v2.11.0：工具层显式映射，不再靠文本正则；connection = addon 不可达，其余 = 调用失败。
 */
export function rpcFailCode(r) {
    const k = r !== null && typeof r === 'object' ? String(r.kind ?? '') : '';
    return k === 'connection' ? 'RPC_UNREACHABLE' : 'RPC_FAILED';
}

/** 失败文本 → 结果码，按顺序匹配（先具体后笼统）。 */
const FAIL_RULES = [
    [/FreeCAD RPC 不可达/, 'RPC_UNREACHABLE'],
    [/仍在 GUI 线程运行|still_running/, 'TIMEOUT_STILL_RUNNING'],
    [/RESTRICTED_MODE/, 'RESTRICTED_MODE'],
    [/Finish the current document transaction/, 'TRANSACTION_BLOCKED'],
    [/没有产出回执|没有产出结果/, 'NO_RECEIPT'],
    [/回执解析失败|结果解析失败|回执格式异常|base64 解码失败/, 'RECEIPT_PARSE_FAILED'],
    [/导出回读校验失败/, 'EXPORT_VERIFY_FAILED'],
    [/检测到干涉/, 'INTERFERENCE_FOUND'],
    [/format 只支持|path 后缀与 format=|path 后缀/, 'INVALID_ARGS'],
    [/必填|需要|不是合法 JSON|必须是 JSON|不认识的 action|至少给一个|不一致|只支持|为空/, 'INVALID_ARGS'],
    [/调用失败|失败：/, 'RPC_FAILED'],
];

/** 文本没归类的失败：按工具 key 兜底（key 是 reg() 的 key，如 'fc-export'）。 */
const KEY_FAIL_CODES = {
    'fc-deliver': 'DELIVER_EXPORT_FAILED',
    'fc-export': 'EXPORT_FAILED',
    'fc-measure': 'MEASURE_FAILED',
    'fc-fem-run': 'FEM_FAILED',
    'fc-audit': 'AUDIT_FAIL',
    'fc-audit-mesh': 'MESH_FAIL',
    'fc-mesh-repair': 'MESH_FAIL',
    'fc-sketch': 'SKETCH_SOLVE_ERROR',
    'fc-spreadsheet': 'SPREADSHEET_FAILED',
    'fc-partdesign': 'SHAPE_INVALID',
    'fc-rt-do': 'EXEC_FAILED',
    'fc-rt-do-async': 'EXEC_FAILED',
    'fc-obj-create': 'OBJECT_FAILED',
    'fc-obj-edit': 'OBJECT_FAILED',
    'fc-obj-delete': 'OBJECT_FAILED',
    'fc-obj-get': 'OBJECT_FAILED',
    'fc-snapshot': 'EXEC_FAILED',
    'fc-restore': 'EXEC_FAILED',
    'fc-reload-document': 'EXEC_FAILED',
    'fc-part-insert': 'EXEC_FAILED',
    'fc-selection': 'EXEC_FAILED',
    'fc-comment-create': 'COMMENT_FAILED',
    'fc-comment-list': 'COMMENT_FAILED',
    'fc-comment-update': 'COMMENT_FAILED',
    'fc-comment-delete': 'COMMENT_FAILED',
    'fc-comment-confirm': 'COMMENT_FAILED',
    'fc-assembly': 'ASSEMBLY_FAILED',
    'fc-enclosure': 'ENCLOSURE_FAILED',
    'fc-cam': 'CAM_FAILED',
};

/** 从回执文本里抠出可机读的上下文（仅当存在时）。 */
function detailsFromText(t) {
    const d = {};
    let m = t.match(/task_id:\s*([^\s·,;)]+)/);
    if (m)
        d.task_id = m[1];
    m = t.match(/job_id:\s*([^\s·,;)]+)/);
    if (m)
        d.job_id = m[1];
    m = t.match(/solve\s*(-?\d+)/);
    if (m)
        d.solve = Number(m[1]);
    m = t.match(/DoF\s*(\d+)/);
    if (m)
        d.dof = Number(m[1]);
    m = t.match(/mutation:\s*([A-Za-z_]+)/);
    if (m)
        d.mutation_outcome = m[1];
    return d;
}

/**
 * 判定一份回执的 (ok, code)。纯函数：只看 key 与 text，不看其它状态。
 * @param {string} key reg() 的 key，如 'fc-export'
 * @param {string} text 工具回执的中文文本
 * @returns {{ ok: boolean, code: string }}
 */
export function classifyReceipt(key, text) {
    const t = String(text ?? '');

    // 1) 质检结论（调用成功 + 结论码）——文本里有「总体: …」「网格体检 …」。
    if (t.includes('总体: PASS'))
        return { ok: true, code: 'AUDIT_PASS' };
    if (t.includes('总体: WARN'))
        return { ok: true, code: 'AUDIT_WARN' };
    if (t.includes('总体: FAIL'))
        return { ok: false, code: 'AUDIT_FAIL' };
    if (t.includes('网格体检 PASS'))
        return { ok: true, code: 'MESH_PASS' };
    if (t.includes('网格体检 FAIL'))
        return { ok: false, code: 'MESH_FAIL' };

    // 2) fc_launch 的状态文本（lib/launch.js formatLaunchReport）。
    if (key === 'fc-launch') {
        if (t.startsWith('✓')) {
            if (t.includes('已启动'))
                return { ok: true, code: 'LAUNCHED_READY' };
            return { ok: true, code: 'LAUNCH_READY' };
        }
        if (t.includes('未检测到 FreeCAD.exe'))
            return { ok: false, code: 'LAUNCH_EXE_NOT_FOUND' };
        if (t.includes('spawn FreeCAD.exe 出错'))
            return { ok: false, code: 'LAUNCH_SPAWN_FAILED' };
        if (t.includes('未运行'))
            return { ok: false, code: 'LAUNCH_NOT_RUNNING' };
        if (t.includes('不应答'))
            return { ok: false, code: 'LAUNCH_PORT_SILENT' };
        if (t.includes('未监听'))
            return { ok: false, code: 'LAUNCH_TIMEOUT' };
    }

    // 3) fc_sketch 的 solve 状态（成功回执 + 结论码）。
    if (key === 'fc-sketch') {
        if (t.includes('欠约束'))
            return { ok: true, code: 'SKETCH_UNDERCONSTRAINED' };
        if (t.includes('过约束'))
            return { ok: false, code: 'SKETCH_OVERCONSTRAINED' };
        if (t.includes('冲突约束'))
            return { ok: false, code: 'SKETCH_CONFLICT' };
        if (t.includes('冗余约束'))
            return { ok: false, code: 'SKETCH_REDUNDANT' };
        if (t.includes('畸形约束'))
            return { ok: false, code: 'SKETCH_MALFORMED' };
        if (t.includes('求解错误'))
            return { ok: false, code: 'SKETCH_SOLVE_ERROR' };
    }

    // 4) 空状态：查询成功、结果为空。
    if (t.includes('没有打开的 FreeCAD 文档'))
        return { ok: true, code: 'NO_DOCUMENTS' };
    if (t.includes('没有带 Shape 的对象可体检'))
        return { ok: true, code: 'NO_SHAPES' };
    if (t.includes('没有可体检的网格'))
        return { ok: true, code: 'NO_MESH' };
    if (t.includes('零件库：未安装或为空'))
        return { ok: true, code: 'NO_PARTS' };
    if (t.includes('没有异步任务（'))
        return { ok: true, code: 'NO_JOBS' };
    if (t.includes('没有最近任务历史'))
        return { ok: true, code: 'NO_TASKS' };

    // 5) 失败文本（✗ 或 ⚠ 开头）：按规则归类，再按 key 兜底。
    if (t.startsWith('✗') || t.startsWith('⚠')) {
        for (const [re, code] of FAIL_RULES)
            if (re.test(t))
                return { ok: false, code };
        if (key && KEY_FAIL_CODES[key])
            return { ok: false, code: KEY_FAIL_CODES[key] };
        if (t.includes('调用失败') || t.includes('失败：'))
            return { ok: false, code: 'RPC_FAILED' };
        return { ok: false, code: 'TOOL_FAILED' };
    }

    // 6) 其余：成功（文本以 ✓ / ○ / ⏳ 开头，或纯信息性文本）。
    return { ok: true, code: 'OK' };
}

/**
 * 给一份工具回执套上信封。纯函数：不修改入参，返回新对象。
 * - value 不是「带 text 的普通对象」→ 原样返回（不猜测）。
 * - override 可强制 ok / code（guard 的异常兜底用 TOOL_INTERNAL_ERROR）。
 * - 已有显式 ok / code 时尊重它（未来工具可自己声明）。
 *
 * @param {string} key 工具 key（如 'fc-export'）
 * @param {*} value 工具 execute 的返回值（已消毒）
 * @param {{ ok?: boolean, code?: string }} [override]
 * @returns {*} 套好信封的值
 */
export function applyEnvelope(key, value, override) {
    if (value === null || typeof value !== 'object' || Array.isArray(value))
        return value;
    if (typeof value.text !== 'string')
        return value;

    const ov = override && typeof override === 'object' ? override : {};
    const hasOwnOk = typeof value.ok === 'boolean';
    const hasOwnCode = typeof value.code === 'string' && value.code.length > 0;

    let ok;
    let code;
    if (typeof ov.ok === 'boolean' || hasOwnOk)
        ok = typeof ov.ok === 'boolean' ? ov.ok : value.ok;
    if (typeof ov.code === 'string' || hasOwnCode)
        code = typeof ov.code === 'string' ? ov.code : value.code;
    if (ok === undefined || code === undefined) {
        const c = classifyReceipt(key, value.text);
        if (ok === undefined)
            ok = c.ok;
        if (code === undefined)
            code = c.code;
    }

    const out = { ...value, ok, code };
    if (!ok) {
        const text = String(value.text ?? '');
        const firstLine = text.split(/\r?\n/)[0].replace(/^[✗⚠✓○⏳]\s*/, '').trim();
        // v2.11.0：显式 details（工具层已知的机读上下文）优先于文本正则抽取；正则只作兜底。
        const explicit = value.details !== null && typeof value.details === 'object' && !Array.isArray(value.details)
            ? value.details : {};
        const details = { ...detailsFromText(text), ...explicit };
        out.error = {
            code,
            message: firstLine.slice(0, 300),
            ...(Object.keys(details).length ? { details } : {}),
        };
        delete out.details;
    }
    else {
        delete out.error;
    }
    return out;
}

/** 码表里是否有这个 code（测试 / 校验用）。 */
export function isKnownCode(code) {
    return Object.prototype.hasOwnProperty.call(CODES, code);
}
