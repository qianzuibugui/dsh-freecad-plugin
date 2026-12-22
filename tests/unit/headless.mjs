/**
 * lib/headless.js 无头通道断言（纯函数 + 测试接缝，异步）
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

// ── headless.js: v2.9.0 无头通道（纯函数 + 测试接缝，不依赖本机 FreeCAD）──
// 探针实测沉淀的契约：gbk stdout / exit code 不可信 / base64 内嵌（JSON 字面量会被 Python
// 解析期还原破坏）——这里全部变成可失败的断言。
t('headless: parseHeadlessMarker 无标记 → null', () => assert.equal(parseHeadlessMarker('hello\nworld'), null));
t('headless: parseHeadlessMarker 标记解析（含前后噪声行）', () => {
    const m = parseHeadlessMarker('junk\n' + HEADLESS_MARKER + '{"ok":true,"result":{"v":42}}\nmore');
    assert.ok(m !== null);
    assert.equal(m.result.v, 42);
});
t('headless: parseHeadlessMarker 坏 JSON → null；多标记取最后一个；前后空白', () => {
    assert.equal(parseHeadlessMarker(HEADLESS_MARKER + '{bad json'), null);
    assert.equal(parseHeadlessMarker(HEADLESS_MARKER + '{"n":1}\n' + HEADLESS_MARKER + '{"n":2}').n, 2);
    assert.equal(parseHeadlessMarker('  ' + HEADLESS_MARKER + '{"n":3}  ').n, 3);
});
t('headless: buildHeadlessScript harness 要素（reconfigure / 标记 / ensure_ascii / 异常兜底 / 默认 note）', () => {
    const src = buildHeadlessScript('print(1)');
    assert.ok(src.includes('sys.stdout.reconfigure(encoding="utf-8"'), 'reconfigure');
    // v3.1.1：标记经 _line 单变量承载（stdout print + result 文件双通道同内容）
    assert.ok(src.includes('_line = "' + HEADLESS_MARKER + '"'), '标记');
    assert.ok(src.includes('print(_line)'), '标记 print');
    assert.ok(src.includes('ensure_ascii=True'), 'ensure_ascii');
    assert.ok(src.includes('traceback.format_exc'), '异常兜底');
    assert.ok(src.includes('except SystemExit'), 'SystemExit 放行');
    assert.ok(src.includes('脚本跑完但没调 fc_hl_emit'), '默认 note');
});
t('headless: buildHeadlessScript base64 内嵌往返（中文 / 引号 / 换行 / 反斜杠 / 三引号）', () => {
    const tricky = 's = "他说\\"好\\""\np = \'\'\'三引号\'\'\'\npath = "C:\\\\temp\\\\x"\n中文注释 ✓\n';
    const src = buildHeadlessScript(tricky);
    assert.ok(!src.includes('json.loads('), '⚠ 不能用 JSON 字面量（Python 解析期会还原 \\n 破坏编码）');
    const m = src.match(/base64\.b64decode\("([^"]+)"\)/);
    assert.ok(m, 'base64 字面量');
    const back = Buffer.from(m[1], 'base64').toString('utf8');
    assert.equal(back, tricky, 'base64 往返必须逐字节一致');
});
t('headless: freecadCmdCandidates 优先级（config → env → freecadExe 推导 → 扫描）', () => {
    const env = { FC_FREECAD_CMD: 'E:\\cmd.exe', LOCALAPPDATA: undefined, ProgramFiles: undefined, 'ProgramFiles(x86)': undefined };
    const c = freecadCmdCandidates('C:\\cfg.exe', { path: 'C:\\FC\\bin\\freecad.exe' }, env);
    assert.equal(c[0].p, 'C:\\cfg.exe');
    assert.equal(c[0].source, 'config.freecadCmdExe');
    assert.equal(c[1].p, 'E:\\cmd.exe');
    assert.equal(c[1].source, 'FC_FREECAD_CMD');
    assert.equal(c[2].p, path.join('C:\\FC\\bin', 'freecadcmd.exe'));
    assert.equal(c[2].source, 'freecadExe 同目录推导');
});
t('headless: freecadCmdCandidates 安装目录扫描（LOCALAPPDATA\\Programs\\FreeCAD*\\bin）', () => {
    const tmp = mkdtempSync(path.join(os.tmpdir(), 'fc-hl-unit-'));
    try {
        mkdirSync(path.join(tmp, 'Programs', 'FreeCAD 26.3', 'bin'), { recursive: true });
        const c = freecadCmdCandidates('', null, { LOCALAPPDATA: tmp, ProgramFiles: undefined, 'ProgramFiles(x86)': undefined });
        assert.equal(c.length, 1);
        assert.equal(c[0].source, '安装目录扫描');
        assert.ok(c[0].p.endsWith(path.join('FreeCAD 26.3', 'bin', 'freecadcmd.exe')));
    }
    finally {
        rmSync(tmp, { recursive: true, force: true });
    }
});
t('headless: findFreecadCmd 命中缓存 + 重置（existsImpl 假探测）', () => {
    __resetFreecadCmdCache();
    const hit = findFreecadCmd({ configured: 'X:\\fake.exe', existsImpl: (p) => p === 'X:\\fake.exe' });
    assert.ok(hit !== null);
    assert.equal(hit.path, 'X:\\fake.exe');
    assert.equal(hit.source, 'config.freecadCmdExe');
    // 缓存：换了 opts 也返回同一个（只缓存「找到了」）
    const hit2 = findFreecadCmd({ configured: 'Y:\\other.exe', existsImpl: () => true });
    assert.equal(hit2.path, 'X:\\fake.exe');
    __resetFreecadCmdCache();
    const none = findFreecadCmd({ configured: 'Z:\\nope.exe', existsImpl: () => false });
    assert.equal(none, null);
    // 没找到不缓存：existsImpl 改口后下次能探到
    const again = findFreecadCmd({ configured: 'Z:\\nope.exe', existsImpl: () => true });
    assert.ok(again !== null);
    __resetFreecadCmdCache();
});
t('headless: probeFreecadCmd 探测形状（found / path / source / error）', () => {
    __resetFreecadCmdCache();
    const bad = probeFreecadCmd({ configured: 'X:\\fake.exe', existsImpl: () => false });
    assert.equal(bad.found, false);
    assert.ok(bad.error);
    __resetFreecadCmdCache();
    const good = probeFreecadCmd({ configured: 'X:\\fake.exe', existsImpl: (p) => p === 'X:\\fake.exe' });
    assert.equal(good.found, true);
    assert.equal(good.path, 'X:\\fake.exe');
    __resetFreecadCmdCache();
});
ta('headless: headlessRun 假 spawn——标记路径 / 无标记 no_result / 超时 kill（不真跑进程）', async () => {
    __resetFreecadCmdCache();
    const fakeExe = 'X:\\fake-freecadcmd.exe';
    const exists = (p) => p === fakeExe;
    const tmp = mkdtempSync(path.join(os.tmpdir(), 'fc-hl-run-'));
    const { EventEmitter } = await import('node:events');
    // 假 child：EventEmitter 模拟 stdout/stderr/close；stdoutText 在 close 前灌入。
    const fakeSpawn = (stdoutText) => (exe, args, opts) => {
        const captured = { exe, args, opts };
        fakeSpawn.captured = captured;
        const child = new EventEmitter();
        child.stdout = new EventEmitter();
        child.stderr = new EventEmitter();
        child.kill = () => {
            child._killed = true;
        };
        setTimeout(() => {
            child.stdout.emit('data', Buffer.from(stdoutText, 'utf8'));
            child.stdout.emit('end');
            child.stderr.emit('end');
            child.emit('close', 0);
        }, 5);
        return child;
    };
    const runWith = async (spawnImpl, timeoutMs) => {
        const r = await headlessRun({
            userSource: 'print(1)',
            cfgCmd: fakeExe,
            existsImpl: exists,
            spawnImpl,
            tmpImpl: () => tmp,
            timeoutMs: timeoutMs ?? 60000,
        });
        __resetFreecadCmdCache();
        return r;
    };
    // 1) 标记路径：解析结果 + spawn 参数（exe / 脚本路径 / windowsHide）+ 临时脚本跑完即删。
    const r1 = await runWith(fakeSpawn('banner\n' + HEADLESS_MARKER + '{"ok":true,"result":{"v":7}}\n'));
    assert.equal(r1.ok, true);
    assert.equal(r1.result.result.v, 7);
    const cap = fakeSpawn.captured;
    assert.equal(cap.exe, fakeExe);
    assert.equal(cap.args.length, 1);
    assert.ok(cap.args[0].endsWith('.py'));
    assert.equal(cap.opts.windowsHide, true);
    assert.equal(existsSync(cap.args[0]), false, '临时脚本应在作业结束后删除');
    // doc 参数 → freecadcmd 文件参数在前、脚本在后
    const docPath = path.join(tmp, 'probe.FCStd');
    writeFileSync(docPath, 'fake');
    const rDoc = await (async () => {
        let args = null;
        const r = await headlessRun({
            userSource: 'print(1)',
            cfgCmd: fakeExe,
            existsImpl: exists,
            doc: docPath,
            spawnImpl: (exe, a) => {
                args = a;
                const c = fakeSpawn(HEADLESS_MARKER + '{"ok":true}')(exe, a, {});
                return c;
            },
            tmpImpl: () => tmp,
            timeoutMs: 60000,
        });
        __resetFreecadCmdCache();
        return { r, args };
    })();
    assert.equal(rDoc.r.ok, true);
    assert.equal(rDoc.args[0], docPath, 'doc 应为第一个文件参数');
    assert.ok(rDoc.args[1].endsWith('.py'));
    // 2) 无标记 → no_result（exit code 不可信，只给尾部信息）
    const r2 = await runWith(fakeSpawn('FreeCAD banner only\n'));
    assert.equal(r2.ok, false);
    assert.equal(r2.kind, 'no_result');
    assert.ok(String(r2.meta.stdoutTail).includes('banner'));
    // 3) 超时 → kill + timeout 回执（假 child 永不 close；headlessRun 最小 timeout 5s）
    let killedChild = null;
    const r3 = await runWith(() => {
        killedChild = new EventEmitter();
        killedChild.stdout = new EventEmitter();
        killedChild.stderr = new EventEmitter();
        killedChild.kill = () => {
            killedChild._killed = true;
        };
        return killedChild;
    }, 5000);
    assert.equal(r3.ok, false);
    assert.equal(r3.kind, 'timeout');
    assert.equal(killedChild._killed, true);
    rmSync(tmp, { recursive: true, force: true });
});
ta('headless: headlessRun 通道不可用（找不到 freecadcmd → channel 回执 + 修法）', async () => {
    __resetFreecadCmdCache();
    const r = await headlessRun({
        userSource: 'print(1)',
        configured: undefined,
        existsImpl: () => false,
        env: {},
    });
    assert.equal(r.ok, false);
    assert.equal(r.kind, 'channel');
    assert.ok(String(r.hint).includes('freecadCmdExe'));
    __resetFreecadCmdCache();
});

ta('headless v2.11.0 P2: 同一 .FCStd 并发 → 第二个回执带 meta.warning（⚠ 并发写可能覆盖）；跑完解除', async () => {
    const tmp = mkdtempSync(path.join(os.tmpdir(), 'fc-hl-concurrent-'));
    const fakeExe = path.join(tmp, 'freecadcmd.exe');
    writeFileSync(fakeExe, 'fake');
    const exists = (p) => p === fakeExe;
    const docPath = path.join(tmp, 'same.FCStd');
    writeFileSync(docPath, 'fake');
    const { EventEmitter } = await import('node:events');
    const children = [];
    const spawnImpl = () => {
        const c = new EventEmitter();
        c.stdout = new EventEmitter();
        c.stderr = new EventEmitter();
        c.kill = () => { c._killed = true; };
        children.push(c);
        return c;
    };
    try {
        __resetFreecadCmdCache();
        const p1 = headlessRun({ userSource: 'print(1)', cfgCmd: fakeExe, existsImpl: exists, doc: docPath, spawnImpl, tmpImpl: () => tmp, timeoutMs: 30000 });
        // 等 p1 真正 spawn 出 child（temp 脚本写完后同步 spawn）
        await new Promise((r) => setTimeout(r, 30));
        __resetFreecadCmdCache();
        const p2 = headlessRun({ userSource: 'print(2)', cfgCmd: fakeExe, existsImpl: exists, doc: docPath.toUpperCase(), spawnImpl, tmpImpl: () => tmp, timeoutMs: 30000 });
        await new Promise((r) => setTimeout(r, 30));
        assert.equal(children.length, 2, '两次调用都应 spawn');
        const done = (c) => {
            c.stdout.emit('data', Buffer.from(HEADLESS_MARKER + '{"ok":true}', 'utf8'));
            c.stdout.emit('end');
            c.stderr.emit('end');
            c.emit('close', 0);
        };
        children.forEach(done);
        const [r1, r2] = await Promise.all([p1, p2]);
        assert.equal(r1.ok, true);
        assert.equal(r2.ok, true);
        assert.ok(!r1.meta.warning, '先启动的作业不应带 warning');
        assert.ok(String(r2.meta.warning).includes('并发写可能互相覆盖'), 'warning=' + String(r2.meta.warning));
        // 都跑完后计数归零：下一次同文档不再 warning
        __resetFreecadCmdCache();
        const p3 = headlessRun({ userSource: 'print(3)', cfgCmd: fakeExe, existsImpl: exists, doc: docPath, spawnImpl, tmpImpl: () => tmp, timeoutMs: 30000 });
        await new Promise((r) => setTimeout(r, 30));
        done(children[2]);
        const r3 = await p3;
        assert.equal(r3.ok, true);
        assert.ok(!r3.meta.warning, '释放后不应再 warning: ' + String(r3.meta.warning));
    }
    finally {
        __resetFreecadCmdCache();
        rmSync(tmp, { recursive: true, force: true });
    }
});

ta('headless v3.1.1: stdout 无标记但 result 文件在 → ok:true 恢复 + warning（双通道回归）', async () => {
    __resetFreecadCmdCache();
    const fakeExe = 'X:\\fake-freecadcmd.exe';
    const exists = (p) => p === fakeExe;
    const tmp = mkdtempSync(path.join(os.tmpdir(), 'fc-hl-recover-'));
    const { EventEmitter } = await import('node:events');
    try {
        const fakeSpawn = (exe, args) => {
            const scriptPath = String(args[args.length - 1]);
            const child = new EventEmitter();
            child.stdout = new EventEmitter();
            child.stderr = new EventEmitter();
            child.kill = () => {};
            setTimeout(() => {
                // 模拟 v3.1.1 实测缺陷：stdout 只有 OCCT 噪声、标记丢失；harness 双通道已落 result 文件。
                writeFileSync(scriptPath + '.result.json', HEADLESS_MARKER + '{"ok": true, "recovered": true}', 'utf8');
                child.stdout.emit('data', Buffer.from('OCCT ****** Transferring Shape ******\n', 'utf8'));
                child.stdout.emit('end');
                child.stderr.emit('end');
                child.emit('close', 0);
            }, 5);
            return child;
        };
        const r = await headlessRun({
            userSource: 'print(1)',
            cfgCmd: fakeExe,
            existsImpl: exists,
            spawnImpl: fakeSpawn,
            tmpImpl: () => tmp,
            timeoutMs: 60000,
        });
        __resetFreecadCmdCache();
        assert.equal(r.ok, true, JSON.stringify(r).slice(0, 200));
        assert.equal(r.result.recovered, true);
        assert.ok(String(r.meta.warning || '').includes('result 文件恢复'), String(r.meta.warning));
        assert.equal(existsSync(path.join(tmp, 'fc-hl-x.result.json')), false, 'result 文件应在作业结束后删除');
    }
    finally {
        rmSync(tmp, { recursive: true, force: true });
    }
});
t('headless v3.1.1: harness 双通道——fc_hl_emit 把标记同内容写 result 文件', () => {
    const src = buildHeadlessScript('print(1)');
    assert.ok(src.includes('.result.json'), 'result 文件路径');
    assert.ok(src.includes('open(_FC_RESULT, "w"'), 'result 文件写入');
    assert.ok(src.includes('_line = "' + HEADLESS_MARKER + '"'), '标记与 result 文件同内容');
});
