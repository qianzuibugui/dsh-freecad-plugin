/**
 * lib/rpc.js daemon 看护断言（异步）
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

// ── rpc.js: daemon 看护（v2.1.1 长任务误杀修复）──
ta('watchdog: 有在途请求时跳过探活，不误杀 daemon', async () => {
    const writes = [];
    const state = {
        key: 'unit-busy:1', alive: true, pending: new Map([[99, () => {}]]), nextId: 100,
        child: { stdin: { write: (s) => writes.push(s) }, kill: () => { throw new Error('不应 kill'); } },
    };
    rpcTest.daemons.set(state.key, state);
    try {
        const out = await pingDaemons(30);
        assert.equal(out.length, 1);
        assert.equal(out[0].skipped, 'busy');
        assert.equal(out[0].responsive, null);
        assert.equal(out[0].alive, true);
        assert.equal(writes.length, 0, 'busy 时不应发 ping');
        assert.equal(state.alive, true);
        assert.equal(rpcTest.daemons.get(state.key), state);
    }
    finally {
        rpcTest.daemons.delete(state.key);
    }
});
ta('watchdog: 探活期间变成 busy → 超时不退役', async () => {
    const pending = new Map();
    let killed = false;
    const state = {
        key: 'unit-busy:2', alive: true, pending, nextId: 1,
        child: {
            stdin: { write: () => { pending.set(999, () => {}); } }, // 模拟探活期间来了新请求
            kill: () => { killed = true; },
        },
    };
    rpcTest.daemons.set(state.key, state);
    try {
        const out = await pingDaemons(30);
        assert.equal(killed, false);
        assert.equal(state.alive, true);
        assert.equal(out[0].skipped, 'busy');
        assert.equal(rpcTest.daemons.get(state.key), state);
    }
    finally {
        rpcTest.daemons.delete(state.key);
    }
});
ta('watchdog: 空闲 daemon 探活超时仍退役（回归）', async () => {
    let killed = false;
    const state = {
        key: 'unit-idle:3', alive: true, pending: new Map(), nextId: 1,
        child: { stdin: { write: () => {} }, kill: () => { killed = true; } },
    };
    rpcTest.daemons.set(state.key, state);
    try {
        const out = await pingDaemons(30);
        assert.equal(killed, true);
        assert.equal(state.alive, false);
        assert.equal(out[0].responsive, false);
        assert.equal(rpcTest.daemons.has(state.key), false);
    }
    finally {
        rpcTest.daemons.delete(state.key);
    }
});
