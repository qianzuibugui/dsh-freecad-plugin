/**
 * dsh-freecad-plugin —— 工具族：外壳生成（enclosure）。
 *
 * v2.11.0 拆单体：从 lib/tool-specs.js 抽出；createToolSpecs 只负责组装。
 */
import { NL, T, HOST_MAX, DO_RPC_TIMEOUT, EXPORT_RPC_TIMEOUT, FEM_RPC_TIMEOUT, SEE_RPC_TIMEOUT, RELOAD_RPC_TIMEOUT, MEASURE_DEFAULT_TIMEOUT_S } from './_constants.js';
import { asRecord, invalidArgs, stillRunningResult, toAttachment, parseProps, parseJsonList, resolveExecTimeout, resolveMeasureTimeout, BOARD_PRESETS, enclosureVerdict, pick, capText, ANY_SCHEMA, renderOne } from './_shared.js';
import { formatExecResult, formatJob, formatTaskRecord, formatComment, commentErrorText, fmtSketchConstraint, fmtSketchGeometry, formatSketchStatus, fmtSheetCell, formatSpreadsheetStatus, formatSpreadsheetBind, formatPartDesignStatus, formatExportResult, formatMeasureResult, formatAssemblyInfo, formatEnclosure } from './_format.js';
import { ok, fail } from '../receipt.js';
import { rpcFailCode } from '../envelope.js';
import { validateEnclosureArgs } from '../enclosure-args.js';
import { enclosureScript } from '../scripts/enclosure.js';

export function registerEnclosure(reg, env) {
    const { ctx, cfg, rpc, runHeadless, host, port, pythonCfg, exportsDirCfg, freecadExeCfg, freecadCmdCfg, headlessImpl, rpcImpl, downHint, lastSeeHashes } = env;

    // ─────────────────────────── 34) fc_enclosure ───────────────────────────
    reg('fc-enclosure', {
        name: 'fc_enclosure',
        description: "【外壳生成 · 契约 op】板子尺寸（board 预设 rpi4b / rpi5 / zero2w 或 board_w/h + mount_pitch_x/y + ports）→ 自动出盒 + 卡扣。五关判据 fit / holes / snap / audit / mesh；closure=snap | press；z 带避让；独立开窗 / 造型 / 指槽。全过 ENCLOSURE_PASS。dry_run 预检；timeout 秒。详见 references/enclosure.md。",
        parameters: {
            board: { type: 'string', description: '板子预设名（rpi4b / rpi5 / zero2w）；展开尺寸 / 孔距 / 接口 / cav_z（显式参数优先）' },
            board_w: { type: 'number', description: '板宽 mm' },
            board_h: { type: 'number', description: '板高 mm' },
            board_t: { type: 'number', description: '板厚 mm（默认 1.5）' },
            mount_pitch_x: { type: 'number', description: '安装孔 X 间距 mm（rpi4b/rpi5=58）' },
            mount_pitch_y: { type: 'number', description: '安装孔 Y 间距 mm（rpi4b/rpi5=49，zero2w=23）' },
            mount_inset: { type: 'number', description: '孔距板边 mm（默认 3.5）' },
            mount_dia: { type: 'number', description: '板孔径 mm（默认 2.75，M2.5）' },
            ports: { type: 'json', description: '接口布局 {"front":[["usbc",11.2],["hdmi",25.8]],"right":[["eth",10.2],["usb_stack",29.05]]}；位置 = 板局部坐标（front=y=0 长边，right=x=板宽 短边）；类型见 PORT_SIZES（usb_stack = 单个 USB-A 叠层，mini_hdmi = mini HDMI，micro_usb = micro USB）' },
            wall: { type: 'number', description: '壁厚 mm（默认 2.4）' },
            floor: { type: 'number', description: '底厚 mm（默认 2.4）' },
            clearance: { type: 'number', description: '板每边间隙 mm（默认 0.5）' },
            standoff_h: { type: 'number', description: '铜柱高 mm（默认 5）' },
            standoff_od: { type: 'number', description: '铜柱外径 mm（默认 6）' },
            pilot_dia: { type: 'number', description: 'M2.5 自攻底孔 mm（默认 2.2）' },
            cav_z: { type: 'number', description: '内腔高 mm（默认 16；rpi4b/rpi5 预设给 27，zero2w 预设给 16）' },
            closure: { type: 'string', description: 'snap | press（默认 snap）' },
            snap_gap: { type: 'number', description: '卡臂-壁间隙 mm（默认 0.8）' },
            snap_hook: { type: 'number', description: '卡钩外凸 mm（默认 2.0）' },
            snap_lip: { type: 'number', description: 'undercut 卡肩凸入 mm（默认 0.5）' },
            snap_lead_in: { type: 'number', description: 'lead-in 斜坡 mm（默认 1.0，45°）' },
            corner_radius: { type: 'number', description: '外壳外竖边圆角 R mm（默认 2.4；自动限制 ≤ wall，0 = 不圆角）' },
            seam_chamfer: { type: 'number', description: '接缝两侧倒角 mm（底盒顶边 + 顶盖底边，默认 0.5，45°）' },
            port_clearance: { type: 'number', description: '接口孔底额外余量 mm（默认 0.4；孔宽/顶边已由 PORT_SIZES 含名义余量）' },
            port_fillet: { type: 'number', description: '接口孔四角圆角 R mm（默认 0.8；0 = 直角）' },
            port_chamfer: { type: 'number', description: '接口外口 45° 倒角 mm（默认 0.4；0 = 不倒角）' },
            snap_sides: { type: 'string', description: '卡扣边：auto（默认，选端口最少的对边）或 front/back/left/right 逗号列表（如 left,right）' },
            finger_notch: { type: 'boolean', description: '是否在无卡扣边做指槽/撬口（默认 true）' },
            notch_width: { type: 'number', description: '指槽宽 mm（默认 8.0）' },
            notch_height: { type: 'number', description: '指槽高 mm（默认 1.2，跨接缝上下各一半）' },
            doc_name: { type: 'string', description: '文档名（默认活动文档）' },
            dry_run: { type: 'boolean', description: 'true = 预检：临时副本执行并回滚（不写入文档）' },
            timeout: { type: 'number', description: 'GUI 线程超时（秒），默认 300，上限 1800；大外壳调大' },
        },
        output: { schema: ANY_SCHEMA, render: renderOne },
        isConcurrencySafe: () => false,
        timeoutMs: T.do,
        async execute(args) {
            const closure = String(args.closure ?? 'snap').toLowerCase();
            if (!['snap', 'press'].includes(closure))
                return invalidArgs('不认识的 closure: ' + closure + '（snap | press）');
            const boardName = args.board ? String(args.board) : '';
            const preset = boardName ? BOARD_PRESETS[boardName.toLowerCase()] : null;
            if (boardName && !preset)
                return invalidArgs('不认识的 board 预设: ' + boardName + '（支持: ' + Object.keys(BOARD_PRESETS).join(', ') +
                    '；或直接给 board_w/h + mount_pitch_x/y）');
            const tm = resolveExecTimeout(args.timeout);
            if (tm.error)
                return invalidArgs(tm.error);
            const v = validateEnclosureArgs(args, preset);
            if (v.error)
                return invalidArgs(v.error);
            const py = enclosureScript({
                ...v.value,
                docName: args.doc_name ? String(args.doc_name) : null,
                dryRun: args.dry_run === true,
            });
            const r = await rpc('execute_code', [py, tm.seconds, false], tm.rpcMs);
            if (!r.ok)
                return fail(rpcFailCode(r), '✗ fc_enclosure 调用失败：' + String(r.error) + NL + '修法: ' + downHint());
            const res = asRecord(r.result);
            const still = stillRunningResult('fc_enclosure', res);
            if (still)
                return still;
            const fullText = String(res.message ?? '') + NL + String(res.output ?? '') + NL + String(res.error ?? '');
            const jIdx = fullText.indexOf('FC_ENCLOSURE_JSON');
            if (jIdx >= 0) {
                let info;
                try {
                    info = asRecord(JSON.parse(fullText.slice(jIdx + 'FC_ENCLOSURE_JSON'.length).split(NL)[0]));
                }
                catch (e) {
                    return fail('RECEIPT_PARSE_FAILED', '✗ fc_enclosure 回执解析失败：' + (e instanceof Error ? e.message : String(e)));
                }
                const text = formatEnclosure(info);
                const verdict = enclosureVerdict(info);
                return verdict.ok ? ok(verdict.code, text, { result: info }) : fail(verdict.code, text, { result: info });
            }
            const eIdx = fullText.indexOf('FC_ENCLOSURE_ERR');
            if (eIdx >= 0)
                return fail('ENCLOSURE_FAILED', '✗ ' + fullText.slice(eIdx + 'FC_ENCLOSURE_ERR'.length).split(NL)[0]);
            return fail('NO_RECEIPT', '✗ fc_enclosure 没有产出回执（exec 可能报错）：' + String(res.error ?? fullText).slice(0, 600));
        },
    });
}
