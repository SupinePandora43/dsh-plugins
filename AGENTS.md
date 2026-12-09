# AGENTS.md

Guidance for AI agents working in this repository.

## Keep README.md in sync — required

The root [README.md](README.md) is the index of every project in this repo.
**Whenever you add, remove, rename, or materially change a plugin** (folder
name, npm package name, description, install method, platform scope,
publication status), update the root README.md **in the same change**:

- the plugin table (folder, npm package, description, scope), and
- any per-plugin notes below it (install commands, publication state).

Never leave the README describing a plugin that no longer exists, or missing
one that does. If you cannot tell whether a change is "material", update the
README anyway — a slightly stale README is worse than a redundant one.

## Repository layout

- One self-contained DSH bundle per top-level folder:
  `package.json`, `cordis.patch.yml`, `README.md`, `LICENSE`, plus assets
  (`icon.svg`, `locale/`, source files).
- `package.json` `repository` / `homepage` / `bugs` fields point at this repo
  (`SupinePandora43/dsh-plugins`), with `repository.directory` set to the
  plugin's folder. Keep them pointing here when moving or renaming folders.
- `PUBLISHING.md` (where present) documents publication prep only — nothing
  in it has been executed. Keep it truthful about the current publish state.

## Conventions

- Commit subjects lead with the plugin name, e.g.
  `NuGet cache access: …`, `Mobile Enter newline: …`.
- Do not publish to npm or create/modify remote repositories unless the user
  explicitly asks in the current conversation.