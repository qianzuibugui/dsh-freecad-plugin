/**
 * lib/deliver-integrity.js 交付完整性断言（sha256 / md5 / verifyManifest）
 * （自 tests/unit.mjs 拆出——断言正文逐字未动；t / ta 由 ../_harness.mjs 提供）
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync, mkdtempSync, rmSync, mkdirSync, readdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { auditScript, exportScript, snapshotScript, restoreScript, reloadSafetyScript, femProbeScript, activate3DViewScript, techDrawScript, techDrawDimensionScript, meshAuditScript, meshRepairScript, sketchScript, sketchConstraintSpec, spreadsheetScript, partDesignScript, measureScript, assemblyScript, enclosureScript } from '../../lib/scripts.js';
import { parseSkillFrontmatter, readBundledSkill } from '../../lib/skill.js';
import { losslessSanitize, guardToolExecute, capText } from '../../lib/sanitize.js';
import { findPython, pingDaemons, createUtf8Stream, __test as rpcTest } from '../../lib/rpc.js';
import { probePort, freecadExeCandidates, findFreeCADExe, formatLaunchReport, addonDirCandidates, detectAddonDir, isLegacyAddonDir } from '../../lib/launch.js';
import { applyEnvelope, classifyReceipt, rpcFailCode, CODES, isKnownCode } from '../../lib/envelope.js';
import { ok, fail } from '../../lib/receipt.js';
import { createToolSpecs, __internals, TOOL_ORDER } from '../../lib/tool-specs.js';
import { validateEnclosureArgs } from '../../lib/enclosure-args.js';
import { buildCapabilityMatrix, formatCapabilityMatrix, EXPORT_FORMATS, ADDON_WRITE_TOOLS } from '../../lib/capabilities.js';
import { WRITE_TOOLS as MANIFEST_WRITE_TOOLS } from '../../lib/manifest.js';
import { HEADLESS_MARKER, parseHeadlessMarker, buildHeadlessScript, freecadCmdCandidates, findFreecadCmd, __resetFreecadCmdCache, probeFreecadCmd, headlessRun, headlessFailCode } from '../../lib/headless.js';
import { diagnoseSetup, SETUP_MIN_NODE_MAJOR } from '../../lib/setup-doctor.js';
import { probeFemToolchain, createFemProbeCache, FEM_PROBE_TTL_MS } from '../../lib/tools/_fem-probe.js';
import { verifyManifest, sha256File, md5File } from '../../lib/deliver-integrity.js';
import { validateCamArgs, CAM_FEED_DEFAULTS } from '../../lib/cam-args.js';
import { camScript } from '../../lib/scripts/cam.js';
import { parseExecMarker } from '../../lib/tools/_shared.js';
import { createEnv } from '../../lib/tools/_env.js';
import { num as scriptNum, fcPrelude } from '../../lib/scripts/_shared.js';
import { planCleanOut, cleanOut } from '../../scripts/clean-out.mjs';
import net from 'node:net';
import { t, ta } from '../_harness.mjs';

// ── v2.13.0: deliver-integrity ──
t('deliver-integrity: sha256File / md5File 与标准哈希一致', () => {
    const tmp = mkdtempSync(path.join(os.tmpdir(), 'fc-integrity-'));
    try {
        const file = path.join(tmp, 'abc.bin');
        writeFileSync(file, 'abc');
        assert.equal(sha256File(file), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
        assert.equal(md5File(file), '900150983cd24fb0d6963f7d28e17f72');
    }
    finally {
        rmSync(tmp, { recursive: true, force: true });
    }
});
t('deliver-integrity: verifyManifest @2 正向，相对路径按 baseDir 解析', () => {
    const bundleDir = path.join('C:/bundle');
    const files = { [path.join(bundleDir, 'part.step')]: 'step-body' };
    const body = files[path.join(bundleDir, 'part.step')];
    const io = {
        exists: (p) => Object.prototype.hasOwnProperty.call(files, p),
        size: (p) => Buffer.byteLength(files[p]),
        md5: (p) => createHash('md5').update(files[p]).digest('hex'),
        sha256: (p) => createHash('sha256').update(files[p]).digest('hex'),
    };
    const manifest = {
        schema: 'dsh-freecad-plugin/deliver-manifest@2', tool: 'fc_deliver', version: '2.13.0',
        freecad_version: null, status: 'delivered', requested_formats: ['step'],
        params: { linear_deflection: 0.1, angular_deflection: 0.5 },
        exports: [{
            format: 'step', ok: true, code: 'OK', path: 'part.step', bytes: Buffer.byteLength(body),
            md5: createHash('md5').update(body).digest('hex'),
            sha256: createHash('sha256').update(body).digest('hex'),
            verify: { ok: true },
        }],
    };
    const r = verifyManifest(manifest, { baseDir: bundleDir, io });
    assert.equal(r.ok, true);
    assert.equal(r.code, 'DELIVER_VERIFY_PASS');
    assert.equal(r.schema, 'dsh-freecad-plugin/deliver-manifest@2');
    assert.equal(r.checked, 1);
    assert.deepEqual(r.errors, []);
});
t('deliver-integrity: verifyManifest 校验 drawing[]（v2.14.0：与 exports 同构，verify=null 不报错）', () => {
    const bundleDir = path.join('C:/bundle2');
    const files = {
        [path.join(bundleDir, 'part.step')]: 'step-body',
        [path.join(bundleDir, 'part.drawing.pdf')]: 'pdf-body',
        [path.join(bundleDir, 'part.drawing.svg')]: 'svg-body',
    };
    const io = {
        exists: (p) => Object.prototype.hasOwnProperty.call(files, p),
        size: (p) => Buffer.byteLength(files[p]),
        md5: (p) => createHash('md5').update(files[p]).digest('hex'),
        sha256: (p) => createHash('sha256').update(files[p]).digest('hex'),
    };
    const mkRec = (format, rel, body) => ({
        format, ok: true, code: 'OK', path: rel, bytes: Buffer.byteLength(body),
        md5: createHash('md5').update(body).digest('hex'),
        sha256: createHash('sha256').update(body).digest('hex'),
        verify: null,
    });
    const manifest = {
        schema: 'dsh-freecad-plugin/deliver-manifest@2', tool: 'fc_deliver', version: '2.14.0',
        freecad_version: null, status: 'delivered', requested_formats: ['step'],
        params: { linear_deflection: 0.1, angular_deflection: 0.5 },
        exports: [mkRec('step', 'part.step', files[path.join(bundleDir, 'part.step')])],
        drawing: [
            mkRec('pdf', 'part.drawing.pdf', files[path.join(bundleDir, 'part.drawing.pdf')]),
            mkRec('svg', 'part.drawing.svg', files[path.join(bundleDir, 'part.drawing.svg')]),
        ],
    };
    const r = verifyManifest(manifest, { baseDir: bundleDir, io });
    assert.equal(r.ok, true, JSON.stringify(r.errors));
    assert.equal(r.checked, 3, 'exports 1 + drawing 2');
    assert.deepEqual(r.errors, []);
    files[path.join(bundleDir, 'part.drawing.svg')] = 'svg-bodY';
    const bad = verifyManifest(manifest, { baseDir: bundleDir, io });
    assert.equal(bad.ok, false);
    assert.ok(bad.errors.some((e) => e.format === 'svg' && e.reason === 'sha256_mismatch'));
    assert.ok(bad.errors.some((e) => e.format === 'svg' && e.reason === 'md5_mismatch'));
    assert.ok(!bad.errors.some((e) => e.format === 'svg' && e.reason === 'bytes_mismatch'), '同长度篡改不应触发 bytes_mismatch');
});
t('deliver-integrity: verifyManifest 支持 @1（仅 md5），@2 严格模式要求新增字段', () => {
    const body = 'legacy';
    const md5 = createHash('md5').update(body).digest('hex');
    const io = {
        exists: () => true,
        size: () => Buffer.byteLength(body),
        md5: () => md5,
        sha256: () => createHash('sha256').update(body).digest('hex'),
    };
    const v1 = {
        schema: 'dsh-freecad-plugin/deliver-manifest@1', status: 'delivered',
        exports: [{ format: 'step', ok: true, code: 'OK', path: 'legacy.step', bytes: Buffer.byteLength(body), md5 }],
    };
    const r1 = verifyManifest(v1, { io });
    assert.equal(r1.ok, true, JSON.stringify(r1.errors));
    assert.equal(r1.schema, 'dsh-freecad-plugin/deliver-manifest@1');

    const v2 = {
        schema: 'dsh-freecad-plugin/deliver-manifest@2', status: 'delivered',
        exports: [{ format: 'step', ok: true, code: 'OK', path: 'legacy.step', bytes: Buffer.byteLength(body), md5 }],
    };
    const strict = verifyManifest(v2, { io });
    assert.equal(strict.ok, false);
    assert.equal(strict.code, 'DELIVER_VERIFY_FAILED');
    const reasons = strict.errors.map((e) => e.reason);
    for (const need of ['missing_requested_formats', 'missing_params', 'missing_freecad_version', 'missing_sha256'])
        assert.ok(reasons.includes(need), '缺 ' + need + ': ' + JSON.stringify(reasons));
    const loose = verifyManifest(v2, { io, strict: false });
    assert.equal(loose.ok, true, JSON.stringify(loose.errors));
});
t('deliver-integrity: verifyManifest 文件缺失 / bytes / md5 / sha256 / verify 失败分支', () => {
    const body = 'good-body';
    const md5 = createHash('md5').update(body).digest('hex');
    const sha = createHash('sha256').update(body).digest('hex');
    const base = {
        schema: 'dsh-freecad-plugin/deliver-manifest@2', status: 'delivered',
        requested_formats: ['step'], params: { linear_deflection: 0.1, angular_deflection: 0.5 }, freecad_version: null,
        exports: [{ format: 'step', ok: true, code: 'OK', path: 'part.step', bytes: Buffer.byteLength(body), md5, sha256: sha, verify: { ok: true } }],
    };
    const makeIo = (exists, size, md5Fn, shaFn) => ({
        exists: () => exists,
        size: () => size,
        md5: () => md5Fn,
        sha256: () => shaFn,
    });
    const missing = verifyManifest(base, { io: makeIo(false, 0, md5, sha) });
    assert.ok(missing.errors.some((e) => e.reason === 'missing_file'));
    const bytes = verifyManifest(base, { io: makeIo(true, 1, md5, sha) });
    assert.ok(bytes.errors.some((e) => e.reason === 'bytes_mismatch'));
    const badMd5 = verifyManifest(base, { io: makeIo(true, Buffer.byteLength(body), '0'.repeat(32), sha) });
    assert.ok(badMd5.errors.some((e) => e.reason === 'md5_mismatch'));
    const badSha = verifyManifest(base, { io: makeIo(true, Buffer.byteLength(body), md5, '0'.repeat(64)) });
    assert.ok(badSha.errors.some((e) => e.reason === 'sha256_mismatch'));
    const verifyBad = verifyManifest({ ...base, exports: [{ ...base.exports[0], verify: { ok: false } }] }, { io: makeIo(true, Buffer.byteLength(body), md5, sha) });
    assert.ok(verifyBad.errors.some((e) => e.reason === 'verify_not_ok'));
});
t('deliver-integrity: verifyManifest 非对象 / 非法 schema / 非 delivered / 空 exports', () => {
    const badManifest = verifyManifest(null, {});
    assert.equal(badManifest.ok, false);
    assert.ok(badManifest.errors.some((e) => e.reason === 'bad_manifest'));
    const io = { exists: () => true, size: () => 1, md5: () => 'a'.repeat(32), sha256: () => 'b'.repeat(64) };
    const unsupported = verifyManifest({ schema: 'x', status: 'failed', exports: [] }, { io });
    const reasons = unsupported.errors.map((e) => e.reason);
    for (const need of ['unsupported_schema', 'not_delivered', 'no_exports'])
        assert.ok(reasons.includes(need), '缺 ' + need + ': ' + JSON.stringify(reasons));
});
