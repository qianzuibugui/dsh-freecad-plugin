/**
 * lib/skill.js frontmatter 解析器断言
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

// ── skill.js: parseSkillFrontmatter ──
t('skill: 解析 name/description/body', () => {
    const { meta, body } = parseSkillFrontmatter('---\nname: foo-bar\ndescription: hello\n---\nBODY');
    assert.equal(meta.name, 'foo-bar');
    assert.equal(meta.description, 'hello');
    assert.equal(body, 'BODY');
});
t('skill: 去引号', () => {
    const { meta } = parseSkillFrontmatter('---\nname: "foo"\n---\nx');
    assert.equal(meta.name, 'foo');
});
t('skill: 缩进续行合并', () => {
    const { meta } = parseSkillFrontmatter('---\ndesc: line1\n  line2\n---\nx');
    assert.equal(meta.desc, 'line1 line2');
});
t('skill: 无 frontmatter → 空 meta', () => {
    const { meta, body } = parseSkillFrontmatter('just text');
    assert.deepEqual(meta, {});
    assert.equal(body, 'just text');
});
t('skill: 真实 SKILL.md frontmatter 合法', () => {
    const raw = readFileSync(path.join(here, '..', 'skills', 'freecad-modeling', 'SKILL.md'), 'utf8');
    const { meta } = parseSkillFrontmatter(raw);
    assert.equal(meta.name, 'freecad-modeling');
    assert.ok(meta.description && meta.description.length > 0);
});
t('skill: readBundledSkill 每次读盘——改文件后立刻读到新内容（不缓存旧正文）', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'fc-skill-'));
    const file = path.join(dir, 'SKILL.md');
    try {
        writeFileSync(file, '---\nname: fresh-skill\ndescription: v1\n---\nBODY v1');
        const a = readBundledSkill(file);
        assert.equal(a.description, 'v1');
        assert.equal(a.content, 'BODY v1');
        writeFileSync(file, '---\nname: fresh-skill\ndescription: v2\n---\nBODY v2');
        const b = readBundledSkill(file);
        assert.equal(b.description, 'v2', '改文件后应读到新 description');
        assert.equal(b.content, 'BODY v2', '改文件后应读到新正文');
        assert.equal(readBundledSkill(path.join(dir, 'missing.md')), null, '缺失文件 → null');
    }
    finally {
        rmSync(dir, { recursive: true, force: true });
    }
});
