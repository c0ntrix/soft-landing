# Verify a download

Download a **ZIP** and the matching **.zip.sha256** file from the
[same release](https://github.com/c0ntrix/soft-landing/releases). Put the two
files together. Open a terminal in that folder and use the exact ZIP filename
in place of `FILE.zip`.

**macOS**

```sh
tr -d '\r' < FILE.zip.sha256 | shasum -a 256 -c -
```

Look for `OK` beside the correct filename. The first command handles
Windows line endings in checksum files. It leaves both files intact.

**Linux**

```sh
tr -d '\r' < FILE.zip.sha256 | sha256sum -c -
```

Look for `OK` beside the correct filename.

**Windows PowerShell**

```powershell
$zip = 'FILE.zip'
$expected = (Get-Content -LiteralPath "$zip.sha256" -Raw).Split(' ')[0]
(Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash -eq $expected
```

Look for `True`. If a file is missing or the digest differs, stop. Check that
both files are from the same version and download them again.

## Check the build origin

A matching checksum detects damage. To verify where the ZIP was built,
use a signed-in [GitHub CLI](https://cli.github.com/manual/gh_attestation_verify).

```sh
gh attestation verify FILE.zip --repo c0ntrix/soft-landing
```

Check the signing workflow and source revision against the release tag.
GitHub documents [what a build attestation establishes](https://docs.github.com/en/actions/security-for-github-actions/using-artifact-attestations/using-artifact-attestations-to-establish-provenance-for-builds).

Extract the verified ZIP into an empty folder.

- **Skill** · Copy the entire [skill folder](../INSTALLATION.md#manual-installation)
  to your agent’s directory. It requires Node.js 22+.
- **Desktop** · Use [OPEN or INSTALL](../INSTALLATION.md#2-open-the-menu).
  The launchers and installers are unsigned. Review [what they change](../SECURITY.md).
- **Source** · Use the rebuild instructions below.

## Rebuild from source

Use a Git checkout at the matching tag or the release asset ending in
`-source.zip`. GitHub's automatic source archives lack both Git metadata
and the file list used by the builder. See [Contributing](../CONTRIBUTING.md)
for the commands.

The builder checks [Node.js 24.24.0 LTS](https://nodejs.org/en/blog/release/v24.24.0)
against pinned [SHA-256 digests](https://nodejs.org/dist/v24.24.0/SHASUMS256.txt).
It includes the runtime and license notices, normalizes line endings and
records every packaged file in `CONTENTS.sha256.json`. The source ZIP
includes `SOURCE-FILES.json`. Rebuilding it ignores unrelated local notes.

## What gets tested

The [package workflow](https://github.com/c0ntrix/soft-landing/actions/workflows/release.yml)
requires Linux offline tests and package checks on Windows x64,
macOS Apple silicon and macOS Intel. Each native package job
builds its ZIP, verifies the manifest and exercises both launch paths.
The workflow checks local documentation paths inside the archives.
It also tests the portable skill separately from the desktop
install. It saves a draft in a plain folder, edits it and creates a
receipt. A fresh process finds the task by goal. The JSON review and
offline picker must both report the edit and the new receipt.

- Reject damaged files and a truncated installer. Preserve an existing skill,
  its backup and unrelated shortcuts on update.
- Run **OPEN** without installing. Try the offline example and check that
  the local MCP server lists all three tools. Reject damaged app files
  and profiles that mix settings from extracted and installed copies.
- Run **INSTALL** in a temporary profile. Launch the menu and CLI with the
  bundled runtime. Check paths with spaces, non-ASCII characters, moved
  profile aliases and a missing Codex executable.
- Use a scripted app-server to start, save and resume a task. Ensure
  the offline preview works without access to a real account.

The [validation report](TEST-REPORT.md) covers separate signed-in tests.
