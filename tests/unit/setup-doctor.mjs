/**
 * v3.0.0 setup doctor 纯逻辑断言（diagnoseSetup，合成 facts）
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

// ── v3.0.0：setup doctor 纯逻辑（diagnoseSetup，合成 facts，不探测不联网）──
function setupFacts(over = {}) {
    const base = {
        nodeVersion: 'v24.1.0',
        enginesNode: '>=24.9.0',
        pkg: { name: 'dsh-freecad-plugin', version: '3.0.0' },
        changelogVersion: '3.0.0',
        paths: {
            freecadExe: { found: { path: 'C:/FreeCAD/bin/FreeCAD.exe', source: '安装目录扫描' } },
            freecadCmd: { probe: { found: true, path: 'C:/FreeCAD/bin/freecadcmd.exe', source: '安装目录扫描' } },
            python: { found: 'C:/Python/python.exe', pythonVerified: true },
            addonDir: { dir: 'C:/Users/x/AppData/Roaming/FreeCAD/v26-3/Mod/FreeCADMCP', legacy: false },
            exportsDir: { configured: '', exists: false },
        },
        rpc: { host: '127.0.0.1', port: 9875, portOpen: true, ping: { ok: true, addonVersion: '1.4', protocolVersion: '1' } },
        git: { available: true, clean: true, ahead: 0 },
    };
    return { ...base, ...over };
}
t('unit: setup doctor 健康 facts → 全 ok、无 fail', () => {
    const r = diagnoseSetup(setupFacts());
    assert.equal(r.ok, true);
    assert.equal(r.summary.failCount, 0);
    assert.equal(r.summary.warnCount, 0);
    assert.equal(r.summary.total, 10, '检查项应为 10：' + r.checks.map((c) => c.id).join(','));
    assert.ok(r.checks.every((c) => c.state === 'ok'));
    assert.ok(r.checks.every((c) => typeof c.detail === 'string' && c.detail.length > 0));
});
t('unit: setup doctor 缺 FreeCAD / RPC down / 缺 Python → 三项 fail 且各带 fix', () => {
    const r = diagnoseSetup(setupFacts({
        paths: {
            freecadExe: { found: null },
            freecadCmd: { probe: { found: false, error: '未找到' } },
            python: { found: null },
            addonDir: { dir: null, legacy: false },
            exportsDir: { configured: '', exists: false },
        },
        rpc: { host: '127.0.0.1', port: 9999, portOpen: false, ping: null },
    }));
    assert.equal(r.ok, false);
    assert.deepEqual(r.summary.failed.sort(), ['addon-dir', 'freecad-exe', 'python', 'rpc']);
    for (const id of r.summary.failed) {
        const c = r.checks.find((x) => x.id === id);
        assert.equal(c.state, 'fail');
        assert.ok(c.fix && c.fix.length > 10, id + ' 的 fail 必须带可执行 fix');
    }
});
t('unit: setup doctor legacy addon / 缺 freecadcmd / 未 push → warn 不挡 ok', () => {
    const r = diagnoseSetup(setupFacts({
        paths: {
            freecadExe: { found: { path: 'C:/FreeCAD/bin/FreeCAD.exe', source: 'config.freecadExe' } },
            freecadCmd: { probe: { found: false, error: '未找到' } },
            python: { found: 'C:/Python/python.exe', pythonVerified: true },
            addonDir: { dir: 'C:/Users/x/AppData/Roaming/FreeCAD/Mod/FreeCADMCP', legacy: true },
            exportsDir: { configured: 'C:/nonexistent', exists: false },
        },
        git: { available: true, clean: false, ahead: 14 },
    }));
    assert.equal(r.ok, true, 'warn 不应让整体失败');
    const warns = r.checks.filter((c) => c.state === 'warn').map((c) => c.id);
    assert.ok(warns.includes('addon-dir') && warns.includes('freecadcmd') && warns.includes('exports-dir') && warns.includes('git'), 'warn 项: ' + warns.join(','));
    assert.ok(r.checks.find((c) => c.id === 'git').detail.includes('未 push'));
});
t('unit: setup doctor 版本不一致 → warn；Node 过低 → fail', () => {
    const r1 = diagnoseSetup(setupFacts({ changelogVersion: '2.15.0' }));
    assert.equal(r1.ok, true);
    const vc = r1.checks.find((c) => c.id === 'version-consistency');
    assert.equal(vc.state, 'warn');
    assert.ok(vc.fix.includes('release:check'));
    const r2 = diagnoseSetup(setupFacts({ nodeVersion: 'v16.20.0' }));
    assert.equal(r2.ok, false);
    assert.equal(r2.checks.find((c) => c.id === 'node').state, 'fail');
    const r3 = diagnoseSetup(setupFacts({ nodeVersion: 'v24.1.0' }));
    assert.equal(r3.checks.find((c) => c.id === 'node').state, 'ok');
    // engines 是 Node 基线单一真源：engines 放宽到 22 时 v22 也 ok
    const r4 = diagnoseSetup(setupFacts({ enginesNode: '>=22.0.0', nodeVersion: 'v22.5.0' }));
    assert.equal(r4.checks.find((c) => c.id === 'node').state, 'ok');
    assert.equal(SETUP_MIN_NODE_MAJOR, 24);
});
t('unit: setup doctor 端口 open 但 addon 不应答 → warn；git 不可用 → ok 跳过', () => {
    const r = diagnoseSetup(setupFacts({
        rpc: { host: '127.0.0.1', port: 9875, portOpen: true, ping: { ok: false, error: 'timeout' } },
        git: { available: false },
    }));
    assert.equal(r.ok, true);
    assert.equal(r.checks.find((c) => c.id === 'rpc').state, 'warn');
    assert.equal(r.checks.find((c) => c.id === 'git').state, 'ok');
});
