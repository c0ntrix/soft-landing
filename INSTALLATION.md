# Install Soft Landing

You can try the menu offline. To run real tasks, you need
[Codex](https://learn.chatgpt.com/docs/codex/cli) signed in with ChatGPT.
Soft Landing includes Node.js and runs under your user account.

## 1. Download your ZIP

Choose the [beta 2](https://github.com/c0ntrix/soft-landing/releases/tag/v0.2.0-beta.2) ZIP for your computer.
To [verify the download](docs/PACKAGE-CHECK.md), save the matching SHA-256 file too.

| Platform ZIP | Checksum |
| --- | --- |
| [Apple silicon Mac](https://github.com/c0ntrix/soft-landing/releases/download/v0.2.0-beta.2/soft-landing-0.2.0-beta.2-macos-arm64.zip) | [SHA-256](https://github.com/c0ntrix/soft-landing/releases/download/v0.2.0-beta.2/soft-landing-0.2.0-beta.2-macos-arm64.zip.sha256) |
| [Intel Mac](https://github.com/c0ntrix/soft-landing/releases/download/v0.2.0-beta.2/soft-landing-0.2.0-beta.2-macos-x64.zip) | [SHA-256](https://github.com/c0ntrix/soft-landing/releases/download/v0.2.0-beta.2/soft-landing-0.2.0-beta.2-macos-x64.zip.sha256) |
| [Windows (64-bit Intel or AMD)](https://github.com/c0ntrix/soft-landing/releases/download/v0.2.0-beta.2/soft-landing-0.2.0-beta.2-windows-x64.zip) | [SHA-256](https://github.com/c0ntrix/soft-landing/releases/download/v0.2.0-beta.2/soft-landing-0.2.0-beta.2-windows-x64.zip.sha256) |

On a Mac, check **Apple menu → About This Mac**. The
[bundled runtime](https://github.com/nodejs/node/blob/v24.24.0/BUILDING.md#supported-platforms)
requires macOS 13.5+ or Windows 10+. Codex may require a newer system.
Windows ARM is unsupported. The source archives are for development.

## 2. Install and try it

1. **Extract the entire ZIP into a new folder.** Double-click it on Mac or
   choose **Extract All** on Windows. [Updating an existing install?](#update)
2. Open **INSTALL.command** on Mac or **INSTALL.cmd** on Windows. The installer
   checks the bundled runtime and skill files, then adds a **Soft Landing**
   launcher to your desktop. It runs offline without administrator rights.
3. Open **Soft Landing**. In the second beta, choose **6 · View a paused
   example**. Look for an edited draft, a missing outline and an unconfirmed
   review request. The example uses a temporary folder and no quota.
4. Choose **1 · Check setup** when you're ready to connect. If needed, use
   **5 · Sign in with ChatGPT**. Setup reads quota without a model call.
   A working setup can still be waiting for quota.

The installers are unsigned. Review [what they change](SECURITY.md) before
running them. For a custom Codex profile, launch the installer from a shell
with the intended absolute `CODEX_HOME` set. The launcher remembers this path.

## 3. Start and return

Choose **3 · Start a new task**. Paste your project's full path. Try a small
task in a disposable project first.

```text
Read the README and list the commands used to run tests.
Do not edit any files.
```

Type a single `.` on its own line to finish, or `/cancel` to go back.
Press Enter for the default [quota settings](docs/CLI.md#configuration).
Check the project, settings and task, then type `y`. This starts a separate
Codex task and uses your quota. Leave the window open. Press **Ctrl+C** once
to request a checkpoint and pause.

To return, choose **4 · View or resume a saved task** and the same project.
Select your task and check the recorded progress, changed files and uncertain
actions. Press `q` for a live quota check, `y` to resume, or Enter to go back.

You can also open a new Codex chat and ask
`Use $soft-landing to review my saved tasks in this project.`

## Update

1. Stop active tasks. Use the same Codex profile as before.
2. Move the installed `soft-landing` folder **outside** the `skills` directory
   as a backup. Move aside only the desktop launcher for this installation.
3. Extract the new download into an empty folder and run its installer.
   Check the version at the top of the menu. Choose **4** to review an old task
   before discarding the backup.
4. Once you resume a task in beta 2, keep using beta 2 or later for that
   task. Beta 1 can miss pending instructions and recovery warnings.
   It also cannot read weekday settings.

| What | Default location |
| --- | --- |
| Mac skill | `~/.codex/skills/soft-landing` |
| Windows skill | `%USERPROFILE%\.codex\skills\soft-landing` |
| Custom profile | `<CODEX_HOME>/skills/soft-landing` |
| Desktop launcher | `Soft Landing.command` on Mac or `Soft Landing.lnk` on Windows |
| Task records | `<project>/.soft-landing/` |

Keep project records private. In older projects [check Git tracking](SECURITY.md)
before staging files. The new ignore rule is added on first start or resume.

## Uninstall

Stop active tasks and remove the installed skill folder and its launcher.
This leaves Codex, your sign-in and project records intact. Delete a project's
records separately only when you no longer need its checkpoints.

## Troubleshooting

- **No desktop launcher.** The installer leaves existing files alone and
  prints a command to open the menu. Use it if a shortcut already exists.
- **Mac blocks the installer.** Review the source and follow
  [Apple's per-file guidance](https://support.apple.com/en-us/102445) only if
  you trust the file. If extraction dropped execute permissions, type
  `/bin/bash ` in Terminal, drag `INSTALL.command` after the space and press Enter.
- **Codex missing.** Check [executable discovery](docs/CLI.md#codex-discovery).
  Restart Codex if the new skill does not appear.
- **Account or profile mismatch.** Return to the original ChatGPT account,
  workspace and Codex profile. You can still review the task offline.

## For Codex performing installation

Use this repository's [releases list](https://github.com/c0ntrix/soft-landing/releases)
including prereleases. Match the OS and CPU. Download the platform ZIP and
its `.zip.sha256` file from the same release. Compare SHA-256 before extraction.
If either file is missing or the digest differs, stop and report the problem.
Copying the source skill alone omits the controller and runtime.

Inspect the installer and `soft-landing/install.cjs` in the extracted folder.
For an authorized install, run `/bin/bash ./install.sh` on Mac or
`powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\install.ps1`
on Windows. These entry points skip the closing prompt. Preserve existing
installations and unrelated shortcuts. Report the installed path and version.

For an offline install, use the [installed CLI](docs/CLI.md#installed-commands)
with `--version`. For a live setup check, use `doctor --json` and distinguish
`ok` from `canStart`. Leave sign-in to the user. Do not start a model turn
to verify an installation.
