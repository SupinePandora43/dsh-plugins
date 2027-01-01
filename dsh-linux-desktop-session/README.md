# Linux desktop session

Injects the user's desktop session environment (`WAYLAND_DISPLAY`, `XDG_RUNTIME_DIR`, session D-Bus, XWayland `DISPLAY` + `XAUTHORITY`) into every sandboxed DSH agent command on Linux, so GUI apps — Wayland apps and X11 apps under Wine — find the running session instead of failing. The host resolves the session at activation and on every settings change; the runner re-validates the stored values per command. Linux only.

## Before / after

| **BEFORE** | **AFTER** |
| --- | --- |
| ![vkcube terminal output: the app cannot find the session and exits](preview/vkcube-before.png) | ![vkcube: the cube window on the desktop](preview/vkcube-after.png) |
| *`vkcube` from a sandboxed agent command without the session environment — the error it prints before exiting.* | *The same command with this plugin — the window appears on the desktop.* |

From npm (recommended):

```sh
dsh plugin add @supinepandora43/dsh-linux-desktop-session
```

Source: [SupinePandora43/dsh-plugins](https://github.com/SupinePandora43/dsh-plugins/tree/main/dsh-linux-desktop-session)
(folder `dsh-linux-desktop-session`).

Enable **Linux desktop session** after `dsh-nvrun` / `dsh-nuget-access` / `dsh-dotnet-access` when those are installed, so the runners chain.

## Settings (Plugins page)

Six controls on the bundle's Plugins page; every choice is volatile row config — no restart on edits:

| Control | Stored as | Default | Effect |
| --- | --- | --- | --- |
| **User** | `sessionUid` | empty (= current user) | whose session to inject, listed by name (e.g. `supine`; the uid stays the stored value). The dropdown offers only users with a **live desktop session** (a readable `/run/user/<uid>` holding a Wayland socket or the session bus), so a dead choice cannot be offered. The auto option reads `auto (supine)` — the session the host resolves for auto |
| **WAYLAND_DISPLAY** | `waylandDisplay` | empty (= auto) | the user's Wayland socket to pin, e.g. `wayland-1`; the auto option reads `auto (wayland-1)` — the selected user's lowest-numbered live socket — or `auto (none)` when the user has no sockets |
| **X11 injection** | `injectX11` | `true` | guard for the X11 side: resolve and inject `DISPLAY` / `XAUTHORITY` + the `/tmp/.X11-unix` bind; off = pure Wayland injection and the **DISPLAY** dropdown stays disabled (the stored choice survives) |
| **DISPLAY** | `display` | empty (= auto) | the X display to pin, e.g. `:1`; the dropdown lists only displays with a live socket owned by the selected session user; the auto option reads `auto (:1)` — the host-resolved display (host-environment `DISPLAY` first, else the lowest live display covered by a cookie) |
| **DBUS** | `dbus` | `true` | inject `DBUS_SESSION_BUS_ADDRESS` (the session bus); off = no D-Bus injection |
| **DSH Environment** | `hostEnv` | `true` | also set the resolved session variables in the DSH host process environment, so unconfined user-created terminals inherit them (see [DSH Environment](#dsh-environment)) |

## DSH Environment

The **DSH Environment** toggle (on by default) also sets the resolved session variables in the DSH host process's own environment. That is what lets DSH access the desktop's tools: everything DSH launches outside the sandbox — user-created terminals, the **Open In** app dialogues — finds the running session and works. Only processes opened after a change pick the values up; switching the toggle off removes exactly the variables this plugin set.

## Author

Maintained by [SupinePandora43](https://github.com/SupinePandora43).
