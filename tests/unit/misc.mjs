/**
 * 头注计数不变量 / parseExecMarker / downHint 回归 / fcPrelude 契约断言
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
// 与原 unit.mjs 的 here 语义对齐（指向 tests/ 目录）：模块挪到 tests/unit/ 后多退一级
const here = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

// ── 头注不变量：模块头注里提到的工具数 / WRITE_TOOLS 数必须与真源一致（防 38/39/34/25 式腐烂复发）──
t('unit: 头注计数不变量——「N 个 fc_* 工具」「WRITE_TOOLS N 项」== TOOL_ORDER / manifest 真源', () => {
    const files = ['index.js', 'client.js', 'lib/tool-specs.js', 'lib/envelope.js', 'lib/capabilities.js', 'lib/manifest.js'];
    let seen = 0;
    for (const f of files) {
        const head = readFileSync(path.join(here, '..', f), 'utf8').split('\n').slice(0, 25).join('\n');
        for (const m of head.matchAll(/(\d+)\s*个\s*fc_\*?\s*工具/g)) {
            seen += 1;
            assert.equal(Number(m[1]), TOOL_ORDER.length, f + ' 头注工具数 ' + m[1] + ' != TOOL_ORDER ' + TOOL_ORDER.length);
        }
        for (const m of head.matchAll(/WRITE_TOOLS\s*(\d+)\s*项/g)) {
            seen += 1;
            assert.equal(Number(m[1]), MANIFEST_WRITE_TOOLS.length, f + ' 头注 WRITE_TOOLS ' + m[1] + ' != manifest ' + MANIFEST_WRITE_TOOLS.length);
        }
    }
    assert.equal(TOOL_ORDER.length, MANIFEST_WRITE_TOOLS.length + 14, 'TOOL_ORDER 应 = WRITE_TOOLS + READ_TOOLS');
    assert.ok(seen >= 0); // 计数为 0 也合法（头注可以不写数字）；不变量只在写了数字时生效
});

// ── v3.0.1：marker 回执统一提取（16 处复制块收敛后的公共助手）──
t('unit: parseExecMarker 判别式提取（json / parse_failed / err / errJson / none）', () => {
    assert.deepEqual(parseExecMarker('x FC_AUDIT_JSON [1,2]\ny', 'FC_AUDIT_JSON', null), { state: 'json', value: [1, 2] });
    const bad = parseExecMarker('FC_X_JSON {oops', 'FC_X_JSON', null);
    assert.equal(bad.state, 'parse_failed');
    assert.ok(typeof bad.message === 'string' && bad.message.length > 0);
    // err 载荷保留标记后的原始文本（含前导空格——与原 16 处复制块行为一致）
    assert.deepEqual(parseExecMarker('a FC_X_ERR boom\nb', 'FC_X_JSON', 'FC_X_ERR'), { state: 'err', message: ' boom' });
    // json 标记优先于 err 标记（即使 err 也在场）
    assert.deepEqual(parseExecMarker('FC_X_ERR bad\nFC_X_JSON {"ok":true}', 'FC_X_JSON', 'FC_X_ERR'), { state: 'json', value: { ok: true } });
    const ej = parseExecMarker('FC_X_ERR {"stage":"bounds"}', 'FC_X_JSON', 'FC_X_ERR', true);
    assert.equal(ej.state, 'err');
    assert.deepEqual(ej.value, { stage: 'bounds' });
    const ejBad = parseExecMarker('FC_X_ERR plain', 'FC_X_JSON', 'FC_X_ERR', true);
    assert.equal(ejBad.value, null);
    assert.equal(ejBad.message, ' plain');
    assert.deepEqual(parseExecMarker('nothing here', 'FC_X_JSON', 'FC_X_ERR'), { state: 'none' });
    assert.deepEqual(parseExecMarker('', 'FC_X_JSON', null), { state: 'none' });
});

// ── v3.0.1：downHint 回归（曾是字符串 getter，30+ 处 downHint() 调用在 RPC 失败路径必抛 TypeError）──
t('unit: env.downHint 是函数且返回带 fc_health / 端口 的修法文本（调用时现读 host/port）', () => {
    const env = createEnv({}, {});
    assert.equal(typeof env.downHint, 'function', 'downHint 必须是函数（调用点都是 downHint() 形式）');
    const hint = env.downHint();
    assert.equal(typeof hint, 'string');
    assert.ok(hint.includes('fc_health'), hint);
    assert.ok(hint.includes('9875'), '默认端口应出现在提示里: ' + hint);
    // 解构后调用（工具族的真实用法）同样工作
    const { downHint } = createEnv({}, {});
    assert.ok(downHint().includes('确认 FreeCAD'));
});
t('unit: scripts num 守卫——NaN/Infinity 回退默认值（防 NaN→None 静默失败）', () => {
    assert.equal(scriptNum(NaN, 900), 900);
    assert.equal(scriptNum(Infinity, 900), 900);
    assert.equal(scriptNum(undefined, 900), 900);
    assert.equal(scriptNum('42', 900), 42);
    assert.equal(scriptNum(0, 900), 0);
});

// ── v3.0.1：fcPrelude 公共前导契约（5 家族接入；重复样板收敛）──
t('unit: fcPrelude 三助手齐全；迁移后的生成脚本含前导 + wrapper + _fc_err_out 尾巴', () => {
    const pre = fcPrelude().join(String.fromCharCode(10));
    assert.ok(pre.includes('def _fc_resolve_doc(docname, fail):'));
    assert.ok(pre.includes('def _fc_err_out(marker, exc, fail):'));
    assert.ok(pre.includes('def _fc_dry_run(doc, tmp_path, main):'));
    const asm = assemblyScript({ action: 'status' });
    assert.ok(asm.includes('def _fc_resolve_doc'), 'assembly 应含公共前导');
    assert.ok(asm.includes('return _fc_resolve_doc(docname, _AsmFail)'), 'wrapper 一行接入');
    assert.ok(asm.includes('_fc_err_out("FC_ASSEMBLY_ERR", exc, _AsmFail)'));
    assert.equal(asm.includes('if isinstance(exc, _AsmFail) else type(exc)'), false, '旧 ERR 尾巴应已移除');
    assert.ok(asm.includes('_fc_dry_run(_asm_doc_obj'), 'dry_run 克隆应走公共助手');
    const enc = enclosureScript({ boardW: 85, boardH: 56, pitchX: 58, pitchY: 49 });
    assert.ok(enc.includes('return _fc_resolve_doc(docname, _EncFail)'));
    const ms = measureScript({ action: 'distance', a: 'A', b: 'B' });
    assert.ok(ms.includes('return _fc_resolve_doc(docname, _MsFail)'));
});
t('unit: parseExecMarker ERR JSON 载荷——取 message（stage 加前缀）；旧文本载荷原样保留', () => {
    assert.deepEqual(parseExecMarker('FC_X_ERR {"message":"boom"}', 'FC_X_JSON', 'FC_X_ERR'),
        { state: 'err', message: 'boom' });
    assert.deepEqual(parseExecMarker('FC_X_ERR {"stage":"bounds","message":"outside"}', 'FC_X_JSON', 'FC_X_ERR'),
        { state: 'err', message: '（bounds）outside' });
    // 旧文本载荷（audit/export 等未迁移家族的尾巴）原样保留
    assert.deepEqual(parseExecMarker('FC_X_ERR 旧式错误', 'FC_X_JSON', 'FC_X_ERR'), { state: 'err', message: ' 旧式错误' });
});
