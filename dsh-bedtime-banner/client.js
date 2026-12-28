window.__ModuleLoader__.load({
  id: '@supinepandora43/dsh-bedtime-banner',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const {
      SettingsForm,
      SettingsFormModel,
      SettingsValueField,
      settingsTextField,
    } = require('@deepseek-ai/dsh-client-ui-primitives');

    /**
     * Dictionary namespace owned by this plugin. The same string is the Host
     * row entry id, so it doubles as the configForms scope name.
     */
    const NS = 'bedtime-banner';

    /** `plugins.row.config` slot key: `<package name>#<row id>`. */
    const ROW_CONFIG_KEY = '@supinepandora43/dsh-bedtime-banner#bedtime-banner';

    /** English dictionary (source of truth for the key set). */
    const en = {
      'title': 'BED TIME',
      'tag': 'SYSTEM ALERT // CURFEW PROTOCOL',
      'marquee': 'CURFEW PROTOCOL ACTIVE · REST UNIT REQUIRED · GLAMFOXY CANNOT RESCUE YOU · ',
      'curfew': 'CURFEW',
      'rec': 'REC',
      'settingsDescription': 'Curfew window in local time, 24-hour HH:MM. The window may wrap past midnight; changes apply as soon as they are saved.',
      'settingsStart': 'Bedtime starts',
      'settingsEnd': 'Bedtime ends',
      'settingsLocale': 'Banner language',
      'settingsTimeHint': '24-hour HH:MM, for example 23:30.',
      'settingsLocaleHint': 'auto follows the GUI language; en or ru pin the banner copy.',
      'settingsLocaleAuto': 'GUI language',
      'settingsSummary': 'Curfew {start}–{end} · {locale}',
      'invalidTime': 'Enter 24-hour HH:MM, for example 23:30.',
      'invalidLocale': 'Enter auto, en or ru.',
      'overridden': 'Overridden',
      'reset': 'Reset',
      'unavailable': 'Settings are not available right now.',
      'readOnly': 'This deployment stores settings read-only.',
      'saveFailed': 'The deployment did not accept these values; they were left for you to correct.',
      'save': 'Save',
      'saving': 'Saving…',
    };

    /** Russian dictionary, key-identical to the English source of truth. */
    const ru = {
      'title': 'ВРЕМЯ СНА',
      'tag': 'СИСТЕМНАЯ ТРЕВОГА // ПРОТОКОЛ КОМЕНДАНТСКОГО ЧАСА',
      'marquee': 'ПРОТОКОЛ КОМЕНДАНТСКОГО ЧАСА АКТИВЕН · ТРЕБУЕТСЯ ОТДЫХ · GLAMFOXY ВАС НЕ СПАСЁТ · ',
      'curfew': 'КОМЕНДАНТЧАС',
      'rec': 'REC',
      'settingsDescription': 'Часы комендантского времени по местному времени, формат ЧЧ:ММ (24 часа). Окно может переходить через полночь; изменения применяются сразу после сохранения.',
      'settingsStart': 'Ночной режим с',
      'settingsEnd': 'Ночной режим до',
      'settingsLocale': 'Язык баннера',
      'settingsTimeHint': '24-часовой формат ЧЧ:ММ, например 23:30.',
      'settingsLocaleHint': 'auto — как язык интерфейса; en или ru фиксируют текст баннера.',
      'settingsLocaleAuto': 'язык интерфейса',
      'settingsSummary': 'Комендантский час {start}–{end} · {locale}',
      'invalidTime': 'Введите время в формате ЧЧ:ММ (24 часа), например 23:30.',
      'invalidLocale': 'Введите auto, en или ru.',
      'overridden': 'Переопределено',
      'reset': 'Сбросить',
      'unavailable': 'Настройки сейчас недоступны.',
      'readOnly': 'В этом развёртывании параметры сохраняются только для чтения.',
      'saveFailed': 'Развёртывание не приняло эти значения; их оставили вам на исправление.',
      'save': 'Сохранить',
      'saving': 'Сохранение…',
    };

    /** Shipped dictionaries keyed by locale id; the host may pin one via config. */
    const DICTS = { en, ru };

    // Bedtime window, local time, in minutes from midnight. The window wraps
    // past midnight (start > end). Mutable: the boot global seeds it per page
    // load (the host half validates the config and crosses it over through
    // `webserver/index-inject`), and the settings-page subscriber below
    // adopts volatile-config commits live, so a save re-times the running
    // banner without a reload.
    const BOOT = globalThis.__DSH_BEDTIME_BANNER__ ?? {};
    const windowState = {
      startMin: Number.isInteger(BOOT.startMin) ? BOOT.startMin : 23 * 60,
      endMin: Number.isInteger(BOOT.endMin) ? BOOT.endMin : 6 * 60,
      /** Locale id pinned by the row config; undefined follows the GUI preference. */
      pinned: typeof BOOT.locale === 'string' ? BOOT.locale : undefined,
    };
    const TICK_MS = 47; // desktop curfew ms digits tick at ~47 ms (design8 spec)
    const SLOW_TICK_EVERY = 20; // ~1 s slow path: window gating + dialog probe

    /**
     * Chat-column geometry store. The banner lives in `shell.overlay`, which is
     * a frame-wide layer, so left/width come from a zero-layout probe registered
     * in `conversation.input.dock` (a full-width entry inside the chat column):
     * the probe publishes its container's viewport rect here on mount, on any
     * resize, and clears it on unmount. The banner therefore hugs the chat
     * column exactly — never the sidebar or the right editor — and vanishes
     * whenever the chat column itself is not on screen (other main panels, or
     * no session selected).
     */
    const geom = { mounted: false, left: 0, width: 0, top: 0 };
    // False once if the dock probe seat could not be injected; then the
    // banner skips the chat gate and the column clamp (old frame-wide
    // behavior) instead of disappearing.
    let probeSeat = true;
    // True once the probe component has mounted at all (even if it could not
    // find a host to measure): distinguishes "chat column absent" (seat never
    // mounted) from "seat mounted but geometry never published".
    let probeEverMounted = false;
    let probeLogged = 0;
    const geomListeners = new Set();
    function setGeom(next) {
      geom.mounted = next.mounted;
      geom.left = next.left;
      geom.width = next.width;
      geom.top = next.top;
      // Pass the live store object: subscribers read `next.mounted` from it.
      for (const listener of geomListeners) listener(geom);
    }
    function subscribeGeom(listener) {
      geomListeners.add(listener);
      return () => geomListeners.delete(listener);
    }

    // Trailing-debounce geometry publish: ResizeObserver fires on every
    // intermediate frame of layout transitions (sidebar drawer collapse,
    // viewport-mode switches, resize storms). Painting those mid-transition
    // boxes is the "broken layout for a few frames" flicker; wait for the
    // layout to settle 50 ms before publishing. Callers that fire faster
    // than the window (the 47 ms tick) must not use this — they would
    // starve the debounce.
    let publishTimer = 0;
    let pendingRect = null;
    function publishRect(rect) {
      pendingRect = { left: rect.left, width: rect.width, top: rect.top };
      if (publishTimer) clearTimeout(publishTimer);
      publishTimer = setTimeout(() => {
        publishTimer = 0;
        const next = pendingRect;
        pendingRect = null;
        if (next) setGeom({ mounted: true, left: next.left, width: next.width, top: next.top });
      }, 50);
    }
    function cancelPendingPublish() {
      if (publishTimer) { clearTimeout(publishTimer); publishTimer = 0; }
      pendingRect = null;
    }

    /**
     * Live rect of the chat column straight from the DOM, or null when the
     * column is not on screen. Shared by the tick fallback, the probe
     * cleanup and the failsafe so every path clamps the band to the column
     * (mobile view included) instead of degrading to frame-wide.
     */
    function measureChatColumn() {
      if (typeof document === 'undefined') return null;
      const body = Array.from(
        document.querySelectorAll('[data-conversation-region="chat"],[data-conversation-content]'),
      ).find((el) => {
        const rect = el.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0;
      });
      return body === undefined ? null : body.getBoundingClientRect();
    }

    function pad(n) {
      return String(n).padStart(2, '0');
    }

    /** `HH:MM` form of a minute count, for the settings summary. */
    function fmtHHMM(minutes) {
      return `${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}`;
    }

    /** Lenient client-side twin of the host `parseHHMM`: undefined, never throws. */
    function parseHHMMLoose(value) {
      const match = typeof value === 'string' ? /^(\d{1,2}):(\d{2})$/.exec(value.trim()) : null;
      if (match === null) return undefined;
      const hours = Number(match[1]);
      const minutes = Number(match[2]);
      if (hours > 23 || minutes > 59) return undefined;
      return hours * 60 + minutes;
    }

    function inWindow(minutes) {
      return windowState.startMin > windowState.endMin
        ? minutes >= windowState.startMin || minutes < windowState.endMin
        : minutes >= windowState.startMin && minutes < windowState.endMin;
    }

    /** Instant of the most recent window start, for the curfew stopwatch. */
    function windowAnchor(now) {
      const d = new Date(now);
      d.setHours(0, 0, 0, 0);
      if (now.getHours() * 60 + now.getMinutes() < windowState.startMin) {
        // Past midnight inside the window: the start was yesterday.
        d.setDate(d.getDate() - 1);
      }
      d.setHours(Math.floor(windowState.startMin / 60), windowState.startMin % 60, 0, 0);
      return d.getTime();
    }

    function fmtElapsed(ms, withMs) {
      const t = Math.max(0, ms);
      const hours = Math.floor(t / 3600000);
      const minutes = Math.floor(t / 60000) % 60;
      const seconds = Math.floor(t / 1000) % 60;
      const base = (hours > 0 ? hours + ':' + pad(minutes) : pad(minutes)) + ':' + pad(seconds);
      return withMs ? base + '.' + String(Math.floor(t % 1000)).padStart(3, '0') : base;
    }

    /**
     * design8 motion set, scoped under .bb- so nothing leaks into the host
     * theme. Hazard tape drifts one stripe period (28px · √2 ≈ 39.6px) per
     * 2.4 s cycle so the loop is seamless; top and bottom run opposite
     * directions. Mobile swaps the clip-path slice glitch for a whole-copy
     * opacity flash (no clip-path repaint, no blend group) — design8 Variant B.
     */
    const CSS = `
/* left/width arrive inline from the column-geometry store, not from CSS. */
.bb-root{position:fixed;top:0;z-index:55;pointer-events:none;
  /* Desktop: nothing wraps — tag, title, clock readouts and the ticker stay
     on one line and overflow clips at the shell edge instead of reflowing
     into a taller banner. The mobile full variant's two-line tagline
     (.bb-tag-full) opts back into wrapping below. */
  white-space:nowrap;
  font-family:"Adwaita Sans","Segoe UI",system-ui,sans-serif;color:#FFFDE8;
  --bb-neon:#FFE81A;--bb-tape:#FFD400;--bb-core:#FFFDE8;--bb-mag:#FF2D95;--bb-cyn:#00E5FF;--bb-void:#08080C;}
/* The host app may leave box-sizing at its content-box default; the body's
   width:100% plus padding would then overflow the shell by the padding
   amount and clip the right-hand clock column. Scope border-box to the
   banner instead of trusting a global rule. */
.bb-root,.bb-root *,.bb-root *::before,.bb-root *::after{box-sizing:border-box;}
.bb-shell{position:relative;overflow:hidden;border-bottom:1px solid #26262e;
  background:radial-gradient(120% 160% at 50% -20%,#17171f 0%,var(--bb-void) 60%);}
.bb-tape{position:absolute;left:0;right:0;height:8px;overflow:hidden;
  animation:bbHzFlash 1.6s steps(2) infinite;}
.bb-tape::before{content:"";position:absolute;top:0;bottom:0;left:-40px;right:-40px;
  background:repeating-linear-gradient(45deg,var(--bb-tape) 0 14px,var(--bb-void) 14px 28px);
  background-size:39.6px 39.6px;}
.bb-tape-top{top:0;box-shadow:0 2px 0 var(--bb-neon);}
.bb-tape-top::before{animation:bbHzSlideR 2.4s linear infinite;}
.bb-tape-bot{bottom:0;box-shadow:0 -2px 0 var(--bb-neon);}
.bb-tape-bot::before{animation:bbHzSlideL 2.4s linear infinite;}
.bb-scan{position:absolute;inset:0;opacity:.5;
  background:repeating-linear-gradient(0deg,rgba(0,0,0,.4) 0 1px,transparent 1px 3px);
  animation:bbScanDrift 6s linear infinite;}
.bb-hud{position:absolute;width:16px;height:16px;border:2px solid var(--bb-tape);opacity:.8;}
.bb-hud-tl{top:12px;left:8px;border-right:none;border-bottom:none;}
.bb-hud-tr{top:12px;right:8px;border-left:none;border-bottom:none;}
.bb-hud-bl{bottom:12px;left:8px;border-right:none;border-top:none;}
.bb-hud-br{bottom:12px;right:8px;border-left:none;border-top:none;}
.bb-body{position:relative;display:flex;align-items:center;gap:18px;width:100%;padding:16px 18px 14px;}
.bb-left{display:flex;align-items:center;flex:1 1 0;min-width:170px;}
.bb-moon{display:block;filter:drop-shadow(0 0 6px rgba(255,232,26,.8));
  animation:bbMoonPulse 2.4s ease-in-out infinite;}
.bb-right{display:flex;flex-direction:column;align-items:flex-end;gap:3px;text-align:right;line-height:1.1;flex:1 1 0;min-width:170px;}
/* Wrapper around the REC row, clock digits and curfew stopwatch. On desktop
   it replicates the column's own layout (flex column, right-aligned, 3px
   gap) so the rendered stack is unchanged; mobile turns the digits+REC
   stack into the anchored group (centered in the column, REC right-flushed
   to its edge) and pins the curfew stopwatch to the group's right edge,
   free to grow leftward. */
.bb-clockgrp{display:flex;flex-direction:column;align-items:flex-end;gap:3px;min-width:0;}
.bb-recrow{display:flex;align-items:center;gap:5px;font-family:"DejaVu Sans Mono",ui-monospace,monospace;
  font-size:10px;letter-spacing:2px;color:var(--bb-mag);}
.bb-time{font-size:26px;font-weight:800;letter-spacing:1px;color:var(--bb-neon);
  text-shadow:0 0 10px rgba(255,232,26,.55);}
.bb-curfew{display:flex;align-items:center;gap:6px;font-family:"DejaVu Sans Mono",ui-monospace,monospace;
  font-size:11px;letter-spacing:1px;color:var(--bb-tape);}
.bb-rec{width:7px;height:7px;border-radius:50%;background:var(--bb-mag);
  box-shadow:0 0 6px var(--bb-mag);animation:bbBlink 1s steps(2) infinite;}
.bb-center{flex:1;display:flex;flex-direction:column;align-items:center;gap:4px;min-width:0;}
.bb-tag{display:flex;align-items:center;justify-content:center;gap:8px;
  font-family:"DejaVu Sans Mono",ui-monospace,monospace;font-size:10px;letter-spacing:2px;
  color:var(--bb-tape);animation:bbPower 5.2s steps(1) infinite;}
.bb-warn{display:block;flex:none;filter:drop-shadow(0 0 3px rgba(255,212,0,.8));}
.bb-titlewrap{position:relative;line-height:1;}
.bb-title{margin:0;font-size:34px;font-weight:900;letter-spacing:6px;color:var(--bb-core);
  text-shadow:0 0 6px rgba(255,253,232,.8),0 0 18px rgba(255,232,26,.75),0 0 42px rgba(255,45,149,.5);
  animation:bbGlowPulse 2.4s ease-in-out infinite;}
.bb-title::before,.bb-title::after{content:attr(data-text);position:absolute;inset:0;opacity:0;pointer-events:none;}
.bb-title::before{color:var(--bb-mag);mix-blend-mode:screen;animation:bbGlitchA 3.2s steps(1,end) infinite;}
.bb-title::after{color:var(--bb-cyn);mix-blend-mode:screen;animation:bbGlitchB 3.2s steps(1,end) infinite;}
.bb-glow{position:absolute;inset:0;display:none;font-weight:900;letter-spacing:6px;font-size:34px;line-height:1;}
.bb-marquee{width:100%;overflow:hidden;
  -webkit-mask-image:linear-gradient(90deg,transparent 0,#000 28px,#000 calc(100% - 28px),transparent);
  mask-image:linear-gradient(90deg,transparent 0,#000 28px,#000 calc(100% - 28px),transparent);}
.bb-marq{display:flex;width:max-content;animation:bbMarq 72s linear infinite;}
.bb-marq span{font-family:"DejaVu Sans Mono",ui-monospace,monospace;font-size:10px;letter-spacing:2px;
  color:var(--bb-tape);white-space:pre;padding-right:0;}
.bb-elapsed-coarse{display:none;}
/* Mobile-only layers (design8 full variant): the neon grid wash and the
   two-line tagline. Hidden by default so desktop keeps its exact look. */
.bb-grid{display:none;}
.bb-tag-full{display:none;}
@keyframes bbHzSlideR{from{transform:translateX(0);}to{transform:translateX(39.6px);}}
@keyframes bbHzSlideL{from{transform:translateX(0);}to{transform:translateX(-39.6px);}}
@keyframes bbHzFlash{0%,100%{filter:brightness(1);}50%{filter:brightness(.68);}}
@keyframes bbScanDrift{to{background-position-y:3px;}}
@keyframes bbMoonPulse{0%,100%{opacity:.92;filter:drop-shadow(0 0 6px rgba(255,232,26,.8));}
  50%{opacity:1;filter:drop-shadow(0 0 11px rgba(255,232,26,1));}}
@keyframes bbMarq{to{transform:translateX(-50%);}}
@keyframes bbBlink{50%{opacity:0;}}
@keyframes bbPower{0%,100%{opacity:1;}7%{opacity:.35;}9%{opacity:1;}61%{opacity:1;}63%{opacity:.2;}65%{opacity:1;}}
/* design8 powerCycle (mobile title flicker), verbatim */
@keyframes bbPowerCycle{
  0%, 40%{ opacity:1; filter:none; }
  41%{ opacity:.08; filter:none; }
  43%{ opacity:1; filter:brightness(1.7); }
  45%{ opacity:.08; filter:none; }
  47%{ opacity:1; filter:brightness(1.35); }
  49%, 100%{ opacity:1; filter:none; }}
@keyframes bbGlowPulse{
  0%,100%{text-shadow:0 0 6px rgba(255,253,232,.8),0 0 18px rgba(255,232,26,.75),0 0 42px rgba(255,45,149,.5);}
  50%{text-shadow:0 0 8px rgba(255,253,232,.95),0 0 30px rgba(255,232,26,.95),0 0 64px rgba(255,45,149,.75);}}
@keyframes bbGlitchA{
  0%,6.9%,12.1%,45.9%,48.1%,100%{opacity:0;transform:none;clip-path:none;}
  7%{opacity:.85;transform:translate(-5px,-2px);clip-path:inset(12% 0 58% 0);}
  9.5%{opacity:.85;transform:translate(4px,1px);clip-path:inset(64% 0 8% 0);}
  46%{opacity:.7;transform:translate(-4px,2px);clip-path:inset(38% 0 34% 0);}}
@keyframes bbGlitchB{
  0%,7.4%,11.6%,46.4%,49.1%,100%{opacity:0;transform:none;clip-path:none;}
  7.5%{opacity:.8;transform:translate(5px,2px);clip-path:inset(58% 0 12% 0);}
  10%{opacity:.8;transform:translate(-4px,-1px);clip-path:inset(6% 0 70% 0);}
  46.5%{opacity:.65;transform:translate(4px,-2px);clip-path:inset(24% 0 46% 0);}}
/* design8 glowA/glowB (mobile crossfade glow copies), verbatim */
@keyframes bbGlowA{0%,100%{opacity:1;}50%{opacity:0;}}
@keyframes bbGlowB{0%,100%{opacity:0;}50%{opacity:1;}}
@keyframes bbGlitchWholeA{
  0%,6.9%,12.1%,45.9%,48.1%,100%{opacity:0;transform:none;}
  7%{opacity:.55;transform:translate(-4px,-2px);}
  9.5%{opacity:.55;transform:translate(3px,1px);}
  46%{opacity:.45;transform:translate(-3px,2px);}}
@keyframes bbGlitchWholeB{
  0%,7.4%,11.6%,46.4%,49.1%,100%{opacity:0;transform:none;}
  7.5%{opacity:.5;transform:translate(4px,2px);}
  10%{opacity:.5;transform:translate(-3px,-1px);}
  46.5%{opacity:.4;transform:translate(3px,-2px);}}
/* Mid regime (640-1023px): keep the three-column arrangement the GUI shows at
   these widths (sidebar rail below 1024, drawer below 768) but shrink the flanking
   columns so nothing switches layout near the GUI's own breakpoints. */
@media (max-width:1023px){
  .bb-body{gap:12px;padding:14px 16px 12px;}
  .bb-left{min-width:118px;}
  .bb-moon{width:38px;height:auto;}
  .bb-right{min-width:118px;}
  .bb-recrow{font-size:8px;letter-spacing:1.5px;}
  .bb-time{font-size:20px;}
  .bb-curfew{font-size:9px;}
  .bb-tag{font-size:9px;letter-spacing:1.5px;gap:6px;}
  .bb-warn{width:10px;height:9px;}
  .bb-title{font-size:26px;letter-spacing:5px;}
}
@media (max-width:639px){
  /* design8 mobile FULL variant, ported at design8's own --u:.58. Every value
     below is design8's calc product at .58, checked against the design8
     preview's rendered geometry (probe): row 132.6px tall, tag 2×14.6px at
     fs 8.12/ls 2.9/lh 1.8, title fs 35.96, tape band 8.11px with 8.12px
     stripes, grid 19.72px, scanline period 2.32px. The desktop CSS above is
     untouched; .bb-tag-full / .bb-grid swap in here (hidden on desktop). */
  .bb-body{gap:11.6px;padding:16.24px 4.64px;}
  /* design8 has no bottom edge line under the strip; the desktop border
     would make the mobile shell 1px taller than the reference */
  .bb-shell{border-bottom:none;}
  .bb-center{gap:0;}
  .bb-left{flex:0 0 66px;min-width:0;}
  /* design8 mobile moon: its 66px flex-basis box wins over the dead width
     calc, so design8 renders the artwork at scale 66/72 = .9167 (disc
     47.7px). The plugin's trimmed viewBox (61.4×55.2) at that scale is
     56.3×50.6 — identical artwork size, sparks included. */
  .bb-moon{width:56.3px;height:50.6px;margin:0 auto;}
  /* clock column: the digits + REC row form the anchored group — its width
     is the digits' width, centered in the 66px column as in design8, with
     REC right-flushed to the group's edge. The curfew stopwatch is no
     longer part of that width (see .bb-curfew below), so no content can
     stretch the group or drag REC off the digits */
  .bb-right{flex:0 0 66px;min-width:0;gap:0;align-items:center;}
  .bb-clockgrp{align-items:center;text-align:center;gap:0;}
  .bb-recrow{align-self:stretch;justify-content:flex-end;gap:3.48px;font-size:6.38px;
    line-height:1;letter-spacing:2px;color:#FF6B6B;}
  .bb-rec{width:4.64px;height:4.64px;background:#FF3B3B;box-shadow:0 0 8px #FF3B3B;}
  .bb-time{margin-top:1.16px;font-size:22.04px;letter-spacing:normal;
    color:var(--bb-core);
    text-shadow:0 0 10px rgba(255,232,26,.9),0 0 26px rgba(255,232,26,.55);}
  /* curfew stopwatch: right-pinned to the clock group's edge — the same
     edge the digits end on and REC right-flushes to — and free to grow
     LIMITLESSLY to the left. width:0 takes the row out of the group's
     intrinsic width, so no readout (H:MM:SS past one hour, a wide mono
     fallback, a long locale label like КОМЕНДАНТЧАС) can widen the group,
     shift REC, or overrun the shell's right clip edge; the excess simply
     extends left into the empty ticker band. gap/letter-spacing stay
     trimmed (design8's curfew is inline text with no gap concept). */
  .bb-curfew{width:0;align-self:flex-end;justify-content:flex-end;
    font-size:6.67px;letter-spacing:.4px;gap:3px;
    color:rgba(255,232,26,.85);}
  /* full variant tagline: two centered lines, warn glyph only on line 1
     (design8: '⚠ SYSTEM ALERT ⚠' <br> 'CURFEW PROTOCOL', lh 1.8) */
  .bb-tag{display:none;}
  .bb-tag-full{display:block;font-family:"DejaVu Sans Mono",ui-monospace,monospace;
    font-size:8.12px;letter-spacing:2.9px;line-height:1.8;color:var(--bb-neon);
    text-shadow:0 0 10px rgba(255,232,26,.7);white-space:normal;text-align:center;}
  .bb-tag-full span{display:block;}
  /* the spacing margin lives on the WRAP, not the h1: the glow copies are
     position:absolute inset:0 inside the wrap, so a margin on the h1 alone
     would drop the core glyphs 3.48px below the glow layer */
  .bb-titlewrap{line-height:1.1;}
  .bb-title{font-size:35.96px;letter-spacing:1.16px;
    line-height:1.1;text-shadow:none;
    animation:bbPowerCycle 5.2s linear infinite;}
  .bb-glow{display:block;font-size:35.96px;letter-spacing:1.16px;line-height:1.1;}
  .bb-glow-a{text-shadow:0 0 6px var(--bb-neon),0 0 18px var(--bb-neon),
    0 0 44px rgba(255,232,26,.75);animation:bbGlowA 2.4s ease-in-out infinite;}
  .bb-glow-b{opacity:0;text-shadow:0 0 10px var(--bb-neon),0 0 32px var(--bb-neon),
    0 0 74px rgba(255,232,26,.95);animation:bbGlowB 2.4s ease-in-out infinite;}
  .bb-title::before,.bb-title::after{mix-blend-mode:normal;}
  .bb-title::before{animation:bbGlitchWholeA 3.2s steps(1,end) infinite;}
  .bb-title::after{animation:bbGlitchWholeB 3.2s steps(1,end) infinite;}
  /* hazard tape at design8 mobile scale: 8.12px band, 8.12px stripes, one
     22.97px (=39.6·.58) period per 2.4s slide so the loop stays seamless */
  .bb-tape{height:8.12px;}
  .bb-tape::before{
    background:repeating-linear-gradient(45deg,var(--bb-tape) 0 8.12px,var(--bb-void) 8.12px 16.24px);
    background-size:22.97px 22.97px;}
  .bb-tape-top{box-shadow:0 1.45px 0 var(--bb-neon);}
  .bb-tape-bot{box-shadow:0 -1.45px 0 var(--bb-neon);}
  .bb-tape-top::before{animation-name:bbHzSlideRm;}
  .bb-tape-bot::before{animation-name:bbHzSlideLm;}
  @keyframes bbHzSlideRm{from{transform:translateX(0);}to{transform:translateX(22.97px);}}
  @keyframes bbHzSlideLm{from{transform:translateX(0);}to{transform:translateX(-22.97px);}}
  /* neon grid wash + yellow scanlines (design8), drift via transform only */
  .bb-grid{display:block;position:absolute;inset:0;
    background-image:linear-gradient(rgba(255,232,26,.05) 1px,transparent 1px),
      linear-gradient(90deg,rgba(255,232,26,.05) 1px,transparent 1px);
    background-size:19.72px 19.72px;}
  .bb-scan{opacity:1;background:none;animation:none;overflow:hidden;}
  .bb-scan::before{content:"";position:absolute;left:0;right:0;
    top:-4.64px;height:calc(100% + 4.64px);
    background:repeating-linear-gradient(0deg,rgba(255,232,26,.055) 0 1px,transparent 1px 2.32px);
    animation:bbScanDriftM 6s linear infinite;}
  @keyframes bbScanDriftM{to{transform:translateY(4.64px);}}
  .bb-hud{width:13.92px;height:13.92px;border-width:1.74px;}
  .bb-hud-tl{top:12.76px;left:8.12px;}
  .bb-hud-tr{top:12.76px;right:8.12px;}
  .bb-hud-bl{bottom:12.76px;left:8.12px;}
  .bb-hud-br{bottom:12.76px;right:8.12px;}
  /* marquee block: the ticker band keeps design8's 23.22px height so the
     tag/title/ticker stack lands on the reference's vertical rhythm, but the
     ticker is optically centered inside it. design8 let its ticker sit on an
     inline strut ~3.3px below the band's center — an unintended artifact of
     its markup, not copied here */
  .bb-marquee{margin-top:4.64px;height:23.22px;
    display:flex;align-items:center;
    -webkit-mask-image:linear-gradient(90deg,transparent,#000 5%,#000 95%,transparent);
    mask-image:linear-gradient(90deg,transparent,#000 5%,#000 95%,transparent);}
  .bb-marq span{font-size:7.83px;letter-spacing:2.32px;line-height:1;}
  .bb-elapsed-ms{display:none;}
  .bb-elapsed-coarse{display:inline;}
}
@media (prefers-reduced-motion:reduce){
  .bb-root *,.bb-root *::before,.bb-root *::after{animation:none!important;transition:none!important;}
}
`;

    const MOON = h('svg', {
      // viewBox trimmed to the artwork bounds (sparks' stroke caps included) so the
      // svg box edge IS the visual edge: moon sits at the same padding inset as the
      // right-side text instead of carrying transparent margin inside the box.
      className: 'bb-moon', 'aria-hidden': true, width: 54.5, height: 49, viewBox: '5.8 10 61.4 55.2',
    },
      // design8 geometry verbatim: masked-disc crescent + two stroke sparks.
      h('mask', { id: 'bbMoonMask' },
        h('circle', { cx: 36, cy: 36, r: 26, fill: '#fff' }),
        h('circle', { cx: 47, cy: 27, r: 23, fill: '#000' })),
      h('circle', { cx: 36, cy: 36, r: 26, fill: '#FFE81A', mask: 'url(#bbMoonMask)' }),
      h('g', { stroke: '#FFE81A', 'stroke-width': 2.4, 'stroke-linecap': 'round' },
        h('path', { d: 'M62 12 v8 M58 16 h8' }),
        h('path', { d: 'M10 58 v6 M7 61 h6' })));

    /** Warning triangle flanking the tag line (font-independent, design8). */
    const WARN = h('svg', {
      className: 'bb-warn', 'aria-hidden': true, width: 12, height: 11, viewBox: '0 0 12 11',
    },
      h('path', {
        d: 'M6 .8 L11.2 10.2 H.8 Z', fill: 'none', stroke: '#FFD400',
        'stroke-width': 1.3, 'stroke-linejoin': 'round',
      }),
      h('path', { d: 'M6 3.8v3.2', stroke: '#FFD400', 'stroke-width': 1.3, 'stroke-linecap': 'round' }),
      h('circle', { cx: 6, cy: 8.8, r: 0.8, fill: '#FFD400' }));

    /** Chrome dictionary for the settings form (official-kit convention). */
    function formLabels(t) {
      return {
        unavailable: t('unavailable'),
        readOnly: t('readOnly'),
        saveFailed: t('saveFailed'),
        save: t('save'),
        saving: t('saving'),
      };
    }

    /**
     * Zero-layout probe for the chat column's geometry. `display:contents`
     * means the element owns no box: it adds no flex item and no dock gap.
     * The measured rect is the nearest sized ANCESTOR — some shells wrap
     * dock entries in flex children that themselves report a zero-width
     * rect, so measuring the immediate parent alone yields 0×0 and the
     * banner would render invisibly. Mount/resize/unmount publish the rect
     * to the geometry store; unmount (chat column gone) clears `mounted`
     * so the banner hides with the column.
     */
    function ColumnProbe() {
      const ref = React.useRef(null);
      React.useEffect(() => {
        probeEverMounted = true;
        const root = ref.current ? ref.current.parentElement : null;
        if (!root) {
          console.warn('[bedtime-banner] probe mounted but found no host element');
          return undefined;
        }
        const measure = () => {
          // Walk up from the wrapper. Prefer the conversation body itself
          // (`[data-conversation-region="chat"]`): the dock cards and composer
          // sit on a capped width axis inside a scroll body that reserves a
          // scrollbar gutter, so the first sized ancestor is a few px narrower
          // than the column and leaves a gap on the right. Fall back to the
          // first ancestor with real width.
          let node = root;
          let fallback = null;
          let anchor = null;
          for (let depth = 0; depth < 12 && node; depth += 1) {
            if (anchor === null && typeof node.matches === 'function' &&
                node.matches('[data-conversation-region="chat"],[data-conversation-content]')) {
              anchor = node;
              break;
            }
            if (fallback === null) {
              const rect = node.getBoundingClientRect();
              if (rect.width > 0) fallback = node;
            }
            node = node.parentElement;
          }
          const target = anchor !== null ? anchor : fallback;
          if (!target) {
            if (++probeLogged <= 1) {
              console.warn('[bedtime-banner] probe found no sized ancestor');
            }
            return;
          }
          const rect = target.getBoundingClientRect();
          if (rect.width <= 0) {
            if (++probeLogged <= 1) {
              console.warn('[bedtime-banner] probe found no sized ancestor');
            }
            return;
          }
          if (++probeLogged <= 1) {
            console.info('[bedtime-banner] probe host rect', rect.left, rect.width, target);
          }
          publishRect(rect);
          if (observer && target !== observedNode) {
            if (observedNode) observer.unobserve(observedNode);
            observer.observe(target);
            observedNode = target;
          }
        };
        const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null;
        let observedNode = null;
        measure();
        window.addEventListener('resize', measure);
        return () => {
          if (observer) observer.disconnect();
          window.removeEventListener('resize', measure);
          // The dock collapses at narrow viewports and takes this seat with
          // it; the chat column usually survives. Republish its rect from
          // the DOM before clearing, so the band clamps to the column in
          // mobile view instead of blinking off with the seat.
          cancelPendingPublish();
          const rect = measureChatColumn();
          if (rect) {
            publishRect(rect);
          } else {
            setGeom({ mounted: false, left: 0, width: 0, top: 0 });
          }
        };
      }, []);
      return h('span', { ref, 'aria-hidden': true, style: { display: 'contents' } });
    }

    /**
     * Field parsers for the settings form: empty clears back to the default,
     * a well-formed value sets it, anything else marks the field invalid so
     * the save is refused until it is fixed. Mirrors the host schema edge
     * (`HHMM_PATTERN`, `LOCALE_IDS`) instead of trusting it.
     */
    const timeParse = (text) => {
      const value = text.trim();
      if (value === '') return { kind: 'clear' };
      const match = /^(\d{1,2}):(\d{2})$/.exec(value);
      if (match === null || Number(match[1]) > 23 || Number(match[2]) > 59) return undefined;
      return { kind: 'set', value };
    };

    const localeParse = (text) => {
      const value = text.trim();
      if (value === '') return { kind: 'clear' };
      const pattern = new RegExp(`^(auto|${Object.keys(DICTS).join('|')})$`, 'i');
      return pattern.test(value) ? { kind: 'set', value: value.toLowerCase() } : undefined;
    };

    /** Owns the settings-form model bound to the `bedtime-banner` row scope. */
    class BannerSettingsCardController {
      constructor(scope) {
        this.form = new SettingsFormModel(scope, [
          { ...settingsTextField('bedtimeStart'), parse: timeParse },
          { ...settingsTextField('bedtimeEnd'), parse: timeParse },
          { ...settingsTextField('locale'), parse: localeParse },
        ]);
        this.store = this.form.bind(() => this.projection());
      }

      projection() {
        return {
          ...this.form.shell(),
          bedtimeStart: this.form.field('bedtimeStart'),
          bedtimeEnd: this.form.field('bedtimeEnd'),
          locale: this.form.field('locale'),
        };
      }

      inject() {
        return { hooks: { bannerSettingsCard: this.store }, ...this.form.actions() };
      }

      dispose() {
        this.form.dispose();
      }
    }

    /** The row's configure page on the Plugins page (`plugins.row.config`). */
    function BannerSettingsCard(props) {
      const { t } = props;
      const state = props.useBannerSettingsCard((snapshot) => snapshot);
      if (props.view === 'summary') {
        return t('settingsSummary', {
          start: fmtHHMM(windowState.startMin),
          end: fmtHHMM(windowState.endMin),
          locale: windowState.pinned ?? t('settingsLocaleAuto'),
        });
      }
      const disabled = !state.writable || state.saving;
      const valueField = (id, labelKey, fieldKey, hintKey, invalidKey) => h(SettingsValueField, {
        id,
        label: t(labelKey),
        hint: t(hintKey),
        overriddenLabel: t('overridden'),
        resetLabel: t('reset'),
        invalidLabel: t(invalidKey),
        disabled,
        ...state[fieldKey],
        onEdit: (text) => props.edit(fieldKey, text),
        onReset: () => props.resetField(fieldKey),
      });
      return h(SettingsForm, {
        labels: formLabels(t),
        state,
        onSave: props.save,
        onDiscard: props.discard,
      },
        h('p', { style: { margin: '0 0 16px', fontSize: '13px', opacity: 0.8 } }, t('settingsDescription')),
        valueField('plugin-config-bedtime-banner-start', 'settingsStart', 'bedtimeStart', 'settingsTimeHint', 'invalidTime'),
        valueField('plugin-config-bedtime-banner-end', 'settingsEnd', 'bedtimeEnd', 'settingsTimeHint', 'invalidTime'),
        valueField('plugin-config-bedtime-banner-locale', 'settingsLocale', 'locale', 'settingsLocaleHint', 'invalidLocale'));
    }

    function apply(ctx) {
      ctx.effect(() => ctx.locale.register(NS, DICTS), 'bedtime-banner: dictionaries');
      const bound = ctx.locale.bind(NS);
      // The `locale` row config (host-validated against the bundled locale
      // files) pins the banner copy to one shipped dictionary; `auto`, the
      // default, follows the GUI Language preference through the locale
      // service. The pinned path still falls back to English per key, and a
      // settings-page commit flips `windowState.pinned` live.
      const t = (key, params) => {
        const pinned = windowState.pinned;
        if (pinned !== undefined) {
          const template = DICTS[pinned]?.[key] ?? DICTS.en[key] ?? key;
          return params === undefined
            ? template
            : template.replace(/\{(\w+)\}/g, (match, name) =>
              name in params ? String(params[name]) : match);
        }
        return bound(key, params);
      };

      // Settings-page commits land in the row's volatile config refs; adopt
      // them into the live window state so the running banner re-times (and
      // re-language) without a page reload.
      let notifyBanner = () => {};
      const scope = ctx.configForms.get(NS);
      ctx.effect(() => scope.subscribe(() => {
        const snapshot = scope.getSnapshot();
        if (snapshot.status !== 'ready' || !snapshot.value) return;
        const start = parseHHMMLoose(snapshot.value.bedtimeStart);
        const end = parseHHMMLoose(snapshot.value.bedtimeEnd);
        if (start !== undefined) windowState.startMin = start;
        if (end !== undefined) windowState.endMin = end;
        const locale = typeof snapshot.value.locale === 'string' ? snapshot.value.locale.trim().toLowerCase() : 'auto';
        windowState.pinned = locale === '' || locale === 'auto' || DICTS[locale] === undefined ? undefined : locale;
        notifyBanner();
      }), 'bedtime-banner: live settings');

      function Banner() {
        // Session-chat-only scope: the column-geometry probe (registered in
        // `conversation.input.dock`, inside the chat column) only mounts while
        // the conversation panel renders a session chat, so its `mounted` flag
        // is the gate. While false the banner renders nothing — other main
        // panels, settings and the right editor stay banner-free — and its
        // rect doubles as the banner's left/width so the frame-wide overlay
        // layer never spills over the sidebar or the right editor.
        const [geomState, setGeomState] = React.useState(() => ({ ...geom }));
        const rootRef = React.useRef(null);
        React.useEffect(() => {
          let hideTimer = 0;
          const unsub = subscribeGeom((next) => {
            // A late-mounting probe re-arms the clamp even if the failsafe
            // below already fired. (`|| geom` guards a notify without args.)
            if ((next || geom).mounted) {
              probeSeat = true;
              if (hideTimer) { clearTimeout(hideTimer); hideTimer = 0; }
              setGeomState({ ...geom });
            } else if (!hideTimer) {
              // Debounce the hide: a dock unmount/remount cycle (narrow
              // viewports collapse the dock) would otherwise blink the band
              // off for the tick between cleanup and the DOM fallback
              // re-publishing the column rect.
              hideTimer = setTimeout(() => {
                hideTimer = 0;
                if (!geom.mounted) setGeomState({ ...geom });
              }, 150);
            }
            // Write the box synchronously as well: the React re-render lands
            // a frame late, so a resize that outpaces it leaves the inline
            // box one frame stale — the clipped/broken edge frames seen
            // while dragging the window narrow.
            const root = rootRef.current;
            if (root && probeSeat && geom.mounted) {
              root.style.left = geom.left + 'px';
              root.style.width = geom.width + 'px';
              root.style.top = geom.top + 'px';
            }
          });
          // Failsafe: if the chat column is on screen (composer seat / scroll
          // element present in the DOM) but the dock seat never reported, the
          // seat is unavailable — stop gating and clamping on it so the band
          // shows frame-wide instead of never showing at all. In a non-chat
          // view the column is absent, so the gate stays armed.
          const failSafe = setTimeout(() => {
            const chatPresent = typeof document !== 'undefined' &&
              !!document.querySelector('[data-conversation-scroll], [data-composer-seat]');
            const release = !geom.mounted && (chatPresent || probeEverMounted);
            console.info('[bedtime-banner] failsafe:', {
              mounted: geom.mounted, probeEverMounted, chatPresent, release,
            });
            if (release) {
              // Clamp, don't stretch: while the column is on screen the band
              // hugs it (mobile view included); only a frame with no chat
              // column at all degrades to the old frame-wide render.
              const rect = measureChatColumn();
              if (rect) {
                probeSeat = true;
                setGeom({ mounted: true, left: rect.left, width: rect.width, top: rect.top });
              } else {
                probeSeat = false;
                setGeomState({ ...geom });
              }
            }
          }, 3000);
          // DevTools device-mode toggles fire a resize storm and the probe
          // seat may already be gone by the first callback. Republish the
          // column rect synchronously on resize so no frame renders at a
          // stale box or at frame-wide width.
          const onResize = () => {
            if (geom.mounted) return;
            const rect = measureChatColumn();
            if (rect) publishRect(rect);
          };
          window.addEventListener('resize', onResize);
          return () => {
            unsub();
            clearTimeout(failSafe);
            clearTimeout(hideTimer);
            window.removeEventListener('resize', onResize);
          };
        }, []);

        // Outside the window at page load: compute the first active state
        // instead of flashing the banner for one tick before the timer
        // corrects it.
        const [active, setActive] = React.useState(() =>
          inWindow(new Date().getHours() * 60 + new Date().getMinutes()));
        const [modal, setModal] = React.useState(false);
        const activeRef = React.useRef(active);
        const modalRef = React.useRef(false);
        const gateRef = React.useRef('');
        const timeRef = React.useRef(null);
        const msRef = React.useRef(null);
        const coarseRef = React.useRef(null);

        // Settings saves re-render the banner immediately: the subscribe
        // callback above runs outside React and pings through notifyBanner.
        const [, setSettingsTick] = React.useState(0);
        React.useEffect(() => {
          notifyBanner = () => setSettingsTick((tick) => tick + 1);
          return () => { notifyBanner = () => {}; };
        }, []);

        React.useEffect(() => {
          const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
          let slow = 0;
          const timer = setInterval(() => {
            const now = new Date();
            if (timeRef.current) {
              timeRef.current.textContent = pad(now.getHours()) + ':' + pad(now.getMinutes());
            }
            const coarse = fmtElapsed(Date.now() - windowAnchor(now), false);
            if (msRef.current) {
              // Reduced motion: no ticking ms digits, the coarse readout only.
              msRef.current.textContent = reduced.matches ? coarse : fmtElapsed(Date.now() - windowAnchor(now), true);
            }
            if (coarseRef.current) coarseRef.current.textContent = coarse;
            const minutes = now.getHours() * 60 + now.getMinutes();
            const active = inWindow(minutes);
            if (active !== activeRef.current) {
              activeRef.current = active;
              setActive(active);
            }
            // The dock probe unmounts when the shell collapses the dock at
            // narrow viewports; the chat column itself may still be on
            // screen. Publish the column rect straight from the DOM so the
            // band survives the probe instead of vanishing with it.
            if (!geom.mounted) {
              const rect = measureChatColumn();
              if (rect) {
                setGeom({ mounted: true, left: rect.left, width: rect.width, top: rect.top });
              }
            }
            if (++slow % SLOW_TICK_EVERY === 0) {
              // Only dialogs that truly own the screen suppress the band.
              // The mobile sidebar drawer keeps role="dialog" mounted even
              // when closed (AppFrame drawer mode below 768 px), and a
              // zero-width closed drawer still reports a client rect — a
              // bare selector would hide the banner forever on phones.
              // Count aria-modal dialogs, plus any box covering most of
              // the frame; hidden nodes (no rects) and small popovers
              // (stats pills, pickers) never do.
              const modal = Array.from(
                document.querySelectorAll('[role="dialog"],[role="alertdialog"]'),
              ).some((el) => {
                const rects = el.getClientRects();
                if (rects.length === 0) return false;
                if (el.getAttribute('aria-modal') === 'true') return true;
                const box = rects[0];
                return box.width >= 0.9 * window.innerWidth &&
                  box.height >= 0.5 * window.innerHeight;
              });
              if (modal !== modalRef.current) {
                modalRef.current = modal;
                setModal(modal);
              }
            }
          }, TICK_MS);
          return () => clearInterval(timer);
        }, []);

        // Hidden outside the window, outside the session chat, or while a
        // dialog owns the screen; the timer above keeps running so the
        // banner returns. When the dock seat is unavailable (probeSeat false)
        // the chat gate falls back to always-on so the band still shows.
        const gateKey = `${probeSeat ? 1 : 0}|${geomState.mounted ? 1 : 0}|${active ? 1 : 0}|${modal ? 1 : 0}`;
        if (gateRef.current !== gateKey) {
          gateRef.current = gateKey;
          console.info('[bedtime-banner] gate probeSeat|mounted|active|modal =', gateKey,
            { left: geomState.left, width: geomState.width, top: geomState.top });
        }
        if ((probeSeat && !geomState.mounted) || !active || modal) return null;
        const title = t('title');
        const marquee = t('marquee');
        // design8 full-mobile tagline: the localized tag splits on the '//'
        // separator — line 1 carries the warn glyphs ('⚠ X ⚠'), line 2 the
        // protocol name. Desktop keeps the single-line flanked .bb-tag; the
        // two forms swap per breakpoint in CSS.
        const tagParts = t('tag').split(' // ');
        return h('div', {
          ref: rootRef,
          className: 'bb-root', role: 'alert', 'aria-live': 'polite',
          // Column geometry from the probe: the band spans exactly the chat
          // column, wherever the sidebar/right editor leave it, and sits
          // below the shell chrome (tab menu) at the column's top edge.
          // Without the probe seat there is nothing to clamp against, so no
          // inline box.
          style: probeSeat
            ? {
                left: geomState.left + 'px', width: geomState.width + 'px',
                top: geomState.top + 'px',
              }
            : undefined,
        },
          h('style', null, CSS),
          h('div', { className: 'bb-shell' },
            h('div', { className: 'bb-grid', 'aria-hidden': true }),
            h('div', { className: 'bb-tape bb-tape-top', 'aria-hidden': true }),
            h('div', { className: 'bb-tape bb-tape-bot', 'aria-hidden': true }),
            h('div', { className: 'bb-scan', 'aria-hidden': true }),
            h('div', { className: 'bb-hud bb-hud-tl', 'aria-hidden': true }),
            h('div', { className: 'bb-hud bb-hud-tr', 'aria-hidden': true }),
            h('div', { className: 'bb-hud bb-hud-bl', 'aria-hidden': true }),
            h('div', { className: 'bb-hud bb-hud-br', 'aria-hidden': true }),
            h('div', { className: 'bb-body' },
              h('div', { className: 'bb-left', 'aria-hidden': true }, MOON),
              h('div', { className: 'bb-center' },
                h('div', { className: 'bb-tag' },
                  WARN,
                  t('tag'),
                  WARN),
                h('div', { className: 'bb-tag-full', 'aria-hidden': 'true' },
                  h('span', null, `⚠ ${tagParts[0]} ⚠`),
                  ...(tagParts.length > 1 ? [h('span', null, tagParts[1])] : [])),
                h('div', { className: 'bb-titlewrap' },
                  h('span', { className: 'bb-glow bb-glow-a', 'aria-hidden': true }, title),
                  h('span', { className: 'bb-glow bb-glow-b', 'aria-hidden': true }, title),
                  h('h1', { className: 'bb-title', 'data-text': title }, title)),
                h('div', { className: 'bb-marquee' },
                  h('div', { className: 'bb-marq' },
                    h('span', null, marquee),
                    h('span', { 'aria-hidden': true }, marquee),
                    h('span', { 'aria-hidden': true }, marquee),
                    h('span', { 'aria-hidden': true }, marquee),
                    h('span', { 'aria-hidden': true }, marquee),
                    h('span', { 'aria-hidden': true }, marquee),
                    h('span', { 'aria-hidden': true }, marquee),
                    h('span', { 'aria-hidden': true }, marquee)))),
              h('div', { className: 'bb-right' },
                h('div', { className: 'bb-clockgrp' },
                  h('div', { className: 'bb-recrow' },
                    h('span', { className: 'bb-rec', 'aria-hidden': true }),
                    t('rec')),
                  h('span', { className: 'bb-time', ref: timeRef }, '--:--'),
                  h('span', { className: 'bb-curfew' },
                    t('curfew'),
                    h('span', { className: 'bb-elapsed-ms', ref: msRef }, '00:00.000'),
                    h('span', { className: 'bb-elapsed-coarse', ref: coarseRef }, '00:00')))))));
      }

      ctx.slots.inject('shell.overlay', () => ctx.slots.register({
        name: 'shell.overlay', id: 'bedtime-banner.banner', locale: NS,
      }, Banner));

      // Chat-column geometry probe: a zero-layout seat inside the column whose
      // rect the top band tracks (see ColumnProbe / the geometry store above).
      // The manifest lists ui-conversation in dsh.client.inject so this slot is
      // declared before we inject; the try/catch is the failsafe — if the seat
      // is ever unavailable the band degrades to the old frame-wide placement
      // instead of hiding itself entirely.
      try {
        ctx.slots.inject('conversation.input.dock', () => ctx.slots.register({
          name: 'conversation.input.dock', id: 'bedtime-banner.probe', locale: NS,
        }, ColumnProbe));
      } catch (err) {
        probeSeat = false;
        console.warn('[bedtime-banner] chat-column probe unavailable, using frame-wide fallback:', err);
      }

      // Plugins page: the row gains a configure affordance that opens this
      // form. The controller owns the model; whileServed gates registration
      // on the settings service being up.
      const card = new BannerSettingsCardController(scope);
      ctx.effect(() => () => card.dispose(), 'bedtime-banner: settings form');
      ctx.effect(() => ctx.configForms.whileServed([NS], () => ctx.slots.inject('plugins.row.config', () => ctx.slots.register({
        name: 'plugins.row.config', key: ROW_CONFIG_KEY, locale: NS,
        inject: () => card.inject(),
      }, BannerSettingsCard))), 'bedtime-banner: settings page');
    }

    return { inject: ['slots', 'locale', 'configForms'], apply };
  },
});
