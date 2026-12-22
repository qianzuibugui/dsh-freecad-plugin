/**
 * dsh-freecad-plugin —— 工具族：fc_deliver_verify（v2.13.0）。
 *
 * 只读校验 fc_deliver 写出的 manifest 与已落盘文件：
 *   - schema 必须是 @1 或 @2
 *   - status 必须是 delivered
 *   - exports 非空；每个文件存在，bytes / md5 / sha256 与 manifest 一致
 *   - @2 + strict（默认）额外要求 requested_formats / params / freecad_version / sha256
 *
 * 不重新体检几何、不导出、不发 addon RPC；restricted 模式也可用。
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { NL, T } from './_constants.js';
import { invalidArgs, ANY_SCHEMA, renderOne } from './_shared.js';
import { ok, fail } from '../receipt.js';
import { verifyManifest } from '../deliver-integrity.js';

function textOf(e) {
    return e instanceof Error ? e.message : String(e);
}

function failureReport(manifestPath, reason, message) {
    return {
        ok: false,
        code: 'DELIVER_VERIFY_FAILED',
        manifest: manifestPath,
        schema: null,
        status: null,
        checked: 0,
        errors: [{ index: null, format: null, path: manifestPath, reason, expected: 'readable JSON manifest', actual: message }],
    };
}

export function registerDeliverVerify(reg, env) {
    reg('fc-deliver-verify', {
        name: 'fc_deliver_verify',
        description: '【交付校验】只读校验 fc_deliver 的 manifest 与落盘文件：schema @1/@2、status=delivered、exports 非空、文件存在、bytes / md5 / sha256 一致。不重新体检、不导出、不发 RPC。成功 DELIVER_VERIFY_PASS；失败 DELIVER_VERIFY_FAILED。',
        parameters: {
            manifest: { type: 'string', description: 'manifest 文件路径（必填），例如 <out_dir>/<name>.manifest.json' },
            strict: { type: 'boolean', description: 'true（默认）= @2 必须有 sha256 / requested_formats / params / freecad_version；false = 只校验已存在的字段' },
        },
        output: { schema: ANY_SCHEMA, render: renderOne },
        isConcurrencySafe: () => true,
        timeoutMs: T.deliverVerify,
        async execute(args = {}) {
            const rawPath = args.manifest === undefined || args.manifest === null ? '' : String(args.manifest).trim();
            if (!rawPath)
                return invalidArgs('manifest 必填：交付包 manifest 文件路径（例如 <out_dir>/<name>.manifest.json）');
            if (args.strict !== undefined && args.strict !== null && typeof args.strict !== 'boolean')
                return invalidArgs('strict 必须是布尔值（默认 true）');
            const strict = args.strict !== false;
            const manifestPath = resolve(rawPath);

            let raw;
            try {
                raw = readFileSync(manifestPath, 'utf8');
            }
            catch (e) {
                const reason = e && e.code === 'ENOENT' ? 'missing' : 'unreadable';
                const report = failureReport(manifestPath, reason, textOf(e));
                return fail('DELIVER_VERIFY_FAILED',
                    '✗ 交付校验失败：manifest 不可读（' + reason + '）: ' + manifestPath + NL + textOf(e),
                    { manifest: manifestPath, report, details: { reason, manifest: manifestPath } });
            }

            let manifest;
            try {
                manifest = JSON.parse(raw);
            }
            catch (e) {
                const report = failureReport(manifestPath, 'bad_json', textOf(e));
                return fail('DELIVER_VERIFY_FAILED',
                    '✗ 交付校验失败：manifest 不是合法 JSON: ' + manifestPath + NL + textOf(e),
                    { manifest: manifestPath, report, details: { reason: 'bad_json', manifest: manifestPath } });
            }

            const report = verifyManifest(manifest, { baseDir: dirname(manifestPath), strict });
            report.manifest = manifestPath;
            if (report.ok) {
                const lines = [
                    '✓ 交付校验通过: ' + manifestPath,
                    'schema: ' + String(report.schema) + ' · status: ' + String(report.status) + ' · checked: ' + String(report.checked) + ' 个导出文件',
                ];
                return ok('DELIVER_VERIFY_PASS', lines.join(NL), { manifest: manifestPath, report });
            }

            const lines = [
                '✗ 交付校验失败: ' + manifestPath,
                'schema: ' + String(report.schema ?? '?') + ' · status: ' + String(report.status ?? '?') +
                    ' · checked: ' + String(report.checked) + ' 个导出文件 · ' + String(report.errors.length) + ' 个问题',
            ];
            for (const e of report.errors.slice(0, 20))
                lines.push('· ' + (e.index === null ? '' : '#' + String(e.index) + ' ') + (e.format ? String(e.format).toUpperCase() + ' ' : '') +
                    String(e.reason) + (e.path ? ' · ' + String(e.path) : '') +
                    (e.expected !== null || e.actual !== null ? ' · 期望 ' + String(e.expected) + ' / 实际 ' + String(e.actual) : ''));
            return fail('DELIVER_VERIFY_FAILED', lines.join(NL), {
                manifest: manifestPath,
                report,
                details: { reason: report.errors[0]?.reason ?? 'verify_failed', errors: report.errors },
            });
        },
    });
}
