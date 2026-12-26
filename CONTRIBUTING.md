# Contributing

Start with the behavior you want to improve. A useful bug report includes
the steps, expected result, actual result, OS, CPU architecture and versions
of Soft Landing and the coding agent you used. Include the installation
method, activation mode and a minimal example.
[Report a bug](https://github.com/c0ntrix/soft-landing/issues/new/choose)
with a small redacted example. Keep private projects and task records out
of reports. See [security reporting](SECURITY.md#reporting-problems).

## Run locally

Use Node.js 22+ in the repository root. No npm dependencies are required.

```sh
node --test test/*.test.js
node src/cli.js demo
node scripts/handoff-benchmark.js
node scripts/offline-demo.js
node scripts/benchmark.js
node src/menu.js
```

The CLI demo and menu option **6** save and review files in a temporary
project. The separate `offline-demo.js` exercises supervised Codex recovery
with a simulated server. The [validation report](docs/TEST-REPORT.md) covers
signed-in tests. Obtain the account owner's permission before live use.

## Find the implementation

- `skills/codex/` contains the two Codex hook commands.
- `skills/claude/` contains the Claude Code mod.
- `skills/soft-landing/` is the complete standalone skill. Its `app/src/`
  directory holds the CLI, quota policy, storage, MCP server and optional
  controller. The top-level `src/` commands run that same code.

The plugins and standalone skill must work outside this checkout.
Use a temporary profile when testing a real installer. Keep public
examples independent of a particular home directory or account.

## Change the controller

Keep changes focused. Start with a regression test that fails for the
reported reason. For changes to pause or resume, exercise both the normal
case and an interruption. Check the saved state from a fresh process.
Keep account fixtures synthetic. See [how the controller works](docs/INTEGRATION.md).

## Change a package

Use Python 3.10+ and the target for your machine. The first build downloads
the checksum-pinned Node runtime. On Windows, use `python` for Python 3.

```sh
python3 scripts/build-release.py --platform macos-arm64
python3 scripts/verify-package.py --platform macos-arm64
```

Use `macos-x64` for Intel Macs or `windows-x64` for Windows.
The builder uses Git's file list. Add new source files to the index before
building. Review the [package checks](docs/PACKAGE-CHECK.md).

Describe what changed and list the tests and platforms you actually ran.
Do not commit credentials, downloaded runtimes, local run records or ZIPs.
