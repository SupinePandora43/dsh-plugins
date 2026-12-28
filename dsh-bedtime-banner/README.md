# Bedtime banner

A neon, FNAF: Security Breach-style warning banner — glowing yellow and black,
flashing hazard tape, glitching title — that takes over the top of the DeepSeek
Harness Web GUI while it is **bedtime** (23:00–06:00 local by default). It
never blocks any input, on desktop or on mobile.

## Preview

![Desktop: curfew strip across the top of the Web GUI](preview/desktop.png)

*Desktop — hazard tape, glowing title, live clock and curfew stopwatch, alert
ticker; the conversation underneath stays fully interactive.*

![Mobile: full-variant curfew strip](preview/mobile.png)

*Mobile (≤639 px), the full variant: the two-line
`⚠ SYSTEM ALERT ` / `CURFEW PROTOCOL` tagline, the larger moon and clock
column, fine-scale hazard tape, neon grid and scanlines. Tap-through overlay:
nothing is blocked.*

## Install

From npm (recommended):

```sh
dsh plugin add @supinepandora43/dsh-bedtime-banner
```

Source: [SupinePandora43/dsh-plugins](https://github.com/SupinePandora43/dsh-plugins/tree/main/dsh-bedtime-banner)
(folder `dsh-bedtime-banner`).

Then enable **Bedtime banner** on the Plugins page (or via your plugin manager)
and refresh the Web GUI.

## What it does

- Shows an animated curfew banner across the top of the frame during the
  bedtime window: hazard-tape bands drifting in opposite directions, a
  scanline wash, a glowing `BED TIME` title with a magenta/cyan glitch burst
  every few seconds, a live local clock, a curfew stopwatch counting up from
  the window start, and a scrolling alert ticker.
- **Desktop**: full-width strip with the moon on the left, centered tag,
  title and ticker, and the `REC` light, clock and curfew stopwatch
  (`MM:SS.SSS`, milliseconds ticking) in a column on the right.
- **Mobile** (≤639 px): the full variant of the design — two-line
  `SYSTEM ALERT` / `CURFEW PROTOCOL` tagline with the warn glyph on the first
  line only, fine-scale hazard tape, neon grid and drifting scanlines, the red
  `REC` light and clock digits forming one anchored group with the coarse
  `MM:SS` stopwatch pinned to its right edge and free to grow leftward
  (`H:MM:SS` past one hour and long locale labels included — no readout can
  stretch the group), and the glitch switches to a whole-copy opacity flash
  (no clip-path repaints, no blend groups) to keep phones smooth.
- **Never blocks input**: the banner layer is `pointer-events: none` end to
  end, so clicks, taps, drags and scrolls pass through everywhere. It contains
  no focusable element, traps nothing, and calls no `preventDefault`.
- Hides itself while a dialog is open (`role="dialog"` / `role="alertdialog"`
  present) and reappears when the dialog closes.
- Respects `prefers-reduced-motion`: every animation stops and the stopwatch
  falls back to a plain `MM:SS` readout.
- Visible copy is routed through the Client locale service (English and
  Russian dictionaries ship; add locales by extending `client.js`).

## Configuration

The three settings are available in the Web GUI on the **Plugins** page: open
the `@supinepandora43/dsh-bedtime-banner` bundle and its `bedtime-banner` row
carries a configure control that opens the form (curfew start, curfew end,
banner language). All three fields are `volatile`: saving commits into the
running row, and the banner adopts the new window — and the new copy language
— immediately, without a restart or a page reload. The form validates 24-hour
`HH:MM` times and the shipped locale ids before saving, and each field has a
Reset control that drops it back to the default.

The same values can be set from the profile patch layer (for example
`~/.dsh/profiles/<profile>/cordis.patch.yml`); a patch with
an `id` and no `insert` replaces the row's `config` wholesale:

```yml
- id: bedtime-banner
  config:
    bedtimeStart: '23:00'
    bedtimeEnd: '06:00'
    # locale: 'ru'  # 'auto' (the default) follows the GUI Language preference
```

| Key | Default | Meaning |
|---|---|---|
| `bedtimeStart` | `23:00` | Window start, local time, 24-hour `HH:MM` |
| `bedtimeEnd` | `06:00` | Window end, local time, 24-hour `HH:MM` |
| `locale` | `auto` | Banner copy language: `auto` follows the GUI Language preference; a shipped locale id pins it |

- The window wraps past midnight when `bedtimeStart` is later than
  `bedtimeEnd` (the default does: 23:00 → 06:00).
- Values are validated at the schema edge (`HH:MM` pattern, locale id list) and
  again at resolution: a malformed patch value warns on activation and falls
  back to the default instead of flashing at the wrong time; a malformed GUI
  entry is rejected by the form before it can save.
- `locale` accepts `auto` (case-insensitive) or one of the bundled locale ids
  — the basenames of `locale/*.json` (`en`, `ru` in this release); any other
  id is rejected with the accepted list.
- A GUI save applies live; a profile-patch edit takes effect on the next page
  load — refresh the Web GUI after editing the patch by hand.

## How it works

The bundle is a Web client plugin (`dsh.client`, platform `web`). The host half
(`index.js`) exports a `Config` schema whose three `volatile` fields are what
the Web GUI settings form edits; it resolves the window and locale tolerantly
and pushes a `global` row on every `webserver/index-inject` render, which the
Web server renders into the index head as
`globalThis.__DSH_BEDTIME_BANNER__ = {…}` ahead of the client modules; the
client falls back to 23:00–06:00 when the global is absent. The client
subscribes to the row's config scope (`ctx.configForms.get`), so a GUI save
re-times the running banner live, and registers its settings card into
`plugins.row.config` under `<package>#bedtime-banner`. The banner itself is a
lazy factory into the root-scoped `shell.overlay` list slot (declared by
`@deepseek-ai/dsh-client-ui-layout`, which the manifest lists in
`dsh.client.inject` so activation is ordered after it) and registers its
dictionaries with `ctx.locale.register`. Scope is session-chat only, and the
band is confined to the chat column: alongside the overlay registration the
client injects a zero-layout probe (`display:contents`, no box, no dock gap)
into `conversation.input.dock`, which measures its parent — the dock's
full-width entry container inside the chat column — and publishes the rect to
a small module store; the banner applies it as inline `left`/`width` (tracked
via `ResizeObserver` + window `resize`) so the frame-wide overlay layer never
spills over the sidebar or the right editor. While the probe is unmounted
(any other main panel, settings, or no session chat) `mounted` is false and
the banner renders nothing. The manifest therefore lists
`@deepseek-ai/dsh-client-ui-conversation` in `dsh.client.inject` (the slot's
declaring plugin — same dependency external dock contributors such as the
forge bundle list), and two failsafes keep a broken seat from hiding the
banner: an inject `try/catch` plus a 3-second check that flips to the old
frame-wide placement when the chat column is on screen yet the seat never
reported. All timers live in the component and are cleared on unmount; the
slot registrations are disposed with the owner.
Accessibility: the banner root is `role="alert"` with `aria-live="polite"`,
and decorative layers are `aria-hidden`.

## Limitations

- The window and language are live-tunable (GUI form or patch layer); the tick
  rates stay constants in `client.js`.
- While `locale` is pinned to a shipped id, the banner copy ignores GUI
  language switches until it is set back to `auto`; the pinned path still
  falls back to English per key.
- "A dialog is open" is detected by looking for an open `role="dialog"` /
  `role="alertdialog"` in the document; a custom surface that does not use
  those roles will not hide the banner.
- The banner floats at `z-index: 55`; if a future host surface needs to paint
  above it unconditionally, it should set its own layering.
- The millisecond stopwatch repaints text at ~47 ms while the window is open
  (desktop only); mobile shows whole seconds.

## License

[MIT](LICENSE) © SupinePandora43