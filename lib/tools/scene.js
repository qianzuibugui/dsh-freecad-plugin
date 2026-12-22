/**
 * dsh-freecad-plugin —— 工具族：场景 / 执行 / 视口 / 任务状态（scene_info · rt_do · rt_see · rt_do_async · rt_job · task_status · selection）。
 *
 * v2.11.0 拆单体：从 lib/tool-specs.js 抽出；createToolSpecs 只负责组装。
 */
import { NL, T, HOST_MAX, DO_RPC_TIMEOUT, EXPORT_RPC_TIMEOUT, FEM_RPC_TIMEOUT, SEE_RPC_TIMEOUT, RELOAD_RPC_TIMEOUT, MEASURE_DEFAULT_TIMEOUT_S } from './_constants.js';
import { asRecord, invalidArgs, stillRunningResult, toAttachment, parseProps, parseJsonList, resolveExecTimeout, resolveMeasureTimeout, BOARD_PRESETS, enclosureVerdict, pick, capText, ANY_SCHEMA, renderOne } from './_shared.js';
import { formatExecResult, formatJob, formatTaskRecord, formatComment, commentErrorText, fmtSketchConstraint, fmtSketchGeometry, formatSketchStatus, fmtSheetCell, formatSpreadsheetStatus, formatSpreadsheetBind, formatPartDesignStatus, formatExportResult, formatMeasureResult, formatAssemblyInfo, formatEnclosure } from './_format.js';
import { ok, fail } from '../receipt.js';
import { rpcFailCode } from '../envelope.js';
import { createHash } from 'node:crypto';
import { activate3DViewScript } from '../scripts/doc.js';

export function registerScene(reg, env) {
    const { ctx, cfg, rpc, runHeadless, host, port, pythonCfg, exportsDirCfg, freecadExeCfg, freecadCmdCfg, headlessImpl, rpcImpl, downHint, lastSeeHashes } = env;

    // ─────────────────────────── 2) fc_scene_info ───────────────────────────
    reg('fc-scene-info', {
        name: 'fc_scene_info',
        description: "【FreeCAD 场景信息】列出所有打开的文档；每个文档给出对象数量、按类型分布与前 15 个对象名。建模前先跑它确认工作文档与已有对象，避免重名/重复建模。只读。",
        parameters: {},
        output: { schema: ANY_SCHEMA, render: renderOne },
        isConcurrencySafe: () => true,
        timeoutMs: T.scene,
        async execute() {
            const docs = await rpc('list_documents', [], 10000);
            if (!docs.ok)
                return fail(rpcFailCode(docs), '✗ list_documents 失败：' + String(docs.error) + NL + '修法: ' + downHint());
            const names = Array.isArray(docs.result) ? docs.result : [];
            if (names.length === 0)
                return ok('NO_DOCUMENTS', '没有打开的 FreeCAD 文档。先 fc_rt_do 跑 FreeCAD.newDocument("名字")，或告诉我文档名我来建。');
            const lines = ['打开文档 ' + names.length + ' 个: ' + names.join(', ')];
            for (const docName of names.slice(0, 5)) {
                const objs = await rpc('get_objects', [String(docName)], 15000);
                if (!objs.ok) {
                    lines.push('· ' + String(docName) + ': 对象清单获取失败 — ' + String(objs.error));
                    continue;
                }
                const list = Array.isArray(objs.result) ? objs.result : [];
                const byType = {};
                for (const o of list) {
                    const t = String(pick(asRecord(o), 'Type', 'type', 'TypeId') ?? '?');
                    byType[t] = (byType[t] ?? 0) + 1;
                }
                const shown = list.slice(0, 15)
                    .map((o) => String(pick(asRecord(o), 'Name', 'name') ?? '?'))
                    .join(', ');
                const typeLine = Object.entries(byType)
                    .map(([k, v]) => k.replace('Part::', '').replace('PartDesign::', 'PD:') + '×' + String(v))
                    .join(' ');
                lines.push(
                    '· ' + String(docName) + ': ' + String(list.length) + ' 个对象 [' + typeLine + ']' +
                    (list.length > 15 ? '（前 15: ' + shown + ' …）' : list.length ? '（' + shown + '）' : ''),
                );
            }
            if (names.length > 5)
                lines.push('…还有 ' + String(names.length - 5) + ' 个文档未展开');
            return ok('OK', lines.join(NL));
        },
    });

    // ─────────────────────────── 3) fc_rt_do ───────────────────────────
    reg('fc-rt-do', {
        name: 'fc_rt_do',
        description: "【FreeCAD 执行 Python】在 GUI 线程执行 Python 并等结果（print 随回执返回；命名空间含 FreeCAD / FreeCADGui / Part / Draft）。重活拆小或给 timeout；rollback=true 包事务失败回滚。写操作：改场景前先 fc_rt_see 截图。",
        parameters: {
            code: { type: 'string', description: '要执行的 Python 代码（多行可以；print 输出会回传）' },
            timeout: { type: 'number', description: '本次调用的 GUI 线程超时（秒），覆盖 addon 默认值；不传用默认' },
            rollback: { type: 'boolean', description: 'true = 包进事务、失败尝试回滚（默认 false）' },
        },
        output: { schema: ANY_SCHEMA, render: renderOne },
        isConcurrencySafe: () => false,
        timeoutMs: T.do,
        async execute(args) {
            const code = String(args.code ?? '');
            if (!code.trim())
                return invalidArgs('code 为空，没执行任何东西。');
            // v3.0.1：显式 timeout 统一走 resolveExecTimeout；不传保持 null（addon 默认）+ DO_RPC_TIMEOUT 预算。
            const tm = args.timeout === undefined || args.timeout === null
                ? { seconds: null, rpcMs: DO_RPC_TIMEOUT }
                : resolveExecTimeout(args.timeout);
            if (tm.error)
                return invalidArgs(tm.error);
            const r = await rpc('execute_code', [code, tm.seconds, args.rollback === true], tm.rpcMs);
            if (!r.ok)
                return fail(rpcFailCode(r), '✗ execute_code 调用失败：' + String(r.error) + NL + '修法: ' + downHint());
            const text = formatExecResult(r);
            if (text === null)
                return fail('RECEIPT_PARSE_FAILED', '✗ 回执格式异常: ' + JSON.stringify(r.result).slice(0, 500));
            // v2.11.0：显式码从结构化回执字段判定（success / mutation_outcome / error），不再正则猜。
            const res = asRecord(r.result);
            if (res.success === true)
                return ok('OK', text);
            const failCode = res.mutation_outcome === 'still_running' ? 'TIMEOUT_STILL_RUNNING'
                : String(res.error ?? '').includes('RESTRICTED_MODE') ? 'RESTRICTED_MODE'
                    : 'EXEC_FAILED';
            const details = {};
            if (res.mutation_outcome !== undefined && res.mutation_outcome !== null)
                details.mutation_outcome = String(res.mutation_outcome);
            if (res.task_id !== undefined && res.task_id !== null)
                details.task_id = res.task_id;
            return fail(failCode, text, Object.keys(details).length ? { details } : undefined);
        },
    });

    // ─────────────────────────── 4) fc_rt_see ───────────────────────────
    reg('fc-rt-see', {
        name: 'fc_rt_see',
        description: "【看视口】截取 FreeCAD 当前视图 → 图像附件。view_name 标准视角（Isometric 默认）；focus_object 对焦对象；doc_name 限定文档；force=true 强制重发同画面。需可见 3D 视口（纯后台会失败）。只读。",
        parameters: {
            view_name: { type: 'string', description: '标准视角名，默认 Isometric' },
            width: { type: 'integer', description: '截图宽（像素），默认跟随视口' },
            height: { type: 'integer', description: '截图高（像素），默认跟随视口' },
            focus_object: { type: 'string', description: '对焦的对象名（可选）' },
            doc_name: { type: 'string', description: '限定文档名（可选；非活动文档时返回空）' },
            force: { type: 'boolean', description: 'true = 画面与上次相同时也强制重新附附件（默认不重复附同画面）' },
        },
        output: { schema: ANY_SCHEMA, render: renderOne },
        isConcurrencySafe: () => false,
        timeoutMs: T.see,
        async execute(args, exec) {
            void exec;
            const view = String(args.view_name || 'Isometric');
            const w = args.width === undefined || args.width === null ? null : Math.max(120, Math.min(2048, Number(args.width)));
            const h = args.height === undefined || args.height === null ? null : Math.max(120, Math.min(2048, Number(args.height)));
            const focus = args.focus_object ? String(args.focus_object) : null;
            const doc = args.doc_name ? String(args.doc_name) : null;
            const r = await rpc('get_active_screenshot', [view, w, h, focus, doc], SEE_RPC_TIMEOUT);
            if (!r.ok)
                return fail(rpcFailCode(r), '✗ 截图失败：' + String(r.error) + NL + '修法: 确认 FreeCAD 有可见 3D 视口；' + downHint());
            let b64 = r.result;
            let restored = false;
            if (typeof b64 !== 'string' || !b64) {
                // v0.10.1：空回执最常见的原因不是"没文档"，而是活动子窗口不是 3D 视图——
                // TechDraw 图纸页（TechDrawGui::MDIViewPage）或 Start 页没有 saveImage，
                // addon 的 get_displayed_3d_view() 返回 None。先自动切回 3D 视图再重试一次。
                const heal = await rpc('execute_code', [activate3DViewScript(), null, false], 20000);
                if (heal.ok) {
                    const r2 = await rpc('get_active_screenshot', [view, w, h, focus, doc], SEE_RPC_TIMEOUT);
                    if (r2.ok && typeof r2.result === 'string' && r2.result) {
                        b64 = r2.result;
                        restored = true;
                    }
                }
            }
            if (typeof b64 !== 'string' || !b64)
                return fail('NO_VIEW',
                    'RPC 返回空：当前没有可截图的 3D 视图（已尝试自动切回 3D 视图，仍未取到图）。常见原因：' + NL +
                    '  · 活动子窗口不是 3D 视图——TechDraw 图纸页 / Start 页 / 表格页。修法：fc_rt_do 里执行 ' +
                    'FreeCADGui.activateView("Gui::View3DInventor", False)；' + NL +
                    '  · 没有打开的文档 → fc_scene_info 看文档；' + NL +
                    '  · 传了 doc_name 但该文档不是当前活动文档（addon 只在活动文档上截图）→ 去掉 doc_name 再试，' +
                    '或 fc_rt_do 里 FreeCAD.setActiveDocument("文档名")。' + NL +
                    '先 fc_scene_info / fc_rt_do 确认文档状态。');
            let data;
            try {
                data = Buffer.from(b64, 'base64');
            }
            catch {
                return fail('RECEIPT_PARSE_FAILED', '✗ base64 解码失败');
            }
            const base =
                '视口截图: view=' + view +
                (w !== null && h !== null ? ' ' + String(w) + '×' + String(h) : '') +
                (focus ? ' focus=' + focus : '') +
                (doc ? ' doc=' + doc : '') +
                ' · ' + String(data.length) + ' bytes' +
                (restored ? ' · 活动视图已自动切回 3D' : '');
            // 帧去重：画面与上次相同就不重复附附件（省视觉 token）；force=true 强制
            const hash = createHash('sha256').update(data).digest('hex');
            const force = args.force === true;
            const seeKey = (doc || '') + '|' + (focus || '') + '|' + view;
            const unchanged = !force && lastSeeHashes.get(seeKey) === hash;
            lastSeeHashes.set(seeKey, hash);
            if (unchanged)
                return ok('OK', base + ' · 画面与上次完全相同（未重复附图；force=true 可强制）');
            const att = await toAttachment(ctx, data, 'fc-see-' + String(Date.now()) + '.png');
            if (att.ref)
                return ok('OK', base, { image: att.ref });
            return fail('ATTACHMENT_FAILED', base + NL + '⚠ 图片未回传：' + String(att.why ?? '未知原因'));
        },
    });

    // ─────────────────────────── 7) fc_rt_do_async ───────────────────────────
    reg('fc-rt-do-async', {
        name: 'fc_rt_do_async',
        description: "【FreeCAD 后台执行】把重 OCCT 几何活放后台线程，立即返回 job_id、不占 GUI 线程。后台线程不得直接碰文档/视图：写文档必须走 commit(fn)；print() 不回传。启动后用 fc_rt_job 轮询。轻活用 fc_rt_do。",
        parameters: {
            code: { type: 'string', description: '要在后台线程执行的 Python 代码（写文档必须走 commit(fn)）' },
        },
        output: { schema: ANY_SCHEMA, render: renderOne },
        isConcurrencySafe: () => false,
        timeoutMs: T.asyncLaunch,
        async execute(args) {
            const code = String(args.code ?? '');
            if (!code.trim())
                return invalidArgs('code 为空，没启动任何东西。');
            const r = await rpc('execute_code_async', [code], T.asyncLaunch);
            if (!r.ok)
                return fail(rpcFailCode(r), '✗ execute_code_async 调用失败：' + String(r.error) + NL + '修法: ' + downHint());
            const res = asRecord(r.result);
            if (res.success !== true)
                return fail('EXEC_FAILED', '✗ 启动失败: ' + String(res.error ?? '?') + NL + 'job_id: ' + String(res.job_id ?? '?'),
                    res.job_id !== undefined && res.job_id !== null ? { details: { job_id: res.job_id } } : undefined);
            const jobId = String(res.job_id);
            return ok('OK',
                '⏳ 后台任务已启动 · job_id: ' + jobId + NL +
                '用 fc_rt_job(job_id="' + jobId + '") 轮询状态。' + NL +
                '提醒：后台线程里写文档必须走 commit(fn)；print() 不回传。');
        },
    });

    // ─────────────────────────── 8) fc_rt_job ───────────────────────────
    reg('fc-rt-job', {
        name: 'fc_rt_job',
        description: "【FreeCAD 任务状态】轮询 fc_rt_do_async 启动的异步任务。给 job_id 返回该任务状态（running / done / failed + error/traceback）；不给则列出全部运行中任务与最近 20 个已结束任务。只读，不占 GUI 线程。",
        parameters: {
            job_id: { type: 'string', description: 'fc_rt_do_async 返回的任务 ID（可选；不传 = 列出全部任务）' },
        },
        output: { schema: ANY_SCHEMA, render: renderOne },
        isConcurrencySafe: () => true,
        timeoutMs: T.job,
        async execute(args) {
            const jobId = args.job_id ? String(args.job_id) : '';
            const r = await rpc('get_async_status', [jobId], 15000);
            if (!r.ok)
                return fail(rpcFailCode(r), '✗ get_async_status 调用失败：' + String(r.error) + NL + '修法: ' + downHint());
            const res = asRecord(r.result);
            if (res.success !== true)
                // v3.0.1：RPC 本身成功（addon 应答了），失败在 addon 侧业务——码表语义归 EXEC_FAILED，不再误标 RPC_FAILED。
                return fail('EXEC_FAILED', '✗ ' + String(res.error ?? '?'));
            if (jobId)
                return ok('OK', formatJob(asRecord(res.job)));
            const jobs = Array.isArray(res.jobs) ? res.jobs : [];
            if (jobs.length === 0)
                return ok('NO_JOBS', '没有异步任务（无运行中，也无最近历史）。');
            const lines = ['异步任务 ' + String(jobs.length) + ' 个:'];
            for (const j0 of jobs.slice(0, 20))
                lines.push('· ' + formatJob(asRecord(j0)));
            return ok('OK', lines.join(NL));
        },
    });

    // ─────────────────────────── 13) fc_selection ───────────────────────────
    reg('fc-selection', {
        name: 'fc_selection',
        description: "【FreeCAD 选择读取】返回用户在 FreeCAD GUI 里的当前选择：对象名、子元素（Face1/Edge2/Vertex1，或 null）、拾取点位置、几何签名。要对\"用户选中的那个东西\"操作（如\"把这个边倒角\"）时先调它拿目标。没选择时回执会提示用户先在 FreeCAD 窗口里选。只读。",
        parameters: {
            doc_name: { type: 'string', description: '文档名（选择按文档读取）' },
        },
        output: { schema: ANY_SCHEMA, render: renderOne },
        isConcurrencySafe: () => true,
        timeoutMs: T.sel,
        async execute(args) {
            const docName = String(args.doc_name ?? '');
            if (!docName)
                return invalidArgs('doc_name 必填（选择按文档读取；fc_scene_info 列文档）。');
            const r = await rpc('get_current_selection_anchor', [docName], T.sel);
            if (!r.ok)
                return fail(rpcFailCode(r), '✗ 选择读取失败：' + String(r.error) + NL + '修法: ' + downHint());
            const res = asRecord(r.result);
            if (res.success !== true)
                return fail('NO_SELECTION', '✗ ' + String(res.error ?? '?') + NL +
                    '提示：让用户在 FreeCAD 窗口里选中对象/面/边/点后重试。');
            const a = asRecord(res.anchor);
            const pos = Array.isArray(a.position) ? '(' + a.position.join(', ') + ')' : JSON.stringify(a.position ?? null);
            return ok('OK',
                '✓ 选择: type=' + String(a.type ?? '?') + ' · object=' + String(a.object_name ?? '?') +
                ' · subelement=' + String(a.subelement ?? '无') + ' · position=' + pos + NL +
                '详情（含 geometry_signature）: ' + capText(JSON.stringify(a)));
        },
    });

    // ─────────────────────────── 14) fc_task_status ───────────────────────────
    reg('fc-task-status', {
        name: 'fc_task_status',
        description: "【FreeCAD 同步任务状态】轮询 GUI 线程任务（execute_code）的执行结果。fc_rt_do 超时后回执带 task_id 且 mutation=still_running——任务其实还在跑/已跑完，用本工具带 task_id 读最终结果（state=done 时 result 带完整 exec 回执，不必重跑）。不给 task_id 则列出最近全部任务。只读，不占 GUI 线程。",
        parameters: {
            task_id: { type: 'string', description: 'fc_rt_do 返回的 task_id（可选；不传 = 列出最近全部任务）' },
        },
        output: { schema: ANY_SCHEMA, render: renderOne },
        isConcurrencySafe: () => true,
        timeoutMs: T.task,
        async execute(args) {
            const taskId = args.task_id ? String(args.task_id) : null;
            const r = await rpc('get_task_status', [taskId], T.task);
            if (!r.ok)
                return fail(rpcFailCode(r), '✗ get_task_status 调用失败：' + String(r.error) + NL + '修法: ' + downHint());
            const res = asRecord(r.result);
            if (res.success !== true)
                // v3.0.1：同上——查询成功但 addon 报业务失败 ≠ 传输失败。
                return fail('EXEC_FAILED', '✗ ' + String(res.error ?? '?'));
            if (taskId !== null)
                return ok('OK', capText(formatTaskRecord(asRecord(res.task))));
            const tasks = Array.isArray(res.tasks) ? res.tasks : [];
            if (tasks.length === 0)
                return ok('NO_TASKS', '没有最近任务历史（FreeCAD 退出即清空）。');
            const lines = ['最近任务 ' + String(tasks.length) + ' 个:'];
            for (const t0 of tasks.slice(-20))
                lines.push('· ' + formatTaskRecord(asRecord(t0)));
            return ok('OK', lines.join(NL));
        },
    });
}
