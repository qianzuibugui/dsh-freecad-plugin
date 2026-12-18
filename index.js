/**
 * dsh-freecad-plugin —— host 侧入口（v0.2.0）。
 *
 * 对齐 dsh-blender-plugin 的体验：8 个工具让 AI 直接驱动 FreeCAD——
 *   fc_health / fc_scene_info / fc_rt_do / fc_rt_see / fc_audit / fc_export
 *   + fc_rt_do_async / fc_rt_job（重活走后台线程，接 addon execute_code_async）
 * 通道：Node → 随包 Python helper（runtime/fc_rpc.py，xmlrpc.client stdlib）
 *   → FreeCADMCP addon XML-RPC（默认 127.0.0.1:9875）。
 *
 * 配置（cordis.patch.yml 的 config）：
 *   rpcHost / rpcPort / python / exportsDir，全部可选，见 docs/DETAIL.md。
 */
import { defineTool } from '@deepseek-ai/dsh-tools';
import { rpcCall, findPython } from './lib/rpc.js';
import { registerBundledSkill } from './lib/skill.js';
import { auditScript, exportScript } from './lib/scripts.js';

export const name = 'dsh-freecad-plugin';
export const inject = ['tools'];

const VERSION = '0.2.0';
const NL = String.fromCharCode(10);
const T = {
    health: 15000,
    scene: 30000,
    see: 60000,
    do: 180000,
    audit: 90000,
    export: 180000,
    launch: 30000,
    job: 30000,
};

// —— 图像附件（对齐 dsh-blender-plugin lib/utils/image.js：失败不静默，返回 why 由调用方写进文本）——
async function toAttachment(ctx, data, filename) {
    try {
        const attachments = ctx.get('attachments');
        if (!attachments)
            return { why: '宿主没有 attachments 服务（ctx.get("attachments") 为空）' };
        const mediaTypes = attachments.imageLimits?.mediaTypes ?? [];
        if (!mediaTypes.includes('image/png'))
            return { why: '宿主 imageLimits.mediaTypes 不含 image/png（' + JSON.stringify(mediaTypes) + '）' };
        const ref = await attachments.saveImage({ data, mediaType: 'image/png', name: filename });
        return {
            ref: {
                attachmentId: ref.attachmentId,
                mediaType: ref.mediaType,
                bytes: ref.bytes,
                width: ref.width,
                height: ref.height,
                ...(ref.name === undefined ? {} : { name: ref.name }),
            },
        };
    }
    catch (e) {
        return { why: 'saveImage 失败：' + (e instanceof Error ? e.message : String(e)) };
    }
}

function asRecord(x) {
    return x !== null && typeof x === 'object' && !Array.isArray(x) ? x : {};
}

// defineTool 契约：output { schema, render } 必填；render 把 {text, image} 回执映射成 ContentBlock[]
// （形态对齐 dsh-blender-plugin lib/ui/cards.js 的 renderOne）。
const ANY_SCHEMA = { type: 'json' };
function renderOne(_args, value) {
    const v = asRecord(value);
    const blocks = [{ type: 'text', text: String(v.text ?? '') }];
    if (v.image)
        blocks.push({ type: 'image', attachment: v.image });
    return blocks;
}

function pick(obj, ...keys) {
    for (const k of keys) {
        if (obj && obj[k] !== undefined && obj[k] !== null)
            return obj[k];
    }
    return undefined;
}

// execute_code 的返回体：{success, mutation_outcome, message | error, output?, task_id?}
// GUI 线程超时时 addon 返回 task_id + mutation_outcome="still_running"（gui_dispatch.py L560）：
// 任务仍在 GUI 线程跑、并没有失败——直接重发同样的代码会堆积任务卡死 GUI，
// 所以回执里显式给出 task_id 并指引先用 fc_health 确认空闲再决定重试。
const MAX_EXEC_TEXT = 16 * 1024;

// 回执文本上限：脚本 print 洪水（几 MB 的列表 dump）不能直灌模型上下文。
function capText(s) {
    if (s.length <= MAX_EXEC_TEXT)
        return s;
    return s.slice(0, MAX_EXEC_TEXT) +
        NL + '…[回执已截断：共 ' + String(s.length) + ' 字符，保留前 ' + String(MAX_EXEC_TEXT) +
        ']。脚本 print 过多时请把结果写文件、只 print 摘要。';
}

function formatExecResult(r) {
    if (!r.ok)
        return null;
    const res = asRecord(r.result);
    if (res.success === true) {
        return capText(String(res.message ?? 'executed'));
    }
    const parts = ['✗ ' + String(res.error ?? '未知错误')];
    if (res.output)
        parts.push('stdout: ' + String(res.output));
    parts.push('mutation: ' + String(res.mutation_outcome ?? '?'));
    if (res.task_id !== undefined && res.task_id !== null)
        parts.push('task_id: ' + String(res.task_id));
    if (res.mutation_outcome === 'still_running')
        parts.push('⚠ 任务仍在 GUI 线程运行、并未失败：不要直接重发同样的代码（会堆积任务卡死 GUI）。' +
            '先等一会，用 fc_health 确认 quiescent=true 且队列为 0，再决定要不要重试。');
    if (String(res.error ?? '').includes('RESTRICTED_MODE'))
        parts.push('提示：addon 处于受限模式（restricted_mode），本次操作被拒绝——' +
            '在 addon 设置里关闭受限模式，或改用策略 project_roots 内的文档后重试。');
    return capText(parts.join(NL));
}

// 异步任务记录（addon _record_job）：{id, state, started, finished?, code?, mutation_outcome?, error?, traceback?}
function formatJob(job) {
    const id = String(job.id ?? '?');
    const state = String(job.state ?? '?');
    let line = '[' + state + '] ' + id;
    if (job.code)
        line += ' · code: ' + String(job.code).slice(0, 80).split(NL).join(' ');
    if (state === 'running')
        line += ' · 仍在运行（稍后再 poll）';
    else if (state === 'done')
        line += ' · ✓ 完成 · mutation: ' + String(job.mutation_outcome ?? 'completed');
    else if (state === 'failed') {
        line += ' · ✗ 失败: ' + String(job.error ?? '?');
        if (job.traceback)
            line += NL + String(job.traceback).split(NL).slice(-15).join(NL);
    }
    return line;
}

export function apply(ctx, config) {
    // 随包 skill 自动注册（可选能力；失败不影响工具面）。
    registerBundledSkill(ctx);

    const cfg = config && typeof config === 'object' ? config : {};
    const host = String(cfg.rpcHost || '127.0.0.1');
    const port = Number(cfg.rpcPort) > 0 ? Number(cfg.rpcPort) : 9875;
    const pythonCfg = String(cfg.python || '');
    const exportsDirCfg = String(cfg.exportsDir || '');
    const rpc = (method, args, timeoutMs) =>
        rpcCall(method, args, { host, port, python: pythonCfg || undefined, timeoutMs });
    const downHint =
        '确认 FreeCAD 正在运行、且 FreeCADMCP addon 的 RPC 在 ' + host + ':' + String(port) +
        ' 监听。没运行就启动 FreeCAD（addon 已配置 auto_start_rpc 会自动起服务）；' +
        '先用 fc_health 看具体诊断。';

    const reg = (key, spec) =>
        ctx.effect(() => ctx.tools.register(defineTool(spec)), 'dsh-freecad-plugin: ' + key);

    // ─────────────────────────── 1) fc_health ───────────────────────────
    reg('fc-health', {
        name: 'fc_health',
        description:
            '【FreeCAD 健康检查】一次调用回答：RPC 通不通（127.0.0.1:9875）、addon/协议版本、' +
            'GUI dispatch 状态、execute_code 超时上限、本机 Python 路径。' +
            '所有 fc_* 工具报错时先跑它定位是哪一层断了（FreeCAD 没开 / addon 没起 / Python 找不到）。',
        parameters: {},
        output: { schema: ANY_SCHEMA, render: renderOne },
        isConcurrencySafe: () => true,
        timeoutMs: T.health,
        async execute() {
            const py = pythonCfg || findPython();
            const ping = await rpc('ping', [], 8000);
            if (!ping.ok) {
                return {
                    text:
                        '✗ FreeCAD RPC 不可达（' + host + ':' + String(port) + '）— ' + String(ping.error) + NL +
                        'Python: ' + py + NL +
                        '修法: ' + downHint,
                };
            }
            const st = await rpc('get_rpc_status', [], 12000);
            const s = st.ok ? asRecord(st.result) : {};
            const gd = asRecord(s.gui_dispatch);
            const ap = asRecord(s.access_policy);
            const cfgS = asRecord(s.configuration);
            const asyncJobs = Array.isArray(s.async_jobs_running) ? s.async_jobs_running : [];
            const cfgLine = cfgS.restart_required === true
                ? '⚠ 设置已变更，需重启 addon 才生效（' +
                  (Array.isArray(cfgS.changed_fields) ? cfgS.changed_fields.join(', ') : '?') + '）'
                : '已同步';
            return {
                text:
                    '✓ FreeCAD RPC 可达（' + host + ':' + String(port) + '）' + NL +
                    'addon: ' + String(s.addon_version ?? '?') + ' · protocol: ' + String(s.protocol_version ?? '?') + NL +
                    'GUI dispatch: ' + String(gd.state ?? '?') + '（队列 ' + String(gd.queued_tasks ?? '?') + '）· 异步任务运行中: ' + String(asyncJobs.length) + NL +
                    '空闲（quiescent）: ' + String(s.quiescent ?? '?') + NL +
                    '访问策略: ' + String(ap.mode ?? '?') +
                    (ap.mode === 'restricted' ? '（受限模式：写操作可能被拒绝）' : '') + NL +
                    'addon 配置: ' + cfgLine + NL +
                    'execute_code 默认超时: ' + String(s.execute_code_timeout ?? '?') + 's（上限 ' + String(s.max_execute_code_timeout ?? '?') + 's）' + NL +
                    'Python: ' + py,
            };
        },
    });

    // ─────────────────────────── 2) fc_scene_info ───────────────────────────
    reg('fc-scene-info', {
        name: 'fc_scene_info',
        description:
            '【FreeCAD 场景信息】列出所有打开的文档；每个文档给出对象数量、按类型分布与前 15 个对象名。' +
            '建模前先跑它确认工作文档与已有对象，避免重名/重复建模。只读。',
        parameters: {},
        output: { schema: ANY_SCHEMA, render: renderOne },
        isConcurrencySafe: () => true,
        timeoutMs: T.scene,
        async execute() {
            const docs = await rpc('list_documents', [], 10000);
            if (!docs.ok)
                return { text: '✗ list_documents 失败：' + String(docs.error) + NL + '修法: ' + downHint };
            const names = Array.isArray(docs.result) ? docs.result : [];
            if (names.length === 0)
                return { text: '没有打开的 FreeCAD 文档。先 fc_rt_do 跑 FreeCAD.newDocument("名字")，或告诉我文档名我来建。' };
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
            return { text: lines.join(NL) };
        },
    });

    // ─────────────────────────── 3) fc_rt_do ───────────────────────────
    reg('fc-rt-do', {
        name: 'fc_rt_do',
        description:
            '【FreeCAD 执行 Python】在 FreeCAD **GUI 线程**执行 Python 代码并等待结果（文档操作 addObject/recompute/save 安全有序）。' +
            '代码里 print() 的内容会随回执返回。可用命名空间含 FreeCAD / FreeCADGui / Part / Draft 等已导入模块。' +
            '注意：GUI 线程执行会短暂卡住 FreeCAD 界面，重活（大布尔运算/大 STEP 导出）要么拆小、要么显式给 timeout。' +
            'rollback=true 把脚本包进一个事务，失败时尝试恢复（拓扑级改动恢复不了，慎用）。' +
            '这是写操作：改场景前想留后路，先 fc_rt_see 截图存证。',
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
                return { text: 'code 为空，没执行任何东西。' };
            const timeoutArg =
                args.timeout === undefined || args.timeout === null ? null : Number(args.timeout);
            const rpcTimeoutMs =
                timeoutArg !== null && Number.isFinite(timeoutArg)
                    ? Math.min(600000, Math.max(10000, (timeoutArg + 15) * 1000))
                    : T.do;
            const r = await rpc('execute_code', [code, timeoutArg, args.rollback === true], rpcTimeoutMs);
            if (!r.ok)
                return { text: '✗ execute_code 调用失败：' + String(r.error) + NL + '修法: ' + downHint };
            const text = formatExecResult(r);
            return { text: text ?? '✗ 回执格式异常: ' + JSON.stringify(r.result).slice(0, 500) };
        },
    });

    // ─────────────────────────── 4) fc_rt_see ───────────────────────────
    reg('fc-rt-see', {
        name: 'fc_rt_see',
        description:
            '【看视口】截取 FreeCAD 当前显示视图并作为图像附件回传：建模改一步看一眼就用它。' +
            'view_name 可选 Isometric / Front / Top / Bottom / Left / Right / Back / Dimetric / Trimetric（切视角再截）。' +
            'focus_object 给对象名则镜头对准它；doc_name 限定只截该文档（文档不是活动文档时返回空）。' +
            '需要 FreeCAD 有可见的 3D 视口；纯后台无显示时会失败。只读。',
        parameters: {
            view_name: { type: 'string', description: '标准视角名，默认 Isometric' },
            width: { type: 'integer', description: '截图宽（像素），默认跟随视口' },
            height: { type: 'integer', description: '截图高（像素），默认跟随视口' },
            focus_object: { type: 'string', description: '对焦的对象名（可选）' },
            doc_name: { type: 'string', description: '限定文档名（可选；非活动文档时返回空）' },
        },
        output: { schema: ANY_SCHEMA, render: renderOne },
        isConcurrencySafe: () => true,
        timeoutMs: T.see,
        async execute(args, exec) {
            void exec;
            const view = String(args.view_name || 'Isometric');
            const w = args.width === undefined || args.width === null ? null : Math.max(120, Math.min(2048, Number(args.width)));
            const h = args.height === undefined || args.height === null ? null : Math.max(120, Math.min(2048, Number(args.height)));
            const focus = args.focus_object ? String(args.focus_object) : null;
            const doc = args.doc_name ? String(args.doc_name) : null;
            const r = await rpc('get_active_screenshot', [view, w, h, focus, doc], T.see);
            if (!r.ok)
                return { text: '✗ 截图失败：' + String(r.error) + NL + '修法: 确认 FreeCAD 有可见 3D 视口；' + downHint };
            const b64 = r.result;
            if (typeof b64 !== 'string' || !b64)
                return { text: 'RPC 返回空：没有匹配的显示视图（文档没打开、或 3D 视口不可见）。先 fc_scene_info / fc_rt_do 确认文档状态。' };
            let data;
            try {
                data = Buffer.from(b64, 'base64');
            }
            catch {
                return { text: '✗ base64 解码失败' };
            }
            const att = await toAttachment(ctx, data, 'fc-see-' + String(Date.now()) + '.png');
            const base =
                '视口截图: view=' + view +
                (w !== null && h !== null ? ' ' + String(w) + '×' + String(h) : '') +
                (focus ? ' focus=' + focus : '') +
                (doc ? ' doc=' + doc : '') +
                ' · ' + String(data.length) + ' bytes';
            if (att.ref)
                return { text: base, image: att.ref };
            return { text: base + NL + '⚠ 图片未回传：' + String(att.why ?? '未知原因') };
        },
    });

    // ─────────────────────────── 5) fc_audit ───────────────────────────
    reg('fc-audit', {
        name: 'fc_audit',
        description:
            '【几何体检】遍历所有打开文档里带 Shape 的对象，报告：isValid / 实体数 / 体积 mm³ / 面积 mm² / 包围盒 / 面数，' +
            '并给三态 verdict（solid-ok / shell·surface / invalid·error）与总体结论（PASS / WARN / FAIL）。' +
            '导出前必跑：实体体积为 0 或 isValid=false 的模型导出去就是废件。只读。',
        parameters: {},
        output: { schema: ANY_SCHEMA, render: renderOne },
        isConcurrencySafe: () => true,
        timeoutMs: T.audit,
        async execute() {
            const r = await rpc('execute_code', [auditScript(), null, false], T.audit);
            if (!r.ok)
                return { text: '✗ audit 调用失败：' + String(r.error) + NL + '修法: ' + downHint };
            const res = asRecord(r.result);
            const fullText = String(res.message ?? '') + NL + String(res.output ?? '') + NL + String(res.error ?? '');
            const marker = 'FC_AUDIT_JSON';
            const i = fullText.indexOf(marker);
            if (i < 0) {
                return {
                    text: '✗ audit 脚本没有产出结果（exec 可能报错）：' +
                        String(res.error ?? fullText).slice(0, 600),
                };
            }
            let rows;
            try {
                rows = JSON.parse(fullText.slice(i + marker.length).split(NL)[0]);
            }
            catch (e) {
                return { text: '✗ audit 结果解析失败：' + (e instanceof Error ? e.message : String(e)) };
            }
            if (!Array.isArray(rows) || rows.length === 0)
                return { text: '没有带 Shape 的对象可体检（文档是空的？）。' };
            const lines = [];
            let fail = 0;
            let warnCount = 0;
            for (const e0 of rows) {
                const e = asRecord(e0);
                let verdict;
                if (e.error !== undefined)
                    verdict = 'error';
                else if (e.valid !== true)
                    verdict = 'invalid-shape';
                else if (Number(e.solids ?? 0) > 0 && Number(e.volume_mm3 ?? 0) > 0)
                    verdict = 'solid-ok';
                else if (Number(e.faces ?? 0) > 0)
                    verdict = 'shell/surface(无实体)';
                else
                    verdict = 'empty';
                if (verdict === 'error' || verdict === 'invalid-shape')
                    fail += 1;
                else if (verdict !== 'solid-ok')
                    warnCount += 1;
                const bb = Array.isArray(e.bbox_mm) ? e.bbox_mm.join('×') : '?';
                lines.push(
                    (verdict === 'solid-ok' ? '✓ ' : '⚠ ') +
                    String(e.doc) + '/' + String(e.name) + ' [' + verdict + ']' +
                    ' vol=' + String(e.volume_mm3 ?? '-') + 'mm³' +
                    ' bbox=' + String(bb) + 'mm' +
                    ' faces=' + String(e.faces ?? '?') +
                    (e.error !== undefined ? ' err=' + String(e.error) : ''),
                );
            }
            const overall = fail > 0 ? 'FAIL（' + String(fail) + ' 个对象无效）'
                : warnCount > 0 ? 'WARN（' + String(warnCount) + ' 个非实体对象）'
                    : 'PASS（全部为有效实体）';
            return { text: lines.join(NL) + NL + '总体: ' + overall };
        },
    });

    // ─────────────────────────── 6) fc_export ───────────────────────────
    reg('fc-export', {
        name: 'fc_export',
        description:
            '【导出交付】把文档（或指定对象）导出为 glb / step / stl，回执含绝对路径 + bytes + md5。' +
            'step 走 Part.export（工程交付/CAM），glb 走 ImportGui.export（渲染/网页），stl 走网格化导出（3D 打印）。' +
            'objects 不传 = 导出文档里全部带 Shape 的对象。path 不传 = 落到默认导出目录（config.exportsDir 或 文档/freecad-exports）。' +
            '大装配导出慢：显式给 timeout。导出前建议先 fc_audit。',
        parameters: {
            format: { type: 'string', description: 'glb | step | stl（默认 glb）' },
            doc_name: { type: 'string', description: '文档名（默认活动文档）' },
            objects: { type: 'string', description: '逗号分隔的对象名（默认全部带 Shape 的对象）' },
            path: { type: 'string', description: '输出文件绝对路径（默认自动命名）' },
            timeout: { type: 'number', description: 'GUI 线程超时（秒），大装配建议 120–300' },
        },
        output: { schema: ANY_SCHEMA, render: renderOne },
        isConcurrencySafe: () => false,
        timeoutMs: T.export,
        async execute(args) {
            const fmtRaw = String(args.format ?? 'glb').toLowerCase();
            if (!['glb', 'step', 'stl'].includes(fmtRaw))
                return { text: '✗ format 只支持 glb / step / stl（收到 ' + fmtRaw + '）' };
            // path 后缀一致性：format=step 却给 .glb 会把 STEP 内容写进 .glb 且不报错——提前拦下。
            const wantExts = fmtRaw === 'step' ? ['.step', '.stp'] : ['.' + fmtRaw];
            if (args.path) {
                const low = String(args.path).toLowerCase();
                if (!wantExts.some((e) => low.endsWith(e)))
                    return {
                        text: '✗ path 后缀与 format=' + fmtRaw + ' 不一致: ' + String(args.path) + NL +
                            '应使用 ' + wantExts.join(' 或 ') + ' 后缀（或不传 path，让它自动命名）。',
                    };
            }
            const docName = args.doc_name ? String(args.doc_name) : null;
            const objNames = args.objects
                ? String(args.objects).split(',').map((s) => s.trim()).filter(Boolean)
                : [];
            const outPath = args.path ? String(args.path) : null;
            const timeoutArg =
                args.timeout === undefined || args.timeout === null ? null : Number(args.timeout);
            const rpcTimeoutMs =
                timeoutArg !== null && Number.isFinite(timeoutArg)
                    ? Math.min(600000, Math.max(20000, (timeoutArg + 15) * 1000))
                    : T.export;
            const py = exportScript({
                fmt: fmtRaw,
                docName,
                objNames,
                outPath,
                baseDir: exportsDirCfg || '',
            });
            const r = await rpc('execute_code', [py, timeoutArg, false], rpcTimeoutMs);
            if (!r.ok)
                return { text: '✗ export 调用失败：' + String(r.error) + NL + '修法: ' + downHint };
            const res = asRecord(r.result);
            const fullText = String(res.message ?? '') + NL + String(res.output ?? '') + NL + String(res.error ?? '');
            const jIdx = fullText.indexOf('FC_EXPORT_JSON');
            const eIdx = fullText.indexOf('FC_EXPORT_ERR');
            if (jIdx >= 0) {
                let info;
                try {
                    info = asRecord(JSON.parse(fullText.slice(jIdx + 'FC_EXPORT_JSON'.length).split(NL)[0]));
                }
                catch (e) {
                    return { text: '✗ export 回执解析失败：' + (e instanceof Error ? e.message : String(e)) };
                }
                return {
                    text:
                        '✓ 导出完成 [' + String(info.format) + ']' + NL +
                        'path: ' + String(info.path) + NL +
                        'bytes: ' + String(info.bytes) + ' · md5: ' + String(info.md5) + NL +
                        'doc: ' + String(info.doc) + ' · objects: ' + JSON.stringify(info.objects ?? []),
                };
            }
            if (eIdx >= 0)
                return { text: '✗ ' + fullText.slice(eIdx + 'FC_EXPORT_ERR'.length).split(NL)[0] };
            return {
                text: '✗ export 没有产出回执（exec 可能报错）：' + String(res.error ?? fullText).slice(0, 600),
            };
        },
    });

    // ─────────────────────────── 7) fc_rt_do_async ───────────────────────────
    reg('fc-rt-do-async', {
        name: 'fc_rt_do_async',
        description:
            '【FreeCAD 后台执行】把重 OCCT 几何活（布尔 fuse/cut、放样、大装配）放进后台线程，立即返回 job_id、不占 GUI 线程。' +
            '线程安全契约（违反会卡死 FreeCAD）：后台线程不得直接碰文档/视图——赋 obj.Shape、doc.recompute()、addObject、save、ViewObject' +
            '都必须走注入的 commit(fn)：后台算 shape，commit(apply) 写回 GUI 线程。' +
            'print() 不会回传（留在 FreeCAD 控制台）；结果用 commit 写入，或后续 fc_rt_do 从持久命名空间取。' +
            '启动后用 fc_rt_job 轮询。轻活仍用 fc_rt_do。',
        parameters: {
            code: { type: 'string', description: '要在后台线程执行的 Python 代码（写文档必须走 commit(fn)）' },
        },
        output: { schema: ANY_SCHEMA, render: renderOne },
        isConcurrencySafe: () => false,
        timeoutMs: T.launch,
        async execute(args) {
            const code = String(args.code ?? '');
            if (!code.trim())
                return { text: 'code 为空，没启动任何东西。' };
            const r = await rpc('execute_code_async', [code], T.launch);
            if (!r.ok)
                return { text: '✗ execute_code_async 调用失败：' + String(r.error) + NL + '修法: ' + downHint };
            const res = asRecord(r.result);
            if (res.success !== true)
                return { text: '✗ 启动失败: ' + String(res.error ?? '?') + NL + 'job_id: ' + String(res.job_id ?? '?') };
            const jobId = String(res.job_id);
            return {
                text:
                    '⏳ 后台任务已启动 · job_id: ' + jobId + NL +
                    '用 fc_rt_job(job_id="' + jobId + '") 轮询状态。' + NL +
                    '提醒：后台线程里写文档必须走 commit(fn)；print() 不回传。',
            };
        },
    });

    // ─────────────────────────── 8) fc_rt_job ───────────────────────────
    reg('fc-rt-job', {
        name: 'fc_rt_job',
        description:
            '【FreeCAD 任务状态】轮询 fc_rt_do_async 启动的异步任务。给 job_id 返回该任务状态' +
            '（running / done / failed + error/traceback）；不给则列出全部运行中任务与最近 20 个已结束任务。' +
            '只读，不占 GUI 线程。',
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
                return { text: '✗ get_async_status 调用失败：' + String(r.error) + NL + '修法: ' + downHint };
            const res = asRecord(r.result);
            if (res.success !== true)
                return { text: '✗ ' + String(res.error ?? '?') };
            if (jobId)
                return { text: formatJob(asRecord(res.job)) };
            const jobs = Array.isArray(res.jobs) ? res.jobs : [];
            if (jobs.length === 0)
                return { text: '没有异步任务（无运行中，也无最近历史）。' };
            const lines = ['异步任务 ' + String(jobs.length) + ' 个:'];
            for (const j0 of jobs.slice(0, 20))
                lines.push('· ' + formatJob(asRecord(j0)));
            return { text: lines.join(NL) };
        },
    });
}

export const __internals = { VERSION, T };
