/**
 * lib/launch.js 支撑层断言（纯函数 + 本地探端口，含异步 probePort）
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

// ── launch.js: fc_launch 支撑层（纯函数 + 本地探端口）──
t('launch: freecadExeCandidates config 覆盖排第一且为数组', () => {
    const list = freecadExeCandidates('D:\\somewhere\\FreeCAD.exe');
    assert.ok(Array.isArray(list));
    assert.equal(list[0], 'D:\\somewhere\\FreeCAD.exe');
});
t('launch: findFreeCADExe 命中 config 路径（source=config.freecadExe）', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'fc-launch-'));
    try {
        const hit = findFreeCADExe(dir);
        assert.ok(hit, '应命中存在的 config 路径');
        assert.equal(hit.path, dir);
        assert.equal(hit.source, 'config.freecadExe');
    }
    finally {
        rmSync(dir, { recursive: true, force: true });
    }
});
t('launch: formatLaunchReport ready（诊断已就绪，无需启动）', () => {
    const s = formatLaunchReport({ state: 'ready', host: '127.0.0.1', port: 9875, addonVersion: '0.1.34', protocol: 7 });
    assert.ok(s.includes('已在运行'));
    assert.ok(s.includes('无需启动'));
    assert.ok(s.includes('0.1.34'));
});
t('launch: formatLaunchReport not_running（launch=true 指引 + exe 缺失提示）', () => {
    const s = formatLaunchReport({ state: 'not_running', host: '127.0.0.1', port: 9875, exe: null, addonDir: null });
    assert.ok(s.includes('未运行'));
    assert.ok(s.includes('launch=true'));
    assert.ok(s.includes('config.freecadExe'));
});
t('launch: formatLaunchReport launched_ready（PID + 不受插件管理提示）', () => {
    const s = formatLaunchReport({ state: 'launched_ready', host: '127.0.0.1', port: 9875, exe: { path: 'C:\\FreeCAD\\bin\\FreeCAD.exe', source: 'Program Files 扫描' }, pid: 4242, waitSec: 60 });
    assert.ok(s.includes('已启动'));
    assert.ok(s.includes('4242'));
    assert.ok(s.includes('不受插件管理'));
});
t('launch: formatLaunchReport 失败分支（exe_not_found / addon 不应答 / 端口没开）', () => {
    const a = formatLaunchReport({ state: 'exe_not_found', host: '127.0.0.1', port: 9875, addonDir: null });
    assert.ok(a.includes('未检测到 FreeCAD.exe'));
    const b = formatLaunchReport({ state: 'port_open_addon_silent', host: '127.0.0.1', port: 9875, pingError: 'refused' });
    assert.ok(b.includes('不应答'));
    const c = formatLaunchReport({ state: 'launched_no_port', host: '127.0.0.1', port: 9875, pid: 7, waitSec: 30 });
    assert.ok(c.includes('未监听'));
});
ta('launch: probePort 对监听端口 true、对关闭端口 false', async () => {
    const srv = net.createServer();
    await new Promise((r) => srv.listen(0, '127.0.0.1', r));
    const port = srv.address().port;
    assert.equal(await probePort('127.0.0.1', port, 1000), true);
    await new Promise((r) => srv.close(r));
    assert.equal(await probePort('127.0.0.1', port, 500), false);
});
