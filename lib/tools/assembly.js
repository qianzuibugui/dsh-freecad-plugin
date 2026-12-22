/**
 * dsh-freecad-plugin —— 工具族：原生装配 Assembly（assembly）。
 *
 * v2.11.0 拆单体：从 lib/tool-specs.js 抽出；createToolSpecs 只负责组装。
 */
import { NL, T, HOST_MAX, DO_RPC_TIMEOUT, EXPORT_RPC_TIMEOUT, FEM_RPC_TIMEOUT, SEE_RPC_TIMEOUT, RELOAD_RPC_TIMEOUT, MEASURE_DEFAULT_TIMEOUT_S } from './_constants.js';
import { asRecord, invalidArgs, stillRunningResult, toAttachment, parseProps, parseJsonList, resolveExecTimeout, resolveMeasureTimeout, BOARD_PRESETS, enclosureVerdict, pick, capText, ANY_SCHEMA, renderOne } from './_shared.js';
import { formatExecResult, formatJob, formatTaskRecord, formatComment, commentErrorText, fmtSketchConstraint, fmtSketchGeometry, formatSketchStatus, fmtSheetCell, formatSpreadsheetStatus, formatSpreadsheetBind, formatPartDesignStatus, formatExportResult, formatMeasureResult, formatAssemblyInfo, formatEnclosure } from './_format.js';
import { ok, fail } from '../receipt.js';
import { rpcFailCode } from '../envelope.js';
import { assemblyScript } from '../scripts/assembly.js';

export function registerAssembly(reg, env) {
    const { ctx, cfg, rpc, runHeadless, host, port, pythonCfg, exportsDirCfg, freecadExeCfg, freecadCmdCfg, headlessImpl, rpcImpl, downHint, lastSeeHashes } = env;

    // ─────────────────────────── 33) fc_assembly ───────────────────────────
    reg('fc-assembly', {
        name: 'fc_assembly',
        description: "【原生装配 Assembly】action: create | add_part | ground | add_joint | solve | status | drive | release | suppress | delete | explode | resume。显式 JCS；solve 返回码；drive 支持 Revolute / Slider。失败自动事务回滚；dry_run 预检；timeout 秒。详见 references/assembly.md。",
        parameters: {
            action: { type: 'string', description: 'create | add_part | ground | add_joint | solve | status | drive | release | suppress | delete | explode | resume' },
            doc_name: { type: 'string', description: '文档名（默认活动文档）' },
            assembly: { type: 'string', description: '装配对象名（默认：文档里唯一的 Assembly::AssemblyObject；create 时=新建名字，默认 Assembly）' },
            joints: { type: 'string', description: 'create：JointGroup 名字（默认 Joints）' },
            source: { type: 'string', description: 'add_part：要加进装配的已有对象名' },
            part: { type: 'string', description: 'add_part + link=true：新建链接名（默认 Link_<source>）' },
            link: { type: 'boolean', description: 'add_part：true = 建 App::Link 引用（可多实例）；默认 false = 把 source 移入装配' },
            placement: { type: 'json', description: 'add_part：{"position":[x,y,z],"axis":[x,y,z],"angle":deg}（可选，设组件 Placement）' },
            joint: { type: 'string', description: 'add_joint：新关节名；ground：Ground 对象名（默认 Ground_<part>）；drive / release / suppress / delete：目标关节名' },
            type: { type: 'string', description: 'add_joint：Fixed | Revolute | Cylindrical | Slider | Ball | Distance | Parallel | Perpendicular | Angle' },
            part1: { type: 'string', description: 'add_joint：第一个零件对象名（Reference1）；ground：要固定的零件对象名' },
            part2: { type: 'string', description: 'add_joint：第二个零件对象名（Reference2）' },
            ref1: { type: 'string', description: 'add_joint：Reference1 的子元素名，如 "Face6" 或 "Face6,Vertex7"（默认 Face1）' },
            ref2: { type: 'string', description: 'add_joint：Reference2 的子元素名（默认 Face1）' },
            point1: { type: 'json', description: 'add_joint：JCS1 原点 [x,y,z]（part1 局部坐标，默认 [0,0,0]）' },
            point2: { type: 'json', description: 'add_joint：JCS2 原点 [x,y,z]（part2 局部坐标，默认 [0,0,0]）' },
            axis1: { type: 'json', description: 'add_joint：JCS1 的 Z 轴方向 [x,y,z]（局部，默认 [0,0,1]；转轴 / 滑动轴）' },
            axis2: { type: 'json', description: 'add_joint：JCS2 的 Z 轴方向 [x,y,z]（局部，默认 [0,0,1]）' },
            x_axis1: { type: 'json', description: 'add_joint：JCS1 的 X 方向 [x,y,z]（定 roll，Fixed 用）' },
            x_axis2: { type: 'json', description: 'add_joint：JCS2 的 X 方向 [x,y,z]（定 roll，Fixed 用）' },
            value: { type: 'number', description: 'add_joint：Distance(mm)/Angle(deg) 的值；drive：目标值（Revolute=deg / Slider=mm）' },
            suppressed: { type: 'boolean', description: 'add_joint / suppress：是否抑制该关节' },
            moves: { type: 'json', description: 'explode：[{"part":"Crank","offset":[0,0,20]}, ...]' },
            dry_run: { type: 'boolean', description: 'true = 在临时文档副本上执行并回滚（原文档不动）' },
            timeout: { type: 'number', description: 'GUI 线程超时（秒），默认 300，上限 1800' },
        },
        output: { schema: ANY_SCHEMA, render: renderOne },
        isConcurrencySafe: () => false,
        timeoutMs: T.assembly,
        async execute(args) {
            const action = String(args.action ?? 'status').toLowerCase();
            const okActions = ['create', 'add_part', 'ground', 'add_joint', 'solve', 'status', 'drive', 'release', 'suppress', 'delete', 'explode', 'resume'];
            if (!okActions.includes(action))
                return invalidArgs('不认识的 action: ' + action + '（create | add_part | ground | add_joint | solve | status | drive | release | suppress | delete | explode | resume）');
            const jointTypes = ['Fixed', 'Revolute', 'Cylindrical', 'Slider', 'Ball', 'Distance', 'Parallel', 'Perpendicular', 'Angle'];
            if (action === 'add_part' && !args.source)
                return invalidArgs('add_part 需要 source（要加进装配的已有对象名）。');
            if (action === 'ground' && !args.part1)
                return invalidArgs('ground 需要 part1（要固定的零件对象名）。');
            if (action === 'add_joint') {
                if (!args.joint)
                    return invalidArgs('add_joint 需要 joint（新关节名）。');
                if (!args.type)
                    return invalidArgs('add_joint 需要 type（' + jointTypes.join(' | ') + '）。');
                if (!jointTypes.includes(String(args.type)))
                    return invalidArgs('不支持的关节类型: ' + String(args.type) + '（支持 ' + jointTypes.join(' | ') + '；Gears/Belt/RackPinion/Screw 用 fc_rt_do 兜底）');
                if (!args.part1 || !args.part2)
                    return invalidArgs('add_joint 需要 part1 和 part2（零件对象名）。');
                if (args.value !== undefined && args.value !== null && !['Distance', 'Angle'].includes(String(args.type)))
                    return invalidArgs('关节类型 ' + String(args.type) + ' 不接受 value（只有 Distance / Angle 用）。');
            }
            if (['drive', 'release', 'suppress', 'delete'].includes(action) && !args.joint)
                return invalidArgs(action + ' 需要 joint（关节对象名）。');
            if (action === 'drive' && (args.value === undefined || args.value === null || !Number.isFinite(Number(args.value))))
                return invalidArgs('drive 需要 value（数字：Revolute 角度 deg / Slider 距离 mm）。');
            if (action === 'explode' && (args.moves === undefined || args.moves === null))
                return invalidArgs('explode 需要 moves：JSON 数组 [{"part":"Crank","offset":[0,0,20]}]。');
            // json 参数既可能是数组 / 对象，也可能是 JSON 字符串——两种都接。
            const jsonVal = (raw, label) => {
                if (raw === undefined || raw === null)
                    return { value: null };
                let v = raw;
                if (typeof v === 'string') {
                    try {
                        v = JSON.parse(v);
                    }
                    catch (e) {
                        return { err: '✗ ' + label + ' 不是合法 JSON：' + (e instanceof Error ? e.message : String(e)) };
                    }
                }
                return { value: v };
            };
            const isVec3 = (v) => Array.isArray(v) && v.length === 3 && v.every((n) => typeof n === 'number' && Number.isFinite(n));
            const vecs = {};
            for (const k of ['point1', 'point2', 'axis1', 'axis2', 'x_axis1', 'x_axis2']) {
                const rv = jsonVal(args[k], k);
                if (rv.err)
                    return invalidArgs(rv.err);
                if (rv.value !== null && !isVec3(rv.value))
                    return invalidArgs(k + ' 需要 [x, y, z] 三个数。');
                vecs[k] = rv.value;
            }
            const pl = jsonVal(args.placement, 'placement');
            if (pl.err)
                return invalidArgs(pl.err);
            if (pl.value !== null && (typeof pl.value !== 'object' || Array.isArray(pl.value)))
                return invalidArgs('placement 需要对象：{"position":[x,y,z],"axis":[x,y,z],"angle":deg}');
            const mv = jsonVal(args.moves, 'moves');
            if (mv.err)
                return invalidArgs(mv.err);
            if (mv.value !== null && !Array.isArray(mv.value))
                return invalidArgs('moves 必须是 JSON 数组：[{"part":"Crank","offset":[0,0,20]}]');
            const tm = resolveMeasureTimeout(args.timeout);
            if (tm.error)
                return invalidArgs(tm.error);
            const py = assemblyScript({
                action,
                docName: args.doc_name ? String(args.doc_name) : null,
                assemblyName: args.assembly ? String(args.assembly) : null,
                jointsName: args.joints ? String(args.joints) : null,
                source: args.source ? String(args.source) : null,
                partName: args.part ? String(args.part) : null,
                link: args.link === true,
                placement: pl.value,
                jointName: args.joint ? String(args.joint) : null,
                jointType: args.type ? String(args.type) : null,
                part1: args.part1 ? String(args.part1) : null,
                part2: args.part2 ? String(args.part2) : null,
                ref1: args.ref1 !== undefined && args.ref1 !== null ? args.ref1 : null,
                ref2: args.ref2 !== undefined && args.ref2 !== null ? args.ref2 : null,
                point1: vecs.point1,
                point2: vecs.point2,
                axis1: vecs.axis1,
                axis2: vecs.axis2,
                xaxis1: vecs.x_axis1,
                xaxis2: vecs.x_axis2,
                value: args.value !== undefined && args.value !== null ? Number(args.value) : null,
                suppressed: typeof args.suppressed === 'boolean' ? args.suppressed : null,
                moves: mv.value,
                dryRun: args.dry_run === true,
            });
            const r = await rpc('execute_code', [py, tm.seconds, false], tm.rpcMs);
            if (!r.ok)
                return fail(rpcFailCode(r), '✗ fc_assembly 调用失败：' + String(r.error) + NL + '修法: ' + downHint());
            const res = asRecord(r.result);
            const still = stillRunningResult('fc_assembly', res);
            if (still)
                return still;
            const fullText = String(res.message ?? '') + NL + String(res.output ?? '') + NL + String(res.error ?? '');
            const jIdx = fullText.indexOf('FC_ASSEMBLY_JSON');
            if (jIdx >= 0) {
                let info;
                try {
                    info = asRecord(JSON.parse(fullText.slice(jIdx + 'FC_ASSEMBLY_JSON'.length).split(NL)[0]));
                }
                catch (e) {
                    return fail('RECEIPT_PARSE_FAILED', '✗ fc_assembly 回执解析失败：' + (e instanceof Error ? e.message : String(e)));
                }
                const text = formatAssemblyInfo(info);
                if (info.solve !== undefined && info.solve !== null && Number(info.solve) !== 0)
                    return fail('ASSEMBLY_SOLVE_FAILED', text, { result: info, details: { solve: Number(info.solve) } });
                if (info.drive_mismatch === true)
                    return fail('ASSEMBLY_DRIVE_FAILED', text, { result: info });
                return ok('OK', text, { result: info });
            }
            const eIdx = fullText.indexOf('FC_ASSEMBLY_ERR');
            if (eIdx >= 0)
                return fail('ASSEMBLY_FAILED', '✗ ' + fullText.slice(eIdx + 'FC_ASSEMBLY_ERR'.length).split(NL)[0]);
            return fail('NO_RECEIPT', '✗ fc_assembly 没有产出回执（exec 可能报错）：' + String(res.error ?? fullText).slice(0, 600));
        },
    });
}
