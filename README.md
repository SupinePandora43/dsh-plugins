# dsh-plugins

DeepSeek Harness (DSH) plugins by [SupinePandora43](https://github.com/SupinePandora43).

A monorepo of DSH plugin bundles — one self-contained plugin per top-level folder.

## Plugins

| Folder | npm package | What it does | Scope |
| --- | --- | --- | --- |
| [`dsh-mobile-enter-newline`](dsh-mobile-enter-newline) | [`@supinepandora43/dsh-mobile-enter-newline`](https://www.npmjs.com/package/@supinepandora43/dsh-mobile-enter-newline) | On Android/iOS browsers, pressing **Enter** in the message composer inserts a line break instead of sending. Desktop, Ctrl/Cmd+Enter, send button, and IME composition are unaffected. | Web GUI (client plugin) |
| [`dsh-nuget-access`](dsh-nuget-access) | `@supinepandora43/dsh-nuget-access` *(publication prepared, not yet published)* | Grants every sandboxed agent command read-write access to the user's NuGet cache (`~/.nuget`, …) under every confinement mode, via the sandbox `runnerCommand` seam. Linux only. | Sandbox runner (host bundle) |

## Install

Each plugin is a DSH bundle; install it with the plugin manager or the CLI:

```sh
# from npm (once published)
dsh plugin add <package-name>

# from a local checkout of this repo
dsh plugin add /path/to/dsh-plugins/<folder>
```

Then enable the plugin on the Plugins page (or via your plugin manager).

- **dsh-mobile-enter-newline**: `dsh plugin add @supinepandora43/dsh-mobile-enter-newline`,
  then refresh the Web GUI.
- **dsh-nuget-access** (`@supinepandora43/dsh-nuget-access`): not on npm yet —
  install from this folder. If `dsh-nvrun` is installed, enable this bundle
  *after* it (see the
  [coexistence notes](dsh-nuget-access/README.md#coexistence-with-dsh-nvrun)).

Each folder's own README documents behavior, limitations, and publishing state.

## Repository conventions

- One plugin per top-level folder; each folder is self-contained
  (`package.json`, `cordis.patch.yml`, `README.md`, `LICENSE`, assets).
- `package.json` metadata (`repository`, `homepage`, `bugs`) points at this
  repo, with `repository.directory` set to the plugin's folder.
- `PUBLISHING.md` (where present) is publication-prep documentation — notes
  for publishing, not executed steps.

## License

MIT — see each plugin's `LICENSE`.