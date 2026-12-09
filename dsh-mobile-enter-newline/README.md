# Mobile Enter newline

On mobile browsers (Android, iPhone, iPad), pressing **Enter** in the message
composer inserts a **line break** instead of sending the message.

## Install

From npm (recommended):

```sh
dsh plugin add @supinepandora43/dsh-mobile-enter-newline
```

Source: [SupinePandora43/dsh-plugins](https://github.com/SupinePandora43/dsh-plugins/tree/main/dsh-mobile-enter-newline)
(folder `dsh-mobile-enter-newline`).

Then enable **Mobile Enter newline** on the Plugins page (or via your plugin
manager) and refresh the Web GUI.

## What it does

- Intercepts the Enter **keyboard key press** (`keydown`), so it behaves the
  same regardless of how the soft keyboard labels the key ("New line",
  "Return", "Send", …). Keyboards that write a newline without a key event
  never reach the submit path anyway, so no text-level handling is needed.
- Desktop behavior is unchanged: Enter still sends, Shift+Enter still inserts
  a line break.
- On mobile, Ctrl+Enter / Cmd+Enter (accelerated send) and the send button
  keep working.
- IME composition (Chinese, Japanese, Korean, emoji candidates) is never
  interrupted: an Enter that confirms or picks a candidate is left to the
  browser, including the short window after `compositionend`.

## How it works

At the document capture phase, a plain Enter keydown inside the composer
(Lexical root `[data-composer-input]`, only while it is editable) gets a
shadow `shiftKey=true` own-property. The event then flows through the
composer's existing Shift+Enter path: the keymap's Enter handler returns
without submitting, and the plain-text default inserts the line break. No
Harness Client package is imported; the script only attaches DOM listeners
and removes them again when the plugin is disabled or replaced.

## Limitations

- The soft keyboard may still label the key "Send" or "Return" while it
  inserts a line break — that label is controlled by the platform/browser,
  not by the app.
- With the slash-command or mention menu open on mobile, Enter no longer
  picks the highlighted item (it inserts a line break instead); use the tap
  to select. Desktop Shift+Enter behaves the same way.
- The busy-state send-queue/steer setting is unreachable via Enter on
  mobile (the send button is unaffected).
- Devices that report a mobile user agent (e.g. a tablet with a physical
  keyboard) are treated as mobile, matching the app's own mobile detection.
- If a browser engine refuses to shadow the `shiftKey` property, the event
  is left untouched and the composer keeps its stock behavior.

## License

[MIT](LICENSE) © SupinePandora43

Tested with DeepSeek Harness 0.2.2 (Web GUI).