// design10 verification harness: renders the SHIPPED runtime CSS (extracted
// verbatim from ../../dsh-bedtime-banner/client.js) around a static clone of
// the runtime banner tree (client.js Banner() markup), at phone widths, so the
// design9 mobile port can be eyeballed without the live GUI (401 auth).
// Usage: node make-verify.mjs   -> writes verify-392.html / verify-575.html
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const src = readFileSync(join(here, '..', '..', 'dsh-bedtime-banner', 'client.js'), 'utf8');
const css = src.match(/const CSS = `([\s\S]*?)`;\n/)[1];

const TITLE = 'BED TIME';
const TAG = 'SYSTEM ALERT // CURFEW PROTOCOL';
const MARQUEE = 'CURFEW PROTOCOL ACTIVE · REST UNIT REQUIRED · GLAMFOXY CANNOT RESCUE YOU · ';
const marq = Array.from({ length: 8 }, (_, i) =>
  `<span${i ? ' aria-hidden="true"' : ''}>${MARQUEE}</span>`).join('');

const tree = (w) => `
<div class="bb-root" role="alert" style="left:0;top:40px;width:${w}px">
  <div class="bb-shell">
    <div class="bb-tape bb-tape-top" aria-hidden="true"></div>
    <div class="bb-tape bb-tape-bot" aria-hidden="true"></div>
    <div class="bb-scan" aria-hidden="true"></div>
    <div class="bb-hud bb-hud-tl" aria-hidden="true"></div>
    <div class="bb-hud bb-hud-tr" aria-hidden="true"></div>
    <div class="bb-hud bb-hud-bl" aria-hidden="true"></div>
    <div class="bb-hud bb-hud-br" aria-hidden="true"></div>
    <div class="bb-body">
      <div class="bb-left" aria-hidden="true">
        <svg class="bb-moon" aria-hidden="true" width="54.5" height="49" viewBox="5.8 10 61.4 55.2">
          <mask id="mm"><rect x="0" y="0" width="80" height="80" fill="#fff"/>
          <circle cx="52" cy="26" r="24" fill="#000"/></mask>
          <circle cx="36" cy="37" r="26" fill="#FFE81A" mask="url(#mm)"/>
        </svg>
      </div>
      <div class="bb-center">
        <div class="bb-tag"><svg class="bb-warn" width="12" height="11" viewBox="0 0 12 11"><path d="M6 0 12 11H0Z" fill="#FFD400"/></svg>${TAG}<svg class="bb-warn" width="12" height="11" viewBox="0 0 12 11"><path d="M6 0 12 11H0Z" fill="#FFD400"/></svg></div>
        <div class="bb-titlewrap">
          <span class="bb-glow bb-glow-a" aria-hidden="true">${TITLE}</span>
          <span class="bb-glow bb-glow-b" aria-hidden="true">${TITLE}</span>
          <h1 class="bb-title" data-text="${TITLE}">${TITLE}</h1>
        </div>
        <div class="bb-marquee"><div class="bb-marq">${marq}</div></div>
      </div>
      <div class="bb-right">
        <div class="bb-recrow"><span class="bb-rec" aria-hidden="true"></span>REC</div>
        <span class="bb-time">23:29</span>
        <span class="bb-curfew">CURFEW<span class="bb-elapsed-ms" style="display:none">00:00.000</span><span class="bb-elapsed-coarse">54:03</span></span>
      </div>
    </div>
  </div>
</div>`;

for (const w of [392, 575]) {
  writeFileSync(join(here, `verify-${w}.html`), `<!doctype html>
<html><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>
  html,body{margin:0;background:#0b0d12;}
  body{min-height:240px;}
  .ghost{position:absolute;left:0;top:100px;right:0;padding:14px 18px;color:#8b93a7;
    font:14px/1.5 system-ui;}
  .ghost .msg{max-width:82%;background:#161a22;border-radius:12px;padding:10px 14px;
    display:inline-block;}
</style>
<style>
${css}
</style>
</head><body>
${tree(w)}
<div class="ghost"><span class="msg">Curfew window is open. Tap-through enabled — the strip is decoration, not a wall.</span></div>
</body></html>
`);
}
console.log('wrote verify-392.html verify-575.html');