/**
 * dsh-freecad-plugin —— v3.0.0 安装诊断纯逻辑。
 *
 * diagnoseSetup(facts) 接收**已收集好的环境事实**，只做判定与修复建议，
 * 不探测、不 spawn、不联网——这样 tests/unit.mjs 可以用合成 facts 全覆盖。
 * CLI（scripts/setup-doctor.mjs）只负责探测适配与格式化。
 *
 * 与 fc_health 的分工：fc_health 给运行时能力矩阵（GUI 里跑）；
 * setup:check 给安装前 / CLI 诊断与修复步骤（终端里跑，不依赖 DSH 宿主）。
 *
 * facts 形状（全部字段可选，缺省按「未知」处理）：
 * {
 *   nodeVersion: string,                 // process.version，如 'v24.1.0'
 *   enginesNode: string | null,          // package.json engines.node，如 '>=24.9.0'（Node 基线单一真源）
 *   pkg: { name: string, version: string } | null,
 *   changelogVersion: string | null,     // CHANGELOG.md 顶部 [x.y.z]
 *   paths: {
 *     freecadExe: { found: { path, source } | null },
 *     freecadCmd: { probe: { found: boolean, path?, source?, error? } },
 *     python: { found: string | null },  // 可执行路径；'python' 表示 PATH 回退
 *     pythonVerified: boolean,           // CLI 用 `python --version` 验证过
 *     addonDir: { dir: string | null, legacy: boolean },
 *     exportsDir: { configured: string, exists: boolean },
 *   },
 *   rpc: {
 *     host: string, port: number,
 *     portOpen: boolean,
 *     ping: { ok: boolean, addonVersion?, protocolVersion?, error? } | null,
 *   },
 *   git: { available: boolean, clean: boolean, ahead: number } | null,
 * }
 */

/** engines.node 缺失时的 Node 主版本兜底（与 ci.yml / nightly 的 24 对齐）。 */
export const SETUP_MIN_NODE_MAJOR = 24;

function check(id, state, detail, fix) {
    const c = { id, state, detail };
    if (fix)
        c.fix = fix;
    return c;
}

function nodeMajorOf(v) {
    const m = /^v?(\d+)/.exec(String(v || ''));
    return m ? Number(m[1]) : 0;
}

/**
 * 判定环境事实 → { ok, checks, summary }。
 * ok = 没有任何 fail；warn 不挡 ok（无头通道 / 未 push 等属可选或提醒）。
 */
export function diagnoseSetup(facts = {}) {
    const f = facts && typeof facts === 'object' ? facts : {};
    const paths = f.paths || {};
    const rpc = f.rpc || {};
    const checks = [];

    // 1) Node 版本（基线单一真源 = package.json engines.node；缺省兜底 SETUP_MIN_NODE_MAJOR）
    const enginesNode = typeof f.enginesNode === 'string' && f.enginesNode
        ? f.enginesNode
        : (f.pkg && f.pkg.engines && typeof f.pkg.engines.node === 'string' ? f.pkg.engines.node : '');
    const em = />=\s*v?(\d+)/.exec(enginesNode);
    const minMajor = em ? Number(em[1]) : SETUP_MIN_NODE_MAJOR;
    const major = nodeMajorOf(f.nodeVersion);
    if (major === 0) {
        checks.push(check('node', 'fail', '无法解析 Node 版本（nodeVersion=' + String(f.nodeVersion) + '）',
            '安装 Node.js ' + minMajor + '+ 后重试；CI 基线为 Node 24。'));
    }
    else if (major >= minMajor) {
        checks.push(check('node', 'ok', 'Node ' + f.nodeVersion + '（要求 ≥ ' + minMajor + '）'));
    }
    else {
        checks.push(check('node', 'fail', 'Node ' + f.nodeVersion + ' 低于要求（engines: ' + (enginesNode || '≥ ' + minMajor) + '）',
            '升级 Node.js 到 ' + minMajor + '+（npm ci 也会拒绝低于 engines 的版本）。'));
    }

    // 2) bundle 包识别
    const pkg = f.pkg;
    if (!pkg || typeof pkg.name !== 'string') {
        checks.push(check('bundle', 'fail', '未读到 package.json（pkg 缺失）',
            '确认在 bundle 根目录运行，或 --root 指向 dsh-freecad-plugin 根。'));
    }
    else if (pkg.name !== 'dsh-freecad-plugin') {
        checks.push(check('bundle', 'fail', 'package.json name=' + pkg.name + '，不是 dsh-freecad-plugin',
            '在 dsh-freecad-plugin bundle 根目录运行。'));
    }
    else {
        checks.push(check('bundle', 'ok', 'bundle dsh-freecad-plugin @ ' + String(pkg.version || '?')));
    }

    // 3) 版本一致性（package.json vs CHANGELOG）
    if (pkg && f.changelogVersion) {
        if (f.changelogVersion === pkg.version) {
            checks.push(check('version-consistency', 'ok', 'CHANGELOG 顶部版本与 package.json 一致（' + f.changelogVersion + '）'));
        }
        else {
            checks.push(check('version-consistency', 'warn', 'CHANGELOG 顶部 [' + f.changelogVersion + '] ≠ package.json ' + pkg.version,
                '发布前用 npm run release:check 收口；补 CHANGELOG 条目或改版本号。'));
        }
    }
    else if (pkg) {
        checks.push(check('version-consistency', 'warn', 'CHANGELOG 未解析到版本段',
            'CHANGELOG.md 应有 `## [x.y.z] - 日期` 形式的顶部条目。'));
    }

    // 4) FreeCAD.exe（GUI 通道）
    const exeHit = paths.freecadExe && paths.freecadExe.found;
    if (exeHit) {
        checks.push(check('freecad-exe', 'ok', 'FreeCAD.exe：' + exeHit.path + '（' + exeHit.source + '）'));
    }
    else {
        checks.push(check('freecad-exe', 'fail', '未找到 FreeCAD.exe（配置与安装目录扫描均未命中）',
            '安装 FreeCAD 26.x，或在 DSH 设置 → FreeCAD 直连插件配置卡把 freecadExe 指向 FreeCAD.exe 绝对路径。' +
                'GUI 通道（fc_* 大部分工具）依赖它；仅无头通道可例外。'));
    }

    // 5) freecadcmd（无头通道，可选）
    const cmdProbe = (paths.freecadCmd && paths.freecadCmd.probe) || { found: false };
    if (cmdProbe.found) {
        checks.push(check('freecadcmd', 'ok', 'freecadcmd：' + String(cmdProbe.path) + '（' + String(cmdProbe.source || '?') + '）'));
    }
    else {
        checks.push(check('freecadcmd', 'warn', '未找到 freecadcmd.exe：' + String(cmdProbe.error || '未配置且扫描未命中'),
            '无头通道（fc_headless / e2e-headless / CI）需要它；在配置卡设置 freecadCmdExe，' +
                '或安装带 freecadcmd 的 FreeCAD。仅用 GUI 通道可忽略。'));
    }

    // 6) Python（RPC helper 依赖）
    const py = paths.python && paths.python.found;
    if (py && paths.python.pythonVerified !== false) {
        checks.push(check('python', 'ok', 'Python：' + py + (py === 'python' ? '（PATH 解析，--version 验证通过）' : '')));
    }
    else if (py) {
        checks.push(check('python', 'fail', 'Python：' + py + ' 存在但 `--version` 验证失败',
            '换 Python 3.10+（配置卡 python 字段或 PATH）。RPC daemon / fc_rpc.py 需要能跑起来。'));
    }
    else {
        checks.push(check('python', 'fail', '未找到 Python',
            '安装 Python 3.10+ 并加入 PATH，或在配置卡 python 字段给绝对路径。addon RPC helper（runtime/fc_rpc.py）依赖它。'));
    }

    // 7) FreeCADMCP addon 目录
    const addon = paths.addonDir || {};
    if (addon.dir && !addon.legacy) {
        checks.push(check('addon-dir', 'ok', 'addon 目录：' + addon.dir));
    }
    else if (addon.dir && addon.legacy) {
        checks.push(check('addon-dir', 'warn', 'addon 只命中 legacy 根目录副本：' + addon.dir,
            'FreeCAD 26 只扫描 %APPDATA%\\FreeCAD\\vXX-Y\\Mod；把 FreeCADMCP 复制/安装到版本化配置目录并在 FreeCAD 里启用。'));
    }
    else {
        checks.push(check('addon-dir', 'fail', '未检测到 FreeCADMCP addon 目录',
            '把 addon 装入 %APPDATA%\\FreeCAD\\v26-3\\Mod\\（或 FreeCAD 菜单 Module 安装），并在 FreeCAD 偏好设置里启用。'));
    }

    // 8) RPC（addon XML-RPC）
    const host = String(rpc.host || '127.0.0.1');
    const port = Number(rpc.port) > 0 ? Number(rpc.port) : 9875;
    const addr = host + ':' + String(port);
    if (rpc.portOpen && rpc.ping && rpc.ping.ok) {
        const extra = rpc.ping.addonVersion ? ' · addon ' + rpc.ping.addonVersion : '';
        checks.push(check('rpc', 'ok', 'RPC 可达（' + addr + '）' + extra +
            (rpc.ping.protocolVersion ? ' · protocol ' + rpc.ping.protocolVersion : '')));
    }
    else if (rpc.portOpen) {
        checks.push(check('rpc', 'warn', '端口 ' + addr + ' 打开但 addon 未应答：' + String((rpc.ping && rpc.ping.error) || '无回执'),
            'addon 可能未启用或正在忙；在 FreeCAD 里确认 FreeCADMCP 已启用（auto_start_rpc），或重启 FreeCAD。'));
    }
    else {
        checks.push(check('rpc', 'fail', 'RPC 不可达（' + addr + '）',
            '启动 FreeCAD GUI 并确认 FreeCADMCP addon 的 RPC 服务在监听（auto_start_rpc）；' +
                'DSH 里可用 fc_launch 诊断并拉起。端口/主机改动在配置卡 rpcHost / rpcPort。'));
    }

    // 9) exportsDir
    const ed = paths.exportsDir || {};
    if (ed.configured) {
        if (ed.exists) {
            checks.push(check('exports-dir', 'ok', 'exportsDir：' + ed.configured + '（存在）'));
        }
        else {
            checks.push(check('exports-dir', 'warn', 'exportsDir 配置为 ' + ed.configured + ' 但目录不存在',
                '创建该目录，或在配置卡清空 exportsDir（回退到工具参数 / 当前目录）。导出时会直接失败。'));
        }
    }
    else {
        checks.push(check('exports-dir', 'ok', 'exportsDir 未配置（回退到工具参数或当前目录）'));
    }

    // 10) git（提醒性质，不挡发布判定之外的门禁）
    const g = f.git;
    if (!g || !g.available) {
        checks.push(check('git', 'ok', 'git 不可用，跳过仓库状态检查'));
    }
    else {
        const bits = [];
        if (!g.clean)
            bits.push('工作树有未提交改动');
        if (Number(g.ahead) > 0)
            bits.push('领先 origin ' + Number(g.ahead) + ' 个提交未 push');
        if (bits.length === 0) {
            checks.push(check('git', 'ok', '工作树干净且与 origin 同步'));
        }
        else {
            checks.push(check('git', 'warn', bits.join('；'),
                '提交 / push 后再发布——未入库的改动不在发布物里，也无法回滚。'));
        }
    }

    const summary = {
        ok: !checks.some((c) => c.state === 'fail'),
        total: checks.length,
        okCount: checks.filter((c) => c.state === 'ok').length,
        warnCount: checks.filter((c) => c.state === 'warn').length,
        failCount: checks.filter((c) => c.state === 'fail').length,
        failed: checks.filter((c) => c.state === 'fail').map((c) => c.id),
    };
    return { ok: summary.ok, checks, summary };
}