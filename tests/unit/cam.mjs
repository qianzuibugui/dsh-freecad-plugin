/**
 * v2.15.0 fc_cam 参数校验 + camScript 断言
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

// ── v2.15.0：fc_cam（CAM 平面立铣）──
t('unit: cam-args 校验（op / model / depth / tool_dia / stepover / side / faces / spindle_dir / 默认值）', () => {
    const bad = (args, needle) => {
        const r = validateCamArgs(args);
        assert.ok(r.error && String(r.error).includes(needle), JSON.stringify(args) + ' → ' + String(r.error));
    };
    bad({ op: '3d', model: 'P', depth: 1, tool_dia: 6 }, 'op 只支持');
    bad({ op: 'face', depth: 1, tool_dia: 6 }, 'model 必填');
    bad({ op: 'face', model: 'P', depth: -1, tool_dia: 6 }, 'depth');
    bad({ op: 'face', model: 'P', depth: 1 }, 'tool_dia');
    bad({ op: 'face', model: 'P', depth: 1, tool_dia: 6, stepover: 0 }, 'stepover');
    bad({ op: 'face', model: 'P', depth: 1, tool_dia: 6, stepover: 96 }, 'stepover');
    bad({ op: 'profile', model: 'P', depth: 1, tool_dia: 6, stepover: 50 }, 'stepover 仅用于');
    bad({ op: 'face', model: 'P', depth: 1, tool_dia: 6, side: 'outside' }, 'side 仅用于');
    bad({ op: 'profile', model: 'P', depth: 1, tool_dia: 6, side: 'both' }, 'side 只支持');
    bad({ op: 'face', model: 'P', depth: 1, tool_dia: 6, faces: ['Face1'] }, 'face 不需要 faces');
    bad({ op: 'pocket', model: 'P', depth: 1, tool_dia: 6, faces: 'Face1' }, 'faces 必须是');
    bad({ op: 'pocket', model: 'P', depth: 1, tool_dia: 6, faces: ['F1'] }, '非法面名');
    bad({ op: 'face', model: 'P', depth: 1, tool_dia: 6, spindle_dir: 'up' }, 'spindle_dir');
    bad({ op: 'face', model: 'P', depth: 1, tool_dia: 6, feed_xy: -5 }, 'feed_xy');
    const okv = validateCamArgs({ op: 'POCKET', model: ' Part ', depth: 5, tool_dia: 6 });
    assert.ok(!okv.error, String(okv.error));
    assert.equal(okv.value.op, 'pocket');
    assert.equal(okv.value.model, 'Part');
    assert.equal(okv.value.stepover, null);
    assert.equal(okv.value.stepdown, null);
    assert.equal(okv.value.side, null);
    assert.equal(okv.value.faces, null);
    assert.equal(okv.value.feedXY, CAM_FEED_DEFAULTS.xy);
    assert.equal(okv.value.feedZ, CAM_FEED_DEFAULTS.z);
    assert.equal(okv.value.rapidXY, CAM_FEED_DEFAULTS.rapidXY);
    assert.equal(okv.value.spindle, CAM_FEED_DEFAULTS.spindle);
    assert.equal(okv.value.spindleDir, 'Forward');
    assert.equal(okv.value.post, 'generic');
    assert.equal(okv.value.jobName, null);
    assert.equal(okv.value.gcodePath, null);
    const cw = validateCamArgs({ op: 'face', model: 'P', depth: 1, tool_dia: 6, spindle_dir: 'CCW' });
    assert.equal(cw.value.spindleDir, 'Reverse');
});
t('unit: camScript 字符串契约（op 分支 / 深度映射 / 质量门标记 / G-code 落盘）', () => {
    const py = camScript({ op: 'pocket', model: 'Part', toolDia: 6, depth: 5, stepover: 50, gcodePath: 'C:/x/p.ngc' });
    assert.ok(py.includes('OP = "pocket"'), py.slice(0, 200));
    assert.ok(py.includes('TOOLDIA = 6'));
    assert.ok(py.includes('FC_CAM_JSON') && py.includes('FC_CAM_ERR'));
    assert.ok(py.includes('PostProcessorFactory') && py.includes('Path.Op.Pocket'));
    assert.ok(py.includes('_setp(opobj, "StepOver", STEPOVER if STEPOVER is not None else 50)'));
    assert.ok(py.includes('_setp(opobj, "StepDown", STEPDOWN if STEPDOWN is not None else DEPTH)'), '0 是合法切深——真值判断会把它当 None');
    // v3.0.1：NaN 数值守卫——cam-args 已拦，生成器再兜一道（NaN 不得变成 None 进 Python）
    const nanPy = camScript({ op: 'face', model: 'P', toolDia: NaN, depth: 'abc', feedXY: undefined });
    assert.ok(nanPy.includes('TOOLDIA = 0') && nanPy.includes('DEPTH = 0') && nanPy.includes('FEEDXY = 900'), nanPy.slice(0, 300));
    const face = camScript({ op: 'face', model: 'P', toolDia: 6, depth: 2 });
    assert.ok(face.includes('_setp(opobj, "PassExtension", 0)'), 'face 应清零 PassExtension（刀路包络门依赖）');
    // v3.1.0：profile 分支的 StepDown 同样用 is not None（审查时漏过第三处，demo 测试抓出）
    const profPy = camScript({ op: 'profile', model: 'P', toolDia: 4, depth: 10 });
    assert.ok(profPy.includes('STEPDOWN if STEPDOWN is not None else DEPTH'), 'profile 分支 StepDown 也应用 is not None');
    assert.ok(face.includes('GCODE = None'));
    assert.ok(face.includes('"FinalDepth", stock_top - DEPTH'));
    const prof = camScript({ op: 'profile', model: 'P', toolDia: 6, depth: 10 });
    assert.ok(prof.includes('Path.Op.Profile') && prof.includes('"Side"'));
    assert.ok(prof.includes('_cycle_seconds(opobj)'));
});
t('unit: envelope CAM 码表 + capabilities / manifest 计数（v2.15.0）', () => {
    assert.equal(CODES.CAM_PASS.ok, true);
    assert.equal(CODES.CAM_FAILED.ok, false);
    assert.ok(isKnownCode('CAM_PASS') && isKnownCode('CAM_FAILED'));
    assert.ok(ADDON_WRITE_TOOLS.has('fc_cam'));
    assert.ok(MANIFEST_WRITE_TOOLS.includes('fc_cam'));
    assert.equal(MANIFEST_WRITE_TOOLS.length, 26);
});
