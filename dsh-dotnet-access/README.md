# Dotnet access

Grants every sandboxed DSH agent command read-write access to the .NET data
directories on the user's machine — `~/.templateengine` (the template engine
cache) and `~/.local/share/dotnet` — so `dotnet new`, template installs, and
first-run dotnet tooling can use and populate them under every confinement
mode (read-only, workspace-write, danger-full-access is already unrestricted).

## Install

From npm (recommended):

```sh
dsh plugin add @supinepandora43/dsh-dotnet-access
```

Source: [SupinePandora43/dsh-plugins](https://github.com/SupinePandora43/dsh-plugins/tree/main/dsh-dotnet-access) (folder `dsh-dotnet-access`).

Then enable **Dotnet access** on the Plugins page (or via your plugin
manager). If `dsh-nuget-access` is installed, enable this bundle **after** it
(see [Coexistence with dsh-nuget-access](#coexistence-with-dsh-nuget-access)).

## Companion: NuGet cache access

This bundle covers the .NET data directories only. If your agent commands also
restore, build, or pack packages, install
[dsh-nuget-access](https://www.npmjs.com/package/@supinepandora43/dsh-nuget-access):

```sh
dsh plugin add @supinepandora43/dsh-nuget-access
```

It grants every sandboxed agent command read-write access to the NuGet cache
(`~/.nuget`, `$XDG_DATA_HOME/NuGet`, `$NUGET_PACKAGES`) under every confinement
mode. The two bundles are designed to coexist: this runner chains into
dsh-nuget-access's runner when that one is installed (and dsh-nuget-access
chains into `dsh-nvrun` for GPU device grants), so both grant sets survive in
the same confinement. Enable order: `dsh-nvrun` → `dsh-nuget-access` →
**Dotnet access**.

## How it works

The official `sandbox` plugin owns policy and lifecycle; this bundle supplies
only its `runnerCommand` seam (the same seam `dsh-nvrun` and `dsh-nuget-access`
use). When the provider confines a command it hands the runner the full
bwrap-dialect confinement argv; the runner:

1. parses the provider profile (`--ro-bind`, `--bind`, `--dev`, `--proc`,
   `--tmpfs`, `--unshare-pid`, `--die-with-parent`),
2. appends the dotnet data directories as read-write bind grants (later binds
   win over the read-only root bind),
3. executes the confinement itself — `bwrap`, falling back to `landlock-run` —
   so the bundle is fully self-contained with no runtime dependencies. As a
   purely additive compatibility step it chains into `dsh-nuget-access`'s
   runner when that plugin is installed (which in turn chains into `dsh-nvrun`
   when that one is installed), so NuGet and GPU device grants survive; neither
   is required and their absence changes nothing.

Granted directories (auto-detected, realpath'd):

- `~/.templateengine` (template engine cache: `dotnetcli/`, `packages/`, …)
- `$XDG_DATA_HOME/dotnet` or `~/.local/share/dotnet` (runfile discovery,
  first-run state)

Auto-detected directories are created when missing, so the write grant also
covers a fresh machine where dotnet tooling has not run yet — inside the
sandbox their parents are read-only, so the tooling could not create them
itself. A directory that cannot be created is skipped. Explicit
`DSH_DOTNET_PATHS` entries are never created; they must exist. If nothing
ends up granted the runner is a plain confinement passthrough and nothing
changes.

## Coexistence with dsh-nuget-access

Both bundles patch the same `sandbox` configuration row (`runnerCommand` and
`runnerFailureSignatures`). Cordis patches from different bundles do not merge
per-key: the bundle applied last wins on those keys. This bundle expects to be
applied **after** `dsh-nuget-access` (which expects to be applied after
`dsh-nvrun`) so that its runner chains into nuget-access's and the NuGet and
GPU grants survive; if another bundle's patch is applied last, this runner is
silently replaced and the dotnet data grants disappear. After install or any
bundle upgrade, verify with a write probe from a sandboxed shell: writing into
`~/.templateengine/` and `~/.local/share/dotnet/` must succeed while writes
outside the workspace still fail.

## Environment knobs

These knobs are read from the runner process's environment. Note that the
deployed DSH host scrubs every `DSH_*` variable from the environment it hands
to sandboxed commands and builds the runner environment itself, so through the
installed seam these knobs are inert; they take effect for programmatic
`runRunner(argv, env)` invocations (tests, embedding) and for any future host
that forwards them.

| Variable | Effect |
| --- | --- |
| `DSH_DOTNET_PATHS` | colon-separated absolute directories; replaces auto-detection |
| `DSH_DOTNET_ACCESS` | `rw` (default) or `ro` |
| `DSH_DOTNET_RUNNER` | `auto` (default), `bwrap`, `landlock`; forwarded to the chained runner's own backend knob when chaining |
| `DSH_DOTNET_BWRAP` | absolute bwrap path |
| `DSH_DOTNET_LANDLOCK_RUN` | absolute landlock-run initiator path |
| `DSH_DOTNET_CHAIN_RUNNER` | absolute path to another runner to chain into |

## Failure contract

Wrapper-owned failures print `dsh-dotnet-runner: …` to stderr and exit
125, so DSH classifies them as runner failures (the command never ran) rather
than command failures. Non-fatal notes use the `dsh-dotnet-access note:`
prefix, which never matches the fatal signature. The patch also lists the
`dsh-nuget-runner:` and `dsh-gpu-runner:` prefixes among its failure
signatures, so failures from the chained runners classify correctly while this
bundle owns the seam. One host-side caveat: signatures are matched as
case-insensitive substrings of any stderr line when the exit code is
non-zero, so command output that happens to contain `dsh-dotnet-runner:`
can be misclassified as a runner failure. This is a limitation of the host's
classification, not of the runner; all prefixes are kept distinctive to
minimize collisions.

## Limits

- Linux only (bwrap / landlock confinement).
- Only the process sandbox (bash / background jobs) is lifted; file tools
  remain governed by the permission preset.
- Grants are per-invocation: a directory that appears after the sandbox
  started is not retroactively writable.

## Author

Maintained by [SupinePandora43](https://github.com/SupinePandora43).