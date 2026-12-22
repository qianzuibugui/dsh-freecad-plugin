/**
 * scripts/clean-out.mjs planCleanOut / cleanOut 断言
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

t('clean:out v2.11.0 P2: 按时间戳保留最近 N 次、删旧文件、固定名产物不动、keep=0 全清时间戳产物', () => {
    const tmp = mkdtempSync(path.join(os.tmpdir(), 'fc-cleanout-'));
    try {
        const mk = (rel, body = 'x') => {
            const p = path.join(tmp, rel);
            mkdirSync(path.dirname(p), { recursive: true });
            writeFileSync(p, body);
            return p;
        };
        mk('fc_plugin_test_20261218-200202.glb');
        mk('fc_plugin_test_20261218-200202.stl');
        mk('fc_plugin_test_20261219-100711.stl');
        mk('fc_plugin_test_20261220-100711.glb');
        mk('fc_plugin_test_20261221-100711.glb');
        mk('e2e-run.log');
        mk('headless_e2e.stl');
        mk('snapshots/fc_plugin_test_20261218-200202_e2e.FCStd');
        mk('snapshots/fc_plugin_test_20261221-100711_e2e.FCStd');

        const p = planCleanOut(tmp, { keep: 2 });
        assert.deepEqual(p.keepStamps, ['20261221-100711', '20261220-100711']);
        assert.deepEqual(p.dropStamps, ['20261219-100711', '20261218-200202']);
        assert.equal(p.deleteFiles.length, 4, '旧时间戳的 glb/stl + snapshot 共 4 个');
        assert.equal(p.untimestamped.length, 2, '固定名产物不参与清理');
        assert.equal(p.keptFiles, 5);
        // dryRun 不真删
        cleanOut(tmp, { keep: 2, dryRun: true });
        assert.ok(existsSync(path.join(tmp, 'fc_plugin_test_20261218-200202.glb')));
        // 真删：旧时间戳删掉，新时间戳与固定名产物保留
        cleanOut(tmp, { keep: 2 });
        assert.ok(!existsSync(path.join(tmp, 'fc_plugin_test_20261218-200202.glb')));
        assert.ok(!existsSync(path.join(tmp, 'fc_plugin_test_20261218-200202.stl')));
        assert.ok(!existsSync(path.join(tmp, 'fc_plugin_test_20261219-100711.stl')));
        assert.ok(!existsSync(path.join(tmp, 'snapshots/fc_plugin_test_20261218-200202_e2e.FCStd')));
        assert.ok(existsSync(path.join(tmp, 'fc_plugin_test_20261220-100711.glb')));
        assert.ok(existsSync(path.join(tmp, 'fc_plugin_test_20261221-100711.glb')));
        assert.ok(existsSync(path.join(tmp, 'snapshots/fc_plugin_test_20261221-100711_e2e.FCStd')));
        assert.ok(existsSync(path.join(tmp, 'e2e-run.log')));
        assert.ok(existsSync(path.join(tmp, 'headless_e2e.stl')));
        // keep=0：所有带时间戳的产物清掉，固定名产物仍在
        const zero = cleanOut(tmp, { keep: 0 });
        assert.equal(zero.deleteFiles.length, 3);
        assert.ok(existsSync(path.join(tmp, 'e2e-run.log')));
        assert.ok(existsSync(path.join(tmp, 'headless_e2e.stl')));
    }
    finally {
        rmSync(tmp, { recursive: true, force: true });
    }
});
