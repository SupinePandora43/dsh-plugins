# NuGet cache access

Grants every sandboxed DSH agent command read-write access to the user's NuGet
cache, so `dotnet restore`, `dotnet build`, and `dotnet pack` can use and
populate the cache under every confinement mode (read-only, workspace-write,
danger-full-access is already unrestricted).

## Install

From npm (recommended):

```sh
dsh plugin add @supinepandora43/dsh-nuget-access
```

Source: [SupinePandora43/dsh-plugins](https://github.com/SupinePandora43/dsh-plugins/tree/main/dsh-nuget-access) (folder `dsh-nuget-access`).

Then enable **NuGet cache access** on the Plugins page (or via your plugin
manager). If `dsh-nvrun` is installed, enable this bundle **after** it (see
[Coexistence with dsh-nvrun](#coexistence-with-dsh-nvrun)).

## How it works

The official `sandbox` plugin owns policy and lifecycle; this bundle supplies
only its `runnerCommand` seam (the same seam `dsh-nvrun` uses). When the
provider confines a command it hands the runner the full bwrap-dialect
confinement argv; the runner:

1. parses the provider profile (`--ro-bind`, `--bind`, `--dev`, `--proc`,
   `--tmpfs`, `--unshare-pid`, `--die-with-parent`),
2. appends the user's NuGet cache directories as read-write bind grants
   (later binds win over the read-only root bind),
3. executes the confinement itself — `bwrap`, falling back to `landlock-run`
   — so the bundle is fully self-contained with no runtime dependencies.
   As a purely additive compatibility step it chains into `dsh-nvrun`'s
   runner when that plugin is installed, so GPU device grants survive;
   `dsh-nvrun` is never required and its absence changes nothing.

Granted directories (auto-detected, realpath'd):

- `~/.nuget` (primary cache: `packages/`, `http-cache/`, …)
- `$XDG_DATA_HOME/NuGet` or `~/.local/share/NuGet` (HTTP cache, migrations)
- `$NUGET_PACKAGES` when set (global packages folder override)

Auto-detected directories are created when missing, so the write grant also
covers a fresh machine where NuGet has not run yet — inside the sandbox their
parents are read-only, so NuGet could not create them itself. A directory
that cannot be created is skipped. Explicit `DSH_NUGET_PATHS` entries are
never created; they must exist. If nothing ends up granted the runner is a
plain confinement passthrough and nothing changes.

## Coexistence with dsh-nvrun

Both bundles patch the same `sandbox` configuration row (`runnerCommand` and
`runnerFailureSignatures`). Cordis patches from different bundles do not merge
per-key: the bundle applied last wins on those keys. This bundle expects to be
applied **after** `dsh-nvrun` so that its runner chains into nvrun's and the
GPU device grants survive; if nvrun's patch is applied last, this runner is
silently replaced and NuGet grants disappear. After install or any bundle
upgrade, verify with a write probe from a sandboxed shell: writing into
`~/.nuget/packages/` must succeed while writes outside the workspace still
fail.

## Environment knobs

These knobs are read from the runner process's environment. Note that the
deployed DSH host scrubs every `DSH_*` variable from the environment it hands
to sandboxed commands and builds the runner environment itself, so through the
installed seam these knobs are inert; they take effect for programmatic
`runRunner(argv, env)` invocations (tests, embedding) and for any future host
that forwards them.

| Variable | Effect |
| --- | --- |
| `DSH_NUGET_PATHS` | colon-separated absolute directories; replaces auto-detection |
| `DSH_NUGET_ACCESS` | `rw` (default) or `ro` |
| `DSH_NUGET_RUNNER` | `auto` (default), `bwrap`, `landlock`; forwarded to nvrun's own knob when chaining |
| `DSH_NUGET_BWRAP` | absolute bwrap path |
| `DSH_NUGET_LANDLOCK_RUN` | absolute landlock-run initiator path |
| `DSH_NUGET_CHAIN_RUNNER` | absolute path to another runner to chain into |

## Failure contract

Wrapper-owned failures print `dsh-nuget-runner: …` to stderr and exit 125, so
DSH classifies them as runner failures (the command never ran) rather than
command failures. Non-fatal notes use the `dsh-nuget-access note:` prefix,
which never matches the fatal signature. One host-side caveat: signatures are
matched as case-insensitive substrings of any stderr line when the exit code
is non-zero, so command output that happens to contain `dsh-nuget-runner:` can
be misclassified as a runner failure. This is a limitation of the host's
classification, not of the runner; both prefixes are kept distinctive to
minimize collisions.

## Limits

- Linux only (bwrap / landlock confinement).
- Only the process sandbox (bash / background jobs) is lifted; file tools
  remain governed by the permission preset.
- Grants are per-invocation: a directory that appears after the sandbox
  started is not retroactively writable.

## Author

Maintained by [SupinePandora43](https://github.com/SupinePandora43).