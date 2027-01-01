window.__ModuleLoader__.load({
  id: '@supinepandora43/dsh-linux-desktop-session',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const { useCallback, useEffect, useRef, useState } = React;

    /**
     * Dictionary namespace owned by this plugin. The same string is the Host
     * row entry id — and therefore the settings namespace key — so it doubles
     * as the locale scope name.
     */
    const NS = 'linux-desktop-session';
    /** This bundle's package name: the key of the bundle-config settings page. */
    const PKG = '@supinepandora43/dsh-linux-desktop-session';
    /** Generic connection RPC channel the host half registers (index.js). */
    const CHANNEL = '/linux-desktop-session';
    /** The channel's only method. */
    const METHOD_ENUMERATE = 'enumerate';

    /** English dictionary (source of truth for the key set). */
    const en = {
      title: 'Linux desktop session',
      intro: 'Sandboxed agent commands see the desktop session through the runner: the host resolves Wayland, the XDG runtime dir, session D-Bus and X11 at activation and on every settings change, and the runner validates and injects them per command. These choices apply live — every sandboxed command reads them at spawn time. Host-env projection additionally hands the same variables to the DSH host process environment, so the terminals you open yourself — unconfined by design — find the session too.',
      refresh: 'Refresh',
      loading: 'Loading settings…',
      loadError: 'Could not read the settings: {message}',
      noNamespace: 'The settings namespace of the linux-desktop-session row is not available; enable the row first.',
      readOnly: 'This deployment stores settings read-only; the controls below are disabled.',
      enumerateError: 'Could not enumerate live sessions: {message}',
      noUsers: 'No live desktop session found on this machine.',
      userLabel: 'Session user',
      auto: 'auto ({value})',
      autoNone: 'auto (none)',
      waylandLabel: 'WAYLAND_DISPLAY',
      dbusLabel: 'Session D-Bus',
      dbusHint: 'Inject DBUS_SESSION_BUS_ADDRESS from the session\'s bus socket.',
      x11Label: 'X11 injection',
      x11Hint: 'Inject DISPLAY and the xauth cookie (XAUTHORITY) for XWayland and X11 apps.',
      displayLabel: 'DISPLAY',
      hostEnvLabel: 'DSH Environment',
      hostEnvHint: 'Set the resolved session variables (WAYLAND_DISPLAY, XDG_RUNTIME_DIR, DBUS_SESSION_BUS_ADDRESS, DISPLAY, XAUTHORITY) in the DSH host process environment too, so user-created terminals inherit the session. Only terminals opened after the change pick the values up; switching off removes exactly the variables this plugin set.',
      saved: 'Saved.',
      conflict: 'The settings changed elsewhere; reloaded with the current values.',
      rejected: 'The deployment rejected the change: {message}',
    };

    const isRecord = (value) =>
      typeof value === 'object' && value !== null && !Array.isArray(value);

    /**
     * Host theme tokens plus the official bundle-config form geometry
     * (voice-input / read-aloud): a preferences grid whose labels lay out in
     * `100px minmax(120px, 280px)` columns and bordered selects. No
     * stylesheet of our own, no client packages beyond react.
     */
    const S = {
      section: { display: 'flex', flexDirection: 'column', width: '100%', paddingBottom: 24 },
      headRow: { display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 16, padding: '16px 0 4px' },
      headText: { minWidth: 0 },
      title: { color: 'var(--dsw-alias-label-primary)', fontSize: 16, fontWeight: 500, lineHeight: '24px' },
      desc: { color: 'var(--dsw-alias-label-tertiary)', fontSize: 12, lineHeight: '18px', marginTop: 4, maxWidth: 620 },
      ok: { color: 'var(--dsw-alias-state-success-primary)', fontSize: 12, lineHeight: '18px', marginTop: 8 },
      error: { color: 'var(--dsw-alias-state-error-primary)', fontSize: 12, lineHeight: '18px', marginTop: 8 },
      warn: { color: 'var(--dsw-alias-label-secondary)', fontSize: 12, lineHeight: '18px', marginTop: 8 },
      button: {
        flex: 'none', height: 36, padding: '0 14px',
        borderRadius: 'var(--dsw-radius-md)', border: '1px solid var(--dsw-alias-border-l2)',
        background: 'transparent', color: 'var(--dsw-alias-label-primary)',
        fontSize: 13, lineHeight: '20px', cursor: 'pointer', fontFamily: 'inherit',
        boxSizing: 'border-box',
      },
      buttonDisabled: { opacity: 0.45, cursor: 'default' },
      preferences: { display: 'grid', gap: 12, fontSize: 13, margin: '18px 0' },
      field: { display: 'grid', gridTemplateColumns: '100px minmax(120px, 280px)', alignItems: 'center', gap: 12 },
      select: {
        border: '0.5px solid var(--dsw-alias-border-l1)', borderRadius: 6,
        padding: '6px 10px', background: 'transparent', color: 'inherit',
        font: 'inherit', width: '100%', minWidth: 0, boxSizing: 'border-box',
      },
      selectDisabled: { opacity: 0.5, cursor: 'default' },
      toggle: { display: 'grid', gap: 2 },
      check: { display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer' },
      checkbox: { accentColor: 'var(--dsw-alias-state-business-primary)', width: 15, height: 15, margin: 0 },
      hint: { color: 'var(--dsw-alias-label-tertiary)', fontSize: 12, lineHeight: '18px' },
    };

    /**
     * The bundle's settings page: whose session to inject, which Wayland
     * socket and X11 display, and the D-Bus / X11 / host-env toggles. Reads
     * the row's volatile config through the settings remote and writes it
     * back revision-guarded; the dropdown options come from the host's live
     * enumeration channel.
     */
    function SettingsPage({ readSettings, writeSettings, enumerate, t }) {
      const [view, setView] = useState(null);
      const [status, setStatus] = useState('loading');
      const [loadError, setLoadError] = useState(null);
      const [enumeration, setEnumeration] = useState(null);
      const [enumError, setEnumError] = useState(null);
      const [notice, setNotice] = useState(null);
      const [busy, setBusy] = useState(false);
      const seq = useRef(0);

      const load = useCallback(async () => {
        const mine = ++seq.current;
        setStatus('loading');
        setNotice(null);
        try {
          const response = await readSettings();
          if (mine !== seq.current) return;
          if (!response.ok) {
            setLoadError(response.error?.message ?? '');
            setStatus('error');
            return;
          }
          const namespaces = Array.isArray(response.value?.namespaces) ? response.value.namespaces : [];
          const own = namespaces.find((nsView) => isRecord(nsView) && nsView.ns === NS);
          if (own === undefined) {
            setStatus('missing');
            return;
          }
          setView(own);
          setStatus('ready');
        } catch (error) {
          if (mine !== seq.current) return;
          setLoadError(String(error?.message ?? error));
          setStatus('error');
        }
      }, [readSettings]);

      const reloadEnumeration = useCallback(async () => {
        try {
          const result = await enumerate();
          if (!result.ok) {
            setEnumeration(null);
            setEnumError(result.error?.message ?? '');
            return;
          }
          setEnumeration(result.value);
          setEnumError(null);
        } catch (error) {
          setEnumeration(null);
          setEnumError(String(error?.message ?? error));
        }
      }, [enumerate]);

      useEffect(() => {
        load();
        reloadEnumeration();
      }, [load, reloadEnumeration]);

      const refresh = useCallback(() => {
        load();
        reloadEnumeration();
      }, [load, reloadEnumeration]);

      /** Persist one changed field, guarded by the namespace revision. */
      const save = async (patch) => {
        if (view === null || busy) return;
        setBusy(true);
        setNotice(null);
        try {
          const ops = Object.entries(patch).map(([key, value]) => ({ op: 'set', path: [key], value }));
          const response = await writeSettings(ops, typeof view.revision === 'number' ? view.revision : undefined);
          if (!response.ok) {
            const error = response.error ?? {};
            if (error.code === 'settings/conflict') {
              setNotice({ kind: 'error', text: t('conflict') });
              await load();
            } else {
              setNotice({ kind: 'error', text: t('rejected', { message: error.message ?? '' }) });
            }
            return;
          }
          if (isRecord(response.value)) setView(response.value);
          setNotice({ kind: 'ok', text: t('saved') });
        } catch (error) {
          setNotice({ kind: 'error', text: t('rejected', { message: String(error?.message ?? error) }) });
        } finally {
          setBusy(false);
        }
      };

      const value = isRecord(view) && isRecord(view.value) ? view.value : {};
      const sessionUid = typeof value.sessionUid === 'string' ? value.sessionUid : '';
      const waylandDisplay = typeof value.waylandDisplay === 'string' ? value.waylandDisplay : '';
      const displayValue = typeof value.display === 'string' ? value.display : '';
      const dbusOn = typeof value.dbus === 'boolean' ? value.dbus : true;
      const x11On = typeof value.injectX11 === 'boolean' ? value.injectX11 : true;
      const hostEnvOn = typeof value.hostEnv === 'boolean' ? value.hostEnv : true;
      const users = isRecord(enumeration) && Array.isArray(enumeration.users)
        ? enumeration.users.filter((user) => isRecord(user) && typeof user.uid === 'number')
        : [];
      const currentUid = isRecord(enumeration) && typeof enumeration.currentUid === 'number' ? enumeration.currentUid : -1;
      // What the automatic choices resolve to right now, host-resolved:
      // the `auto (…)` option labels show these actual values. The Wayland
      // auto is per selected user — the lowest-numbered socket of that
      // user's list below — so it needs no host payload.
      const autoInfo = isRecord(enumeration) && isRecord(enumeration.auto) ? enumeration.auto : {};
      const autoSessionUid = typeof autoInfo.sessionUid === 'string' ? autoInfo.sessionUid : '';
      const autoDisplay = typeof autoInfo.display === 'string' ? autoInfo.display : '';
      // The user whose sockets the Wayland dropdown lists: the pinned one
      // when set, else the current user's entry when present.
      const selected = sessionUid.length > 0
        ? users.find((user) => String(user.uid) === sessionUid)
        : users.find((user) => user.uid === currentUid);
      const sockets = isRecord(selected) && Array.isArray(selected.wayland) ? selected.wayland : [];
      // A stored display that the selected user no longer offers shows as
      // auto; the runner validates and falls back with a note either way.
      const effectiveWayland = sockets.includes(waylandDisplay) ? waylandDisplay : '';
      // The same rule for the X11 displays the selected user's servers own.
      const displays = isRecord(selected) && Array.isArray(selected.x11) ? selected.x11 : [];
      const effectiveDisplay = displays.includes(displayValue) ? displayValue : '';
      const readOnly = isRecord(view) && view.writable === false;
      const disabled = busy || readOnly || status !== 'ready';
      // Hoisted option lists: the three selects below stay flat, so the
      // tree's parentheses stay countable.
      // Every auto option reads `auto (actual value)`: the user dropdown
      // the session the host resolves for auto, the Wayland dropdown the
      // selected user's lowest-numbered live socket, the X11 dropdown the
      // host-resolved display — or `auto (none)` when there is nothing.
      // User options show the name only; the uid stays the option value.
      const userName = (user) => (typeof user.name === 'string' && user.name !== '' ? user.name : String(user.uid));
      const autoUser = users.find((user) => String(user.uid) === autoSessionUid);
      const autoUserLabel = autoUser !== undefined ? userName(autoUser) : autoSessionUid;
      const userOptions = [
        h('option', { value: '' }, autoUserLabel === '' ? t('autoNone') : t('auto', { value: autoUserLabel })),
        ...users.map((user) => h('option', {
          key: String(user.uid),
          value: String(user.uid),
        }, userName(user))),
      ];
      const waylandOptions = [
        h('option', { value: '' }, sockets.length === 0 ? t('autoNone') : t('auto', { value: sockets[0] })),
        ...sockets.map((name) => h('option', { key: name, value: name }, name)),
      ];
      const displayOptions = [
        h('option', { value: '' }, autoDisplay === '' ? t('autoNone') : t('auto', { value: autoDisplay })),
        ...displays.map((name) => h('option', { key: name, value: name }, name)),
      ];

      return h('div', { style: S.section },
        h('div', { style: S.headRow },
          h('div', { style: S.headText },
            h('div', { style: S.title }, t('title')),
            h('div', { style: S.desc }, t('intro'))),
          h('button', {
            style: status === 'loading' ? { ...S.button, ...S.buttonDisabled } : S.button,
            type: 'button',
            disabled: status === 'loading',
            onClick: refresh,
          }, t('refresh'))),
        notice === null ? null : h('div', {
          style: notice.kind === 'error' ? S.error : S.ok,
          role: 'status',
        }, notice.text),
        status === 'loading' ? h('div', { style: S.desc }, t('loading')) : null,
        status === 'missing' ? h('div', { style: S.warn }, t('noNamespace')) : null,
        status === 'error' ? h('div', { style: S.error }, t('loadError', { message: loadError ?? '' })) : null,
        status === 'ready' ? h('div', null,
          readOnly ? h('div', { style: S.warn }, t('readOnly')) : null,
          enumError !== null ? h('div', { style: S.warn }, t('enumerateError', { message: enumError })) : null,
          enumeration !== null && enumError === null && users.length === 0
            ? h('div', { style: S.desc }, t('noUsers'))
            : null,
          h('div', { style: S.preferences },
            h('label', { style: S.field },
              h('span', null, t('userLabel')),
              h('select', {
                style: disabled ? { ...S.select, ...S.selectDisabled } : S.select,
                value: sessionUid,
                disabled,
                onChange: (event) => void save({ sessionUid: event.target.value }),
              }, userOptions)),
            h('label', { style: S.field },
              h('span', null, t('waylandLabel')),
              h('select', {
                style: disabled ? { ...S.select, ...S.selectDisabled } : S.select,
                value: effectiveWayland,
                disabled,
                onChange: (event) => void save({ waylandDisplay: event.target.value }),
              }, waylandOptions)),
            h('div', { style: S.toggle },
              h('label', { style: S.check },
                h('input', {
                  type: 'checkbox',
                  style: S.checkbox,
                  checked: dbusOn,
                  disabled,
                  onChange: (event) => void save({ dbus: event.target.checked }),
                }),
                h('span', null, t('dbusLabel'))),
              h('div', { style: S.hint }, t('dbusHint'))),
            h('div', { style: S.toggle },
              h('label', { style: S.check },
                h('input', {
                  type: 'checkbox',
                  style: S.checkbox,
                  checked: x11On,
                  disabled,
                  onChange: (event) => void save({ injectX11: event.target.checked }),
                }),
                h('span', null, t('x11Label'))),
              h('div', { style: S.hint }, t('x11Hint'))),
            // The X11 display dropdown is guarded by the checkbox above:
            // disabled (and dimmed) while X11 injection is off. The stored
            // value survives the toggle — the guard gates resolution, not
            // the choice.
            h('label', { style: S.field },
              h('span', null, t('displayLabel')),
              h('select', {
                style: disabled || !x11On ? { ...S.select, ...S.selectDisabled } : S.select,
                value: effectiveDisplay,
                disabled: disabled || !x11On,
                onChange: (event) => void save({ display: event.target.value }),
              }, displayOptions)),
            h('div', { style: S.toggle },
              h('label', { style: S.check },
                h('input', {
                  type: 'checkbox',
                  style: S.checkbox,
                  checked: hostEnvOn,
                  disabled,
                  onChange: (event) => void save({ hostEnv: event.target.checked }),
                }),
                h('span', null, t('hostEnvLabel'))),
              h('div', { style: S.hint }, t('hostEnvHint')))))
        : null);
    }

    function apply(ctx) {
      ctx.effect(() => ctx.locale.register(NS, { en }), 'linux-desktop-session: copy dictionary');
      // Thin verbs over the two host channels: the settings remote for the
      // config, the connection RPC for the live enumeration.
      const actions = {
        readSettings: () => ctx.remote.settings.describe(),
        writeSettings: (ops, revision) => ctx.remote.settings.mutate(NS, ops, revision),
        enumerate: async () => {
          const connection = ctx.get('connection');
          if (connection === undefined) throw new Error('the connection service is unavailable');
          return await connection.rpc.call(CHANNEL, METHOD_ENUMERATE, {}, new AbortController().signal);
        },
      };
      ctx.slots.inject('plugins.bundle.config', () => ctx.slots.register({
        name: 'plugins.bundle.config',
        key: PKG,
        locale: NS,
        inject: () => actions,
      }, SettingsPage));
    }

    return {
      inject: ['slots', 'locale', 'remote', 'remote.settings', 'connection'],
      apply,
    };
  },
});
