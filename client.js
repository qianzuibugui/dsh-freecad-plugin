/**
 * dsh-freecad-plugin —— Client 侧设置页（v2.12.0）。
 *
 * 注册在 Plugins 页的 `plugins.row.config` 槽（key = `<包名>#<row id>`），
 * 通过官方 `configForms` 服务读取 / 写入本插件 Host 行的 volatile 配置字段：
 * freecadExe / freecadCmdExe / python / exportsDir / rpcHost / rpcPort。
 *
 * 字段在 lib/config.js 里声明为 `.volatile()`，Host 侧 env getter 每次调用现读，
 * 所以这里保存后下一次 fc_* 工具调用立即生效，无需重启插件。
 */
window.__ModuleLoader__.load({
  id: 'dsh-freecad-plugin',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const NS = 'dsh-freecad-plugin';
    const ENTRY_ID = 'dsh-freecad-plugin';

    const zh = {
      'settings.title': 'FreeCAD 连接与路径',
      'settings.description': '保存后立即对下一次 fc_* 工具调用生效（无需重启）。留空的路径字段表示自动探测。',
      'settings.loading': '正在加载配置…',
      'settings.unavailable': '当前部署没有暴露此插件的配置（需要 DSH 的 settings / configForms 服务）。',
      'settings.readonly': '当前配置只读：有更高优先级的配置层覆盖了这些字段。',
      'settings.save': '保存',
      'settings.saving': '保存中…',
      'settings.discard': '放弃修改',
      'settings.reset': '恢复默认',
      'settings.overridden': '已覆盖',
      'settings.invalid': '值无效',
      'settings.failed': '保存未生效：Host 拒绝了写入，草稿已保留，请检查后重试。',
      'field.freecadExe.label': 'FreeCAD.exe 路径',
      'field.freecadExe.hint': '可选：FreeCAD.exe 绝对路径；留空自动扫描安装目录',
      'field.freecadCmdExe.label': 'freecadcmd.exe 路径',
      'field.freecadCmdExe.hint': '可选：无头通道用的 freecadcmd.exe；留空自动探测',
      'field.python.label': 'Python 路径',
      'field.python.hint': '可选：运行 RPC daemon 的 Python；留空自动探测',
      'field.exportsDir.label': '导出目录',
      'field.exportsDir.hint': '可选：导出 / 交付包默认输出目录；留空由工具参数或当前目录决定',
      'field.rpcHost.label': 'RPC 主机',
      'field.rpcHost.hint': 'FreeCADMCP addon 监听地址，默认 127.0.0.1',
      'field.rpcPort.label': 'RPC 端口',
      'field.rpcPort.hint': 'FreeCADMCP addon XML-RPC 端口（1–65535），默认 9875',
    };
    const en = {
      'settings.title': 'FreeCAD connection and paths',
      'settings.description': 'Saved values apply to the next fc_* call immediately, without restarting the plugin. Leave a path empty to auto-detect.',
      'settings.loading': 'Loading configuration…',
      'settings.unavailable': 'This deployment does not expose the plugin configuration (the DSH settings / configForms services are required).',
      'settings.readonly': 'Configuration is read-only: a higher-priority configuration layer overrides these fields.',
      'settings.save': 'Save',
      'settings.saving': 'Saving…',
      'settings.discard': 'Discard',
      'settings.reset': 'Reset to default',
      'settings.overridden': 'overridden',
      'settings.invalid': 'Invalid value',
      'settings.failed': 'The save did not take effect: the Host rejected the write. Your draft is kept; check the values and try again.',
      'field.freecadExe.label': 'FreeCAD.exe path',
      'field.freecadExe.hint': 'Optional: absolute path to FreeCAD.exe; empty = scan install directories',
      'field.freecadCmdExe.label': 'freecadcmd.exe path',
      'field.freecadCmdExe.hint': 'Optional: freecadcmd.exe for the headless channel; empty = auto-detect',
      'field.python.label': 'Python path',
      'field.python.hint': 'Optional: Python used to run the RPC daemon; empty = auto-detect',
      'field.exportsDir.label': 'Export directory',
      'field.exportsDir.hint': 'Optional: default output directory for exports and delivery bundles; empty = tool argument or current directory',
      'field.rpcHost.label': 'RPC host',
      'field.rpcHost.hint': 'FreeCADMCP addon listen address, default 127.0.0.1',
      'field.rpcPort.label': 'RPC port',
      'field.rpcPort.hint': 'FreeCADMCP addon XML-RPC port (1–65535), default 9875',
    };

    const FIELDS = [
      { key: 'freecadExe' },
      { key: 'freecadCmdExe' },
      { key: 'python' },
      { key: 'exportsDir' },
      { key: 'rpcHost' },
      { key: 'rpcPort', parse: (text) => {
          if (!/^\d+$/.test(text)) return undefined;
          const n = Number(text);
          return Number.isInteger(n) && n >= 1 && n <= 65535 ? { kind: 'set', value: n } : undefined;
      } },
    ];
    const SPECS = new Map(FIELDS.map((f) => [f.key, {
      ...f,
      format: (v) => typeof v === 'number' && Number.isFinite(v) ? String(v) : typeof v === 'string' ? v : '',
      parse: f.parse ?? ((text) => ({ kind: 'set', value: text })),
    }]));

    function createController(scope) {
      const listeners = new Set();
      const staged = new Map();
      let saving = false;
      let failed = false;
      let snapshot = build();

      function sectionValue(field) {
        const s = scope.getSnapshot();
        return s && s.value && typeof s.value === 'object' ? s.value[field] : undefined;
      }
      function baseValue(field) {
        const s = scope.getSnapshot();
        return s && s.base && typeof s.base === 'object' ? s.base[field] : undefined;
      }
      function stored(field) {
        const s = scope.getSnapshot();
        const user = s && s.user && typeof s.user === 'object' ? s.user : undefined;
        return user !== undefined && Object.prototype.hasOwnProperty.call(user, field);
      }
      function plan() {
        const out = [];
        for (const [field, st] of staged) {
          const spec = SPECS.get(field);
          if (st.clear) {
            if (stored(field)) out.push({ field, run: () => scope.unset(field) });
            continue;
          }
          if (st.text === spec.format(sectionValue(field))) continue;
          const write = spec.parse(st.text);
          if (write === undefined) out.push({ field, run: undefined });
          else if (write.kind === 'clear') out.push({ field, run: () => scope.unset(field) });
          else out.push({ field, run: () => scope.set(field, write.value) });
        }
        return out;
      }
      function fieldState(field) {
        const spec = SPECS.get(field);
        const st = staged.get(field);
        if (st === undefined) {
          return { text: spec.format(sectionValue(field)), overridden: stored(field), invalid: false };
        }
        if (st.clear) {
          return { text: spec.format(baseValue(field)), overridden: false, invalid: false };
        }
        const write = spec.parse(st.text);
        return { text: st.text, overridden: write !== undefined && write.kind === 'set', invalid: write === undefined };
      }
      function build() {
        const s = scope.getSnapshot();
        const p = plan();
        const fields = {};
        for (const f of FIELDS) fields[f.key] = fieldState(f.key);
        return {
          available: s.status !== 'loading',
          exposed: s.status === 'ready',
          writable: s.writable === true,
          dirty: p.length > 0,
          invalid: p.some((item) => item.run === undefined),
          saving,
          failed,
          fields,
        };
      }
      function publish() {
        snapshot = build();
        for (const l of listeners) l();
      }
      scope.subscribe(() => publish());

      return {
        getSnapshot: () => snapshot,
        subscribe: (l) => {
          listeners.add(l);
          return () => { listeners.delete(l); };
        },
        edit(field, text) {
          staged.set(field, { text, clear: false });
          failed = false;
          publish();
        },
        resetField(field) {
          staged.set(field, { text: '', clear: true });
          failed = false;
          publish();
        },
        discard() {
          if (staged.size === 0 && !failed) return;
          staged.clear();
          failed = false;
          publish();
        },
        async save() {
          const p = plan();
          if (p.length === 0 || saving || p.some((item) => item.run === undefined)) return;
          saving = true;
          failed = false;
          publish();
          let landed = true;
          for (const item of p) {
            try {
              const accepted = await item.run();
              if (accepted === false) landed = false;
            }
            catch {
              landed = false;
            }
          }
          if (landed) staged.clear();
          saving = false;
          failed = !landed;
          publish();
        },
      };
    }

    const S = {
      box: { display: 'flex', flexDirection: 'column', gap: '12px', color: 'var(--dsw-alias-label-primary)' },
      title: { fontSize: '15px', fontWeight: 600, margin: 0 },
      desc: { fontSize: '12px', color: 'var(--dsw-alias-label-secondary)', margin: 0, lineHeight: 1.5 },
      row: { display: 'flex', flexDirection: 'column', gap: '4px' },
      labelLine: { display: 'flex', alignItems: 'center', gap: '8px', fontSize: '13px', fontWeight: 500 },
      hint: { fontSize: '12px', color: 'var(--dsw-alias-label-secondary)', lineHeight: 1.4 },
      input: {
        width: '100%', boxSizing: 'border-box', padding: '6px 8px', fontSize: '13px',
        color: 'var(--dsw-alias-label-primary)', background: 'var(--dsw-alias-bg-layer-1)',
        border: '1px solid var(--dsw-alias-border-l1)', borderRadius: '6px', outline: 'none',
      },
      inputInvalid: { borderColor: 'var(--dsw-alias-state-error-primary)' },
      tag: {
        fontSize: '11px', padding: '0 6px', borderRadius: '4px',
        color: 'var(--dsw-alias-label-secondary)', border: '1px solid var(--dsw-alias-border-l1)',
      },
      invalid: { fontSize: '12px', color: 'var(--dsw-alias-state-error-primary)' },
      footer: { display: 'flex', alignItems: 'center', gap: '8px', marginTop: '4px' },
      button: {
        padding: '6px 12px', fontSize: '13px', borderRadius: '6px', cursor: 'pointer',
        color: 'var(--dsw-alias-label-primary)', background: 'var(--dsw-alias-bg-layer-1)',
        border: '1px solid var(--dsw-alias-border-l2)',
      },
      primary: {
        padding: '6px 12px', fontSize: '13px', borderRadius: '6px', cursor: 'pointer',
        color: 'var(--dsw-alias-bg-base)', background: 'var(--dsw-alias-brand-primary)',
        border: '1px solid var(--dsw-alias-brand-primary)',
      },
      disabled: { opacity: 0.5, cursor: 'not-allowed' },
      notice: { fontSize: '12px', color: 'var(--dsw-alias-label-secondary)', margin: 0 },
      error: { fontSize: '12px', color: 'var(--dsw-alias-state-error-primary)', margin: 0 },
    };

    function SettingsCard(props) {
      const { controller } = props;
      const tr = typeof props.t === 'function' ? props.t : (key) => (zh[key] ?? key);
      const snap = React.useSyncExternalStore(controller.subscribe, controller.getSnapshot, controller.getSnapshot);
      if (!snap.available) {
        return h('div', { style: S.box }, h('p', { style: S.notice }, tr('settings.loading')));
      }
      if (!snap.exposed) {
        return h('div', { style: S.box }, h('p', { style: S.notice }, tr('settings.unavailable')));
      }
      const disabled = !snap.writable;
      const rows = FIELDS.map((f) => {
        const state = snap.fields[f.key];
        return h('label', { key: f.key, style: S.row },
          h('span', { style: S.labelLine },
            tr('field.' + f.key + '.label'),
            state.overridden ? h('span', { style: S.tag }, tr('settings.overridden')) : null),
          h('input', {
            type: 'text', value: state.text, disabled,
            spellCheck: false, autoComplete: 'off',
            'aria-invalid': state.invalid,
            style: state.invalid ? { ...S.input, ...S.inputInvalid } : S.input,
            onChange: (e) => controller.edit(f.key, e.target.value),
          }),
          h('span', { style: S.hint }, tr('field.' + f.key + '.hint')),
          state.invalid ? h('span', { style: S.invalid }, tr('settings.invalid')) : null,
          !disabled && (state.overridden || snap.fields[f.key].text !== '')
            ? h('span', null, h('button', {
                type: 'button', style: S.button,
                onClick: () => controller.resetField(f.key),
              }, tr('settings.reset')))
            : null);
      });
      return h('div', { style: S.box },
        h('h3', { style: S.title }, tr('settings.title')),
        h('p', { style: S.desc }, tr('settings.description')),
        disabled ? h('p', { style: S.notice }, tr('settings.readonly')) : null,
        ...rows,
        snap.failed ? h('p', { style: S.error }, tr('settings.failed')) : null,
        h('div', { style: S.footer },
          h('button', {
            type: 'button',
            style: { ...S.primary, ...(disabled || !snap.dirty || snap.invalid || snap.saving ? S.disabled : {}) },
            disabled: disabled || !snap.dirty || snap.invalid || snap.saving,
            onClick: () => { void controller.save(); },
          }, snap.saving ? tr('settings.saving') : tr('settings.save')),
          h('button', {
            type: 'button',
            style: { ...S.button, ...(!snap.dirty || snap.saving ? S.disabled : {}) },
            disabled: !snap.dirty || snap.saving,
            onClick: () => controller.discard(),
          }, tr('settings.discard'))));
    }

    return {
      inject: ['slots', 'locale', 'configForms'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'dsh-freecad-plugin: dictionaries');
        const scope = ctx.configForms.get(ENTRY_ID);
        const controller = createController(scope);
        ctx.effect(() => ctx.slots.inject('plugins.row.config', () => ctx.slots.register({
          name: 'plugins.row.config',
          key: 'dsh-freecad-plugin#dsh-freecad-plugin',
          locale: NS,
        }, (props) => h(SettingsCard, { ...props, controller }))), 'dsh-freecad-plugin: settings page');
      },
    };
  },
});
