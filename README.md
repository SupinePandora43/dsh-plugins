# dsh-plugins

DeepSeek Harness (DSH) plugins by [SupinePandora43](https://github.com/SupinePandora43).

A monorepo of DSH plugin bundles — one self-contained plugin per top-level folder.

## Plugins

| Folder | npm package | What it does | Scope |
| --- | --- | --- | --- |
| [`dsh-mobile-enter-newline`](dsh-mobile-enter-newline) | [`@supinepandora43/dsh-mobile-enter-newline`](https://www.npmjs.com/package/@supinepandora43/dsh-mobile-enter-newline) | On Android/iOS browsers, pressing **Enter** in the message composer inserts a line break instead of sending. Desktop, Ctrl/Cmd+Enter, send button, and IME composition are unaffected. | Web GUI (client plugin) |
| [`dsh-nuget-access`](dsh-nuget-access) | [`@supinepandora43/dsh-nuget-access`](https://www.npmjs.com/package/@supinepandora43/dsh-nuget-access) | Grants every sandboxed agent command read-write access to the user's NuGet cache (`~/.nuget`, …) under every confinement mode, via the sandbox `runnerCommand` seam. Linux only. | Sandbox runner (host bundle) |
| [`dsh-dotnet-access`](dsh-dotnet-access) | [`@supinepandora43/dsh-dotnet-access`](https://www.npmjs.com/package/@supinepandora43/dsh-dotnet-access) | Grants every sandboxed agent command read-write access to the .NET data directories (`~/.templateengine`, `~/.local/share/dotnet`) under every confinement mode, via the sandbox `runnerCommand` seam; chains into `dsh-nuget-access` / `dsh-nvrun` when installed so their grants survive. Linux only. | Sandbox runner (host bundle) |
| [`dsh-linux-desktop-session`](dsh-linux-desktop-session) | `@supinepandora43/dsh-linux-desktop-session` (not yet published) | Injects the user's desktop session environment (`WAYLAND_DISPLAY`, `XDG_RUNTIME_DIR`, session D-Bus bus, XWayland `DISPLAY` + `XAUTHORITY` cookie) into every sandboxed agent command and bind-mounts the XDG runtime dir, so GUI apps — Wayland apps and X11 apps under Wine — launched from agent commands find the running session; resolves sockets/cookies in the host process at activation and settings commits — never hardcodes names — and injects the stored values per command, a settings page on its Plugins entry (session user, Wayland socket, X11 display — every auto option shows the value it resolves to — D-Bus / X11 toggles, DSH Environment projection for user-created terminals), chains into `dsh-dotnet-access` / `dsh-nuget-access` / `dsh-nvrun` when installed. Linux only. | Sandbox runner (host bundle) |
| [`dsh-bedtime-banner`](dsh-bedtime-banner) | [`@supinepandora43/dsh-bedtime-banner`](https://www.npmjs.com/package/@supinepandora43/dsh-bedtime-banner) | Flashes an animated neon FNAF: Security Breach-style warning banner across the top of the Web GUI during the bedtime window (23:00–06:00 local by default; `bedtimeStart` / `bedtimeEnd` row config). Confined to the session chat column (never overlays the sidebar or right editor; hidden on any other main panel). Never blocks input on desktop or mobile: ignores pointers, hides while a dialog is open. | Web GUI (client plugin) |

## Install

Each plugin is a DSH bundle; install it with the plugin manager or the CLI:

```sh
# from npm
dsh plugin add <package-name>

# from a local checkout of this repo
dsh plugin add /path/to/dsh-plugins/<folder>
```

Then enable the plugin on the Plugins page (or via your plugin manager).

- **dsh-mobile-enter-newline**: `dsh plugin add @supinepandora43/dsh-mobile-enter-newline`,
  then refresh the Web GUI.
- **dsh-bedtime-banner**: `dsh plugin add @supinepandora43/dsh-bedtime-banner`,
  then refresh the Web GUI. The curfew window is row config
  (`bedtimeStart` / `bedtimeEnd`, 24-hour `HH:MM`, default `23:00`–`06:00`)
  with a settings form on the Plugins page — saves apply live, no reload; the
  same keys can also be set in a profile patch layer and picked up on the next
  page load — see
  [Configuration](dsh-bedtime-banner/README.md#configuration). The banner copy
  follows the GUI Language preference, or can be pinned with the `locale`
  setting (`auto`, `en`, `ru`). The banner is session-chat-only: it hides
  whenever a main panel other than the conversation view is open (settings,
  plugin manager, pinned panels) and returns with the chat.
- **dsh-nuget-access**: `dsh plugin add @supinepandora43/dsh-nuget-access`.
  If `dsh-nvrun` is installed, enable this bundle *after* it (see the
  [coexistence notes](dsh-nuget-access/README.md#coexistence-with-dsh-nvrun)).
- **dsh-dotnet-access**: `dsh plugin add @supinepandora43/dsh-dotnet-access`.
  If `dsh-nuget-access` is installed, enable this bundle *after* it (see the
  [coexistence notes](dsh-dotnet-access/README.md#coexistence-with-dsh-nuget-access)).
- **dsh-linux-desktop-session**: not published to npm yet — install from this
  checkout: `dsh plugin add /path/to/dsh-plugins/dsh-linux-desktop-session`.
  Enable it *after* `dsh-nvrun` / `dsh-nuget-access` / `dsh-dotnet-access`
  when those are installed, so the runners chain and every grant set
  survives. No session running → plain passthrough; the Wayland socket hands
  screen-capture/input powers to sandboxed commands, so enable it
  deliberately. Its Plugins-page settings page picks the session user,
  Wayland socket, and X11 display — every auto option shows the value it
  resolves to — and toggles D-Bus / X11 injection. See the
  [README](dsh-linux-desktop-session/README.md).

Each folder's own README documents behavior and limitations.

## Repository conventions

- One plugin per top-level folder; each folder is self-contained
  (`package.json`, `cordis.patch.yml`, `README.md`, `LICENSE`, assets).
- `package.json` metadata (`repository`, `homepage`, `bugs`) points at this
  repo, with `repository.directory` set to the plugin's folder.

## License

MIT — see each plugin's `LICENSE`.