# Publishing prep — PREPARED ONLY, nothing published

This file documents how the publication was prepared for
[SupinePandora43](https://github.com/SupinePandora43). No publish step has been
executed; run them yourself when ready.

## Attribution (already applied)

- `package.json`: `author`, `repository`, `homepage`, `bugs` → SupinePandora43.
- `LICENSE`: copyright holder `SupinePandora43`.
- `README.md`: Author section.

## Patch ordering (install-time constraint)

This bundle and `dsh-nvrun` patch the same `sandbox` row; Cordis patches from
different bundles do not merge per-key, so the bundle applied last wins on
`runnerCommand` / `runnerFailureSignatures`. Enable this bundle **after**
`dsh-nvrun` so its runner chains into nvrun's (GPU grants survive); if nvrun's
patch is applied last, NuGet grants are silently replaced. After any install
or bundle upgrade, run the write probe: a sandboxed shell must be able to
write into `~/.nuget/packages/` while writes outside the workspace still fail.

## Steps (not executed)

1. **Repository**: done — the source lives in the
   [`dsh-plugins`](https://github.com/SupinePandora43/dsh-plugins) monorepo
   (folder `dsh-nuget-access`), and `package.json` points at it. Nothing else
   to push.
2. **npm name**: check availability with `npm view dsh-nuget-access`. If the
   unscoped name is taken, scope it to your npm handle
   (`@<handle>/dsh-nuget-access`) and update `name` in `package.json`; the
   bundle id and patch layer do not depend on the npm name.
3. **Publish**: from this directory run `npm publish --access public`.
   Note: under the DSH process sandbox the default npm cache
   (`~/.npm/_cacache`) is read-only; pass `--cache <writable-dir>` or publish
   from outside confinement.
4. **Catalog listing (optional)**: submit an entry to
   `awesome-dsh-plugin/awesome-dsh-plugin` (npm-source entry) so the bundle
   appears in the DSH plugin market index.
5. **Verify after publish**: `dsh plugin --profile <name> add dsh-nuget-access`,
   then reboot the profile and confirm a sandboxed write probe into
   `~/.nuget/packages/` succeeds.

## Tarball (prepared, not published)

`dsh-nuget-access-1.0.0.tgz`, prepared in the original workspace
(`~/Documents/deepseek-harness/default-workspace/`, not part of this repo):
7 files, 9.4 kB packed
(28.5 kB unpacked), shasum `e1b7868f668bcb56816cb66b1d7775cd38de29d3`:
`LICENSE`, `README.md`, `cordis.patch.yml`, `icon.svg`, `locale/en.json`,
`package.json`, `runner.js`. This file is deliberately excluded from the
tarball (`files` in `package.json` is explicit).
