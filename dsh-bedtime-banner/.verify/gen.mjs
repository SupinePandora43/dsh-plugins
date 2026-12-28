// Throwaway: extracts the live CSS from client.js and writes a static replica
// of the banner markup for headless visual checks. Delete after verification.
import { readFileSync, writeFileSync } from 'node:fs';

const src = readFileSync(new URL('../client.js', import.meta.url), 'utf8');
const css = /const CSS = `([\s\S]*?)`;\n/.exec(src)[1];

const moon = `<svg class="bb-moon" aria-hidden="true" width="64" height="64" viewBox="0 0 72 72">
<mask id="bbMoonMask"><circle cx="36" cy="36" r="26" fill="#fff"/><circle cx="47" cy="27" r="23" fill="#000"/></mask>
<circle cx="36" cy="36" r="26" fill="#FFE81A" mask="url(#bbMoonMask)"/>
<g stroke="#FFE81A" stroke-width="2.4" stroke-linecap="round"><path d="M62 12 v8 M58 16 h8"/><path d="M10 58 v6 M7 61 h6"/></g></svg>`;

const warn = `<svg class="bb-warn" aria-hidden="true" width="12" height="11" viewBox="0 0 12 11">
<path d="M6 .8 L11.2 10.2 H.8 Z" fill="none" stroke="#FFD400" stroke-width="1.3" stroke-linejoin="round"/>
<path d="M6 3.8v3.2" stroke="#FFD400" stroke-width="1.3" stroke-linecap="round"/>
<circle cx="6" cy="8.8" r="0.8" fill="#FFD400"/></svg>`;

const marquee = 'CURFEW PROTOCOL ACTIVE · REST UNIT REQUIRED · GLAMFOXY CANNOT RESCUE YOU · ';
const spans = Array.from({ length: 8 }, (_, i) =>
  `<span${i ? ' aria-hidden="true"' : ''}>${marquee}</span>`).join('');

const html = `<!doctype html><meta charset="utf-8">
<style>${css}
/* No global box-sizing crutch: the plugin CSS must scope border-box itself. */
body{margin:0;background:#101014;}
.bb-root{position:fixed;top:0;left:0;right:0;}
</style>
<div class="bb-root" role="alert">
  <div class="bb-shell">
    <div class="bb-tape bb-tape-top" aria-hidden="true"></div>
    <div class="bb-tape bb-tape-bot" aria-hidden="true"></div>
    <div class="bb-scan" aria-hidden="true"></div>
    <div class="bb-hud bb-hud-tl" aria-hidden="true"></div>
    <div class="bb-hud bb-hud-tr" aria-hidden="true"></div>
    <div class="bb-hud bb-hud-bl" aria-hidden="true"></div>
    <div class="bb-hud bb-hud-br" aria-hidden="true"></div>
    <div class="bb-body">
      <div class="bb-left" aria-hidden="true">${moon}</div>
      <div class="bb-center">
        <div class="bb-tag">${warn}SYSTEM ALERT // CURFEW PROTOCOL${warn}</div>
        <div class="bb-titlewrap">
          <span class="bb-glow bb-glow-a" aria-hidden="true">BED TIME</span>
          <span class="bb-glow bb-glow-b" aria-hidden="true">BED TIME</span>
          <h1 class="bb-title" data-text="BED TIME">BED TIME</h1>
        </div>
        <div class="bb-marquee"><div class="bb-marq">${spans}</div></div>
      </div>
      <div class="bb-right">
        <div class="bb-recrow"><span class="bb-rec" aria-hidden="true"></span>REC</div>
        <span class="bb-time">23:06</span>
        <span class="bb-curfew">CURFEW <span class="bb-elapsed-ms">00:12.554</span><span class="bb-elapsed-coarse">00:12</span></span>
      </div>
    </div>
  </div>
</div>`;

writeFileSync(new URL('replica.html', import.meta.url), html);
console.log('replica.html written,', css.length, 'css chars');