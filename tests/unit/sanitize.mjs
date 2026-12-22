/**
 * lib/sanitize.js 出口门（同步）+ guardToolExecute 包装（异步 ta）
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

// ── sanitize.js: losslessSanitize 出口门（同步）──
t('sanitize: NaN→null + fix 记录', () => {
    const { value, fixes } = losslessSanitize({ text: 'x', m: NaN });
    assert.equal(value.m, null);
    assert.ok(fixes.some((f) => f.includes('NaN')));
});
t('sanitize: undefined→null', () => {
    const { value } = losslessSanitize({ a: undefined });
    assert.equal(value.a, null);
});
t('sanitize: -0→0', () => {
    const { value, fixes } = losslessSanitize({ z: -0 });
    assert.equal(Object.is(value.z, -0), false);
    assert.equal(value.z, 0);
    assert.ok(fixes.some((f) => f.includes('-0')));
});
t('sanitize: ±Infinity→null', () => {
    const { value } = losslessSanitize({ i: Infinity, j: -Infinity });
    assert.equal(value.i, null);
    assert.equal(value.j, null);
});
t('sanitize: 良构回执原样透传 + 无 fix', () => {
    const receipt = { text: '✓ done', image: { attachmentId: 'a1', mediaType: 'image/png', bytes: 123, width: 10, height: 20 } };
    const { value, fixes } = losslessSanitize(receipt);
    assert.equal(value.text, '✓ done');
    assert.deepEqual(value.image, receipt.image);
    assert.equal(fixes.length, 0);
});
t('sanitize: 嵌套 + 数组消毒', () => {
    const { value, fixes } = losslessSanitize({ box: { w: NaN }, list: [1, Infinity, 3] });
    assert.equal(value.box.w, null);
    assert.equal(value.list[1], null);
    assert.equal(value.list[0], 1);
    assert.ok(fixes.length >= 2);
});
t('sanitize: bigint→string, function→null', () => {
    const { value } = losslessSanitize({ b: 10n, f: () => {} });
    assert.equal(value.b, '10');
    assert.equal(value.f, null);
});
t('sanitize: 循环引用→null 不死循环', () => {
    const o = { name: 'x' };
    o.self = o;
    const { value } = losslessSanitize(o);
    assert.equal(value.name, 'x');
    assert.equal(value.self, null);
});
t('sanitize: 共享引用不是循环（DAG 正常复制）', () => {
    const shared = [1, 2];
    const { value, fixes } = losslessSanitize({ x: shared, y: shared });
    assert.deepEqual(value.x, [1, 2]);
    assert.deepEqual(value.y, [1, 2]);
    assert.equal(fixes.length, 0);
});
t('sanitize: capText 截断并幂等', () => {
    const once = capText('x'.repeat(20000));
    assert.ok(once.length < 20000);
    assert.ok(once.includes('回执已截断'));
    assert.equal(capText(once), once);
});

// ── sanitize.js: guardToolExecute 包装（异步，收集后统一 await）──
ta('guard: 良构回执原样透传（不附注）', async () => {
    const origWarn = console.warn;
    let warned = false;
    console.warn = () => { warned = true; };
    try {
        const receipt = { text: '✓ ok', image: { attachmentId: 'a', mediaType: 'image/png', bytes: 5, width: 1, height: 1 } };
        const wrapped = guardToolExecute('fc-ok', async () => receipt);
        const value = await wrapped({}, {});
        assert.equal(value.text, '✓ ok');
        assert.deepEqual(value.image, receipt.image);
        assert.equal(warned, false);
    }
    finally {
        console.warn = origWarn;
    }
});
ta('guard: 消毒并附注到 text', async () => {
    const origWarn = console.warn, origErr = console.error;
    let warned = '';
    console.warn = (s) => { warned = String(s); };
    console.error = () => {};
    try {
        const wrapped = guardToolExecute('fc-test', async () => ({ text: 'hello', m: NaN }));
        const value = await wrapped({}, {});
        assert.ok(value.text.startsWith('hello'));
        assert.ok(value.text.includes('回执已消毒'));
        assert.equal(value.m, null);
        assert.ok(warned.includes('fc-test'));
    }
    finally {
        console.warn = origWarn;
        console.error = origErr;
    }
});
ta('guard: 异常折成可读回执', async () => {
    const origErr = console.error;
    console.error = () => {};
    try {
        const wrapped = guardToolExecute('fc-boom', async () => { throw new Error('kaboom'); });
        const value = await wrapped({}, {});
        assert.ok(value.text.includes('✗'));
        assert.ok(value.text.includes('kaboom'));
        assert.ok(value.text.includes('fc_health'));
    }
    finally {
        console.error = origErr;
    }
});
ta('guard: 长回执统一截断（所有工具出口）', async () => {
    const wrapped = guardToolExecute('fc-long', async () => ({ text: 'x'.repeat(20000) }));
    const value = await wrapped({}, {});
    assert.ok(value.text.length < 20000);
    assert.ok(value.text.includes('回执已截断'));
});
