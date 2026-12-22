/**
 * dsh-freecad-plugin —— 工具族：fc_deliver 交付包（v2.12.0）。
 *
 * 一条命令跑完交付流水线，不重写任何几何 / 体检逻辑，只编排既有工具：
 *   1) fc_audit（限定 doc_name，须 AUDIT_PASS）
 *   2) fc_audit_mesh（每个目标对象，须 MESH_PASS）
 *   3) fc_export step + stl（默认两件套，verify=true）
 *   4) Node 侧写 <out_dir>/<name>.manifest.json（版本 / 时间 / 体检回执 / path+bytes+md5+verify）
 * 任一步失败即停：manifest 仍会落盘并标记 status=failed / failure，便于排查现场。
 */
import { existsSync, mkdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { NL, T, VERSION } from './_constants.js';
import { asRecord, invalidArgs, ANY_SCHEMA, renderOne } from './_shared.js';
import { ok, fail } from '../receipt.js';
import { sha256File } from '../deliver-integrity.js';

const MANIFEST_SCHEMA = 'dsh-freecad-plugin/deliver-manifest@2';
const FORMAT_EXTS = Object.freeze({ step: '.step', stl: '.stl' });

function parseFormats(raw) {
    const text = raw === undefined || raw === null || String(raw).trim() === '' ? 'step,stl' : String(raw);
    const parts = text.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
    if (parts.length === 0)
        return { error: 'formats 为空：至少给 step 或 stl（默认 step,stl）；其他格式请用 fc_export' };
    const out = [];
    for (const p of parts) {
        if (!Object.prototype.hasOwnProperty.call(FORMAT_EXTS, p))
            return { error: 'formats 只支持 step / stl（收到 ' + p + '）；fc_deliver 只编排 step/stl，3mf / glb / iges / brep 请用 fc_export' };
        if (!out.includes(p))
            out.push(p);
    }
    return { formats: out };
}

function optionalPositive(value, label) {
    if (value === undefined || value === null)
        return { value: undefined };
    const n = Number(value);
    if (!Number.isFinite(n) || n <= 0)
        return { error: label + ' 必须是正数（收到 ' + String(value) + '）' };
    return { value: n };
}

export function registerDeliver(reg, env) {
    const { ctx } = env;
    reg('fc-deliver', {
        name: 'fc_deliver',
        description: "【交付包】fc_audit（须 AUDIT_PASS）→ 逐对象 fc_audit_mesh（须 MESH_PASS）→ 导出 step/stl → 写 <name>.manifest.json（@2：requested_formats / params / 每件 path·bytes·md5·sha256·verify）。任一步失败即停，manifest 保留现场；out_dir 默认 config.exportsDir 再退当前目录。",
        parameters: {
            doc_name: { type: 'string', description: '文档名（默认活动文档）；给定时体检 / 网格 / 导出都限定在该文档' },
            objects: { type: 'string', description: '逗号分隔的对象名（默认全部带 Shape 的对象）' },
            out_dir: { type: 'string', description: '交付包输出目录（绝对路径或相对当前目录）；默认 config.exportsDir，再退当前目录' },
            name: { type: 'string', description: '交付包基名（默认 deliver）：写出 <name>.step / <name>.stl / <name>.manifest.json' },
            formats: { type: 'string', description: '逗号分隔的导出格式：step,stl（默认两件套）；只支持 step / stl；3mf/glb/iges/brep 请用 fc_export' },
            linear_deflection: { type: 'number', description: 'STL 网格线性偏差（mm），默认 0.1；同时用于网格体检与 STL 导出' },
            angular_deflection: { type: 'number', description: 'STL 网格角度偏差（弧度），默认 0.5；同时用于网格体检与 STL 导出' },
            timeout: { type: 'number', description: '每件导出的 GUI 线程超时（秒），默认 300，范围 20–750（两件合计须在宿主预算内）' },
            cleanup_on_failure: { type: 'boolean', description: '失败时删除本次新建的导出文件（默认 false 保留现场）；true 时要求目标文件不存在，manifest 仍保留' },
        },
        output: { schema: ANY_SCHEMA, render: renderOne },
        isConcurrencySafe: () => false,
        timeoutMs: T.deliver,
        async execute(args = {}) {
            const docName = args.doc_name ? String(args.doc_name) : null;
            const objNames = args.objects
                ? String(args.objects).split(',').map((s) => s.trim()).filter(Boolean)
                : [];
            const parsed = parseFormats(args.formats);
            if (parsed.error)
                return invalidArgs(parsed.error);
            const formats = parsed.formats;

            const rawName = args.name === undefined || args.name === null ? '' : String(args.name).trim();
            const name = rawName === '' ? 'deliver' : rawName;
            if (/[\\/:*?"<>|]/.test(name) || name === '.' || name === '..' || name.includes('..'))
                return invalidArgs('name 只能是文件名基名（不能含路径分隔符 / .. / 非法字符）: ' + name);

            const ld = optionalPositive(args.linear_deflection, 'linear_deflection');
            if (ld.error)
                return invalidArgs(ld.error);
            const ad = optionalPositive(args.angular_deflection, 'angular_deflection');
            if (ad.error)
                return invalidArgs(ad.error);

            let timeout = 300;
            if (args.timeout !== undefined && args.timeout !== null) {
                timeout = Number(args.timeout);
                if (!Number.isFinite(timeout) || timeout < 20 || timeout > 750)
                    return invalidArgs('timeout 是每件导出的 GUI 线程超时（秒），范围 20–750（收到 ' + String(args.timeout) + '）');
            }
            let cleanupOnFailure = false;
            if (args.cleanup_on_failure !== undefined && args.cleanup_on_failure !== null) {
                if (typeof args.cleanup_on_failure !== 'boolean')
                    return invalidArgs('cleanup_on_failure 必须是布尔值（默认 false）');
                cleanupOnFailure = args.cleanup_on_failure;
            }

            const outDir = resolve(args.out_dir ? String(args.out_dir) : (env.exportsDirCfg || process.cwd()));
            try {
                mkdirSync(outDir, { recursive: true });
            }
            catch (e) {
                return fail('DELIVER_OUTPUT_FAILED', '✗ 无法创建交付输出目录: ' + outDir + NL + (e instanceof Error ? e.message : String(e)));
            }
            const manifestPath = join(outDir, name + '.manifest.json');
            const targetPaths = formats.map((fmt) => join(outDir, name + FORMAT_EXTS[fmt]));
            if (cleanupOnFailure) {
                const existing = [...targetPaths, manifestPath].filter((p) => existsSync(p));
                if (existing.length > 0)
                    return invalidArgs('cleanup_on_failure=true 要求目标文件不存在，避免覆盖或误删已有文件: ' + existing.join(', ') + NL +
                        '请换一个 name，或关闭 cleanup_on_failure。');
            }
            const manifest = {
                schema: MANIFEST_SCHEMA,
                tool: 'fc_deliver',
                version: VERSION,
                freecad_version: null,
                generated_at: new Date().toISOString(),
                doc: docName,
                objects: objNames,
                out_dir: outDir,
                requested_formats: formats,
                params: {
                    linear_deflection: ld.value ?? 0.1,
                    angular_deflection: ad.value ?? 0.5,
                },
                status: 'running',
                audit: null,
                mesh: [],
                exports: [],
                manifest: manifestPath,
            };
            const persist = () => {
                try {
                    writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + NL, 'utf8');
                    return null;
                }
                catch (e) {
                    return e instanceof Error ? e : new Error(String(e));
                }
            };
            const attemptedPaths = [];
            const cleanupFiles = () => {
                const removed = [];
                const failed = [];
                for (const p of attemptedPaths) {
                    try {
                        if (existsSync(p)) {
                            unlinkSync(p);
                            removed.push(p);
                        }
                    }
                    catch (e) {
                        failed.push({ path: p, error: e instanceof Error ? e.message : String(e) });
                    }
                }
                manifest.cleanup = { requested: true, removed, failed };
                return { removed, failed };
            };
            const abort = (code, text, details) => {
                manifest.status = 'failed';
                manifest.failure = { code, text: String(text).slice(0, 4000), details: details ?? null };
                let cleanupNote = '';
                if (cleanupOnFailure) {
                    const cleaned = cleanupFiles();
                    if (cleaned.failed.length > 0)
                        cleanupNote = NL + '⚠ cleanup 失败: ' + cleaned.failed.map((f) => f.path + ' (' + f.error + ')').join('; ');
                    else if (cleaned.removed.length > 0)
                        cleanupNote = NL + 'cleanup: 已删除本次新建文件 ' + String(cleaned.removed.length) + ' 个';
                }
                const werr = persist();
                const tail = werr
                    ? NL + '⚠ manifest 写入失败: ' + werr.message
                    : NL + 'manifest: ' + manifestPath + '（status=failed）';
                return fail(code, text + cleanupNote + tail, { manifest: manifestPath, report: manifest, details: details ?? undefined });
            };

            const exec = (toolName) => env.toolExec.get(toolName);
            for (const required of ['fc_audit', 'fc_audit_mesh', 'fc_export']) {
                if (typeof exec(required) !== 'function')
                    return abort('DELIVER_MANIFEST_FAILED', '✗ 交付包编排缺少依赖工具: ' + required, { step: 'setup', tool: required });
            }
            // 原始 execute 抛异常时也要让 manifest 落盘：折算成统一失败回执继续走 abort 路径。
            const call = async (toolName, toolArgs) => {
                try {
                    return asRecord(await exec(toolName)(toolArgs));
                }
                catch (e) {
                    const msg = e instanceof Error ? e.message : String(e);
                    return {
                        ok: false,
                        code: 'TOOL_INTERNAL_ERROR',
                        text: '✗ ' + toolName + ' 内部错误：' + msg,
                        error: { code: 'TOOL_INTERNAL_ERROR', message: msg },
                    };
                }
            };

            // ① 几何体检
            const audit = await call('fc_audit', { doc_name: docName });
            manifest.audit = { ok: audit.ok === true, code: audit.code ?? null, text: audit.text ?? '' };
            if (audit.code !== 'AUDIT_PASS') {
                return abort('DELIVER_AUDIT_FAILED',
                    '✗ 交付中止：几何体检未通过（' + String(audit.code ?? '?') + '），未导出任何文件。' + NL + String(audit.text ?? ''),
                    { step: 'audit', code: audit.code ?? null });
            }

            // ② 网格体检：指定了 objects 就逐个查；否则查整个文档
            const meshTargets = objNames.length > 0 ? objNames : [null];
            for (const target of meshTargets) {
                const meshArgs = { doc_name: docName, linear_deflection: ld.value, angular_deflection: ad.value };
                if (target !== null)
                    meshArgs.object = target;
                const mr = await call('fc_audit_mesh', meshArgs);
                manifest.mesh.push({ object: target, ok: mr.ok === true, code: mr.code ?? null, text: mr.text ?? '' });
                if (mr.code !== 'MESH_PASS') {
                    return abort('DELIVER_MESH_FAILED',
                        '✗ 交付中止：网格体检未通过（' + (target ? target + ' · ' : '') + String(mr.code ?? '?') + '），未导出任何文件。' + NL + String(mr.text ?? ''),
                        { step: 'mesh', object: target, code: mr.code ?? null });
                }
            }

            // ③ 导出 step / stl（verify=true：重开文件回读校验）
            for (const fmt of formats) {
                const outPath = join(outDir, name + FORMAT_EXTS[fmt]);
                attemptedPaths.push(outPath);
                const er = await call('fc_export', {
                    format: fmt,
                    doc_name: docName,
                    objects: objNames.join(','),
                    path: outPath,
                    timeout,
                    linear_deflection: ld.value,
                    angular_deflection: ad.value,
                    verify: true,
                });
                const info = asRecord(er.result);
                const record = {
                    format: fmt,
                    ok: er.ok === true,
                    code: er.code ?? null,
                    path: info.path ?? outPath,
                    bytes: info.bytes ?? null,
                    md5: info.md5 ?? null,
                    sha256: null,
                    verify: er.verify ?? info.verify ?? null,
                    text: er.text ?? '',
                };
                if (er.ok === true) {
                    try {
                        record.sha256 = sha256File(record.path);
                    }
                    catch (e) {
                        manifest.exports.push(record);
                        return abort('DELIVER_EXPORT_FAILED',
                            '✗ 交付中止：' + fmt.toUpperCase() + ' 已导出，但计算 SHA-256 失败（' +
                            (e instanceof Error ? e.message : String(e)) + '）。',
                            { step: 'export', format: fmt, reason: 'hash_failed' });
                    }
                }
                manifest.exports.push(record);
                if (er.ok !== true) {
                    return abort('DELIVER_EXPORT_FAILED',
                        '✗ 交付中止：' + fmt.toUpperCase() + ' 导出 / 回读校验失败（' + String(er.code ?? '?') + '）。' + NL + String(er.text ?? ''),
                        { step: 'export', format: fmt, code: er.code ?? null });
                }
            }

            // ④ manifest
            manifest.status = 'delivered';
            manifest.completed_at = new Date().toISOString();
            const werr = persist();
            if (werr) {
                if (cleanupOnFailure) {
                    const cleaned = cleanupFiles();
                    return fail('DELIVER_MANIFEST_FAILED',
                        '✗ 导出已完成，但 manifest 写入失败: ' + manifestPath + NL + werr.message +
                        (cleaned.failed.length ? NL + '⚠ cleanup 失败: ' + cleaned.failed.map((f) => f.path + ' (' + f.error + ')').join('; ') : ''),
                        { manifest: manifestPath, report: manifest, details: { step: 'manifest', cleanup: manifest.cleanup } });
                }
                return fail('DELIVER_MANIFEST_FAILED', '✗ 导出已完成，但 manifest 写入失败: ' + manifestPath + NL + werr.message, { manifest: manifestPath, report: manifest });
            }
            const lines = [
                '✓ 交付包完成（manifest @2）: ' + manifestPath,
                '文档: ' + String(docName ?? '(活动文档)') + ' · 对象: ' + (objNames.length ? objNames.join(', ') : '(全部带 Shape 的对象)'),
                '体检: AUDIT_PASS · 网格: ' + String(manifest.mesh.length) + ' 项 PASS · 导出: ' + String(formats.join('+')),
            ];
            for (const ex of manifest.exports)
                lines.push('· ' + String(ex.format).toUpperCase() + ': ' + String(ex.path) + ' · ' + String(ex.bytes) + ' bytes · md5 ' + String(ex.md5) +
                    ' · sha256 ' + String(ex.sha256) + (ex.verify && ex.verify.ok === true ? ' · verify PASS' : ''));
            return ok('DELIVER_PASS', lines.join(NL), { manifest: manifestPath, report: manifest });
        },
    });
}
