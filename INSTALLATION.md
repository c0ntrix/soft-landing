# Install Soft Landing

Paste this into Codex or Claude Code to [choose individual chats](docs/AGENT-SETUP.md#choose-which-chats-to-protect).
For automatic checks in every chat, replace `selected chats only`
with `all my chats`.

```text
Install Soft Landing for selected chats only using
https://raw.githubusercontent.com/c0ntrix/soft-landing/main/INSTALL.md
```

[Review the agent instructions](INSTALL.md). Choose **one installation
per agent**. Both plugins include the skill.

| If you use | Install | What you get |
| --- | --- | --- |
| Codex | [Codex plugin](docs/AGENT-SETUP.md#codex-plugin) | Automatic checks with a local ChatGPT profile |
| Claude Code | [Claude Code plugin](docs/AGENT-SETUP.md#claude-code-plugin) | Automatic checks when Claude reports usage |
| OpenCode or Gemini CLI | [Standalone skill](#install-the-skill) | Save and review work in the chat on request |
| Codex or Claude Code without hooks | [Standalone skill](#install-the-skill) | Save and review work on request |
| A Mac or Windows PC without Node.js | [Desktop download](#1-download-your-zip) | Bundled runtime, offline demo and optional task supervision |

## Review a save offline

Already out of quota? Keep the original chat. Installing Soft Landing
now can’t recreate an earlier conversation. If a prompt was held before
it ran, submit it again after the reset. If work had already started,
check the result of the last action before retrying.

**Just want the notes?** Open the save link in your chat. From
0.4.0-beta.4, each new portable save normally includes a plain-text copy.
You can also open `.soft-landing/runs/<ID>/notes.txt` in the project
folder. Replace `<ID>` with the full `portable-` ID. In Finder, press
**Command + Shift + .** to show hidden folders.

The notes describe the project at save time. To check for later edits,
or if there’s no text copy, use the same project folder and choose one
route.

- **Installed by your agent** · In a terminal in that folder, paste the
  `status --pick` command from setup. Choose a task by number to see
  saved notes and file changes. If you installed manually or updated
  the plugin, [find the current command](docs/CLI.md#find-the-command).
  The old path can still point to an earlier version.
- **Mac or Windows download** · [Open the menu](#2-open-the-menu),
  choose **4** and paste the project folder path. Select a task. If you
  see a resume prompt, press **Enter** to leave it paused.

**Using an earlier release?** From 0.3.0-beta.2 through 0.4.0-beta.2,
replace `status --pick` with `status --list`. Use the ID you recognize
with `status --run ID --summary` for the notes and `status --run ID --files`
for file changes. On older desktop releases, use menu **4**.

Both routes work offline. Read the notes and check any uncertain
actions against the current files or the service involved. A save
can be older than the last thing your agent did.

## Install the skill

In your project folder, run

```sh
npx skills add c0ntrix/soft-landing
```

If Windows PowerShell blocks `npx.ps1`, use `npx.cmd` in place of `npx`.
The [skills installer](https://github.com/vercel-labs/skills) needs Git,
npm and Node.js 22.20+. It may preselect several agents. Keep only the
ones you want. You can skip the optional `find-skills` install.

Review the destination before confirming. The installer can replace an
existing copy. Project installs can add a `skills-lock.json` file.
Add `-g` to install for your user account instead.

**Use your usual chat.** Start with `Use Soft Landing. Fix the login
timeout and save my place after the tests pass.` You can also ask to
save at any time. Look for an ID starting with `portable-`.

To check the result later, open the original project folder. Copy
the review request at the end of `notes.txt` into a chat with the skill.
For an older save, include its ID when asking what changed.
[Commands and reload instructions](docs/AGENT-SETUP.md#use-your-existing-chat)

### Manual installation

With Node.js 22+, extract the [skill ZIP](#1-download-your-zip) or use
`skills/soft-landing` from the source ZIP. Copy the
**entire `soft-landing` folder** to the location below. Keep `app/` beside
`SKILL.md`. No package install is required.

| Agent | Project location |
| --- | --- |
| Codex, Gemini CLI and OpenCode | `.agents/skills/soft-landing/` |
| Claude Code | `.claude/skills/soft-landing/` |

Codex also reads the shared `.agents/skills` folder. If you already use
its plugin, [disable the extra copy in Codex](docs/AGENT-SETUP.md#switch-to-a-plugin).

This installs the on-demand skill without hooks. Your agent needs
permission to run Node.js and save local notes. Connected Soft
Landing MCP clients can read saves in the same project. Keep secrets
out. [What gets stored](SECURITY.md)

## 1. Download your ZIP

**Want automatic checks in your current Codex or Claude Code chat?**
[Install the chat plugin](README.md#install). The ZIPs include a skill
for saving on request. The desktop menu's Codex check tests the
connection and quota. It doesn't test chat hooks.

The links below are for **0.4.0-beta.12**. For a different version,
choose its ZIP and matching checksum on that release’s page.
[Verify the ZIP](docs/PACKAGE-CHECK.md) before extracting it.
[Other releases](https://github.com/c0ntrix/soft-landing/releases)

| Package | Download | Checksum |
| --- | --- | --- |
| [Standalone skill](#manual-installation) · Linux, Mac or Windows with Node.js 22+ | [ZIP](https://github.com/c0ntrix/soft-landing/releases/download/v0.4.0-beta.12/soft-landing-0.4.0-beta.12-skill.zip) | [SHA-256](https://github.com/c0ntrix/soft-landing/releases/download/v0.4.0-beta.12/soft-landing-0.4.0-beta.12-skill.zip.sha256) |
| Desktop · Apple silicon Mac | [ZIP](https://github.com/c0ntrix/soft-landing/releases/download/v0.4.0-beta.12/soft-landing-0.4.0-beta.12-macos-arm64.zip) | [SHA-256](https://github.com/c0ntrix/soft-landing/releases/download/v0.4.0-beta.12/soft-landing-0.4.0-beta.12-macos-arm64.zip.sha256) |
| Desktop · Intel Mac | [ZIP](https://github.com/c0ntrix/soft-landing/releases/download/v0.4.0-beta.12/soft-landing-0.4.0-beta.12-macos-x64.zip) | [SHA-256](https://github.com/c0ntrix/soft-landing/releases/download/v0.4.0-beta.12/soft-landing-0.4.0-beta.12-macos-x64.zip.sha256) |
| Desktop · Windows x64 | [ZIP](https://github.com/c0ntrix/soft-landing/releases/download/v0.4.0-beta.12/soft-landing-0.4.0-beta.12-windows-x64.zip) | [SHA-256](https://github.com/c0ntrix/soft-landing/releases/download/v0.4.0-beta.12/soft-landing-0.4.0-beta.12-windows-x64.zip.sha256) |
| Source and tests | [ZIP](https://github.com/c0ntrix/soft-landing/releases/download/v0.4.0-beta.12/soft-landing-0.4.0-beta.12-source.zip) | [SHA-256](https://github.com/c0ntrix/soft-landing/releases/download/v0.4.0-beta.12/soft-landing-0.4.0-beta.12-source.zip.sha256) |

On a Mac, check **Apple menu → About This Mac**. On Windows, choose x64
for a 64-bit Intel or AMD processor. The
[bundled runtime](https://github.com/nodejs/node/blob/v24.24.0/BUILDING.md#supported-platforms)
requires macOS 13.5+ or Windows 10+. Your agent may need a newer system.
Windows ARM is unsupported. The source archives are for development.

## 2. Open the menu

**Extract the entire ZIP into an empty folder.** Double-click it on Mac or
choose **Extract All** on Windows. Keep the files together.

| To do this | Mac | Windows |
| --- | --- | --- |
| Open the menu from this folder | **OPEN.command** | **OPEN.cmd** |
| Install the Codex skill and a desktop shortcut | **INSTALL.command** | **INSTALL.cmd** |

Both paths check the bundled runtime and app files. The launchers are
unsigned. [Check what they do](SECURITY.md) before running them.

**OPEN** works directly from the folder. You can try the example, manage
tasks and connect agents. Keep this folder if your agent settings refer
to it.

**INSTALL** is optional. It works offline without administrator rights.
Once it finishes, open **Soft Landing** on your desktop. For a custom
profile, run the installer from a shell with the intended absolute
`CODEX_HOME` set. The installed launcher remembers this path.

## 3. Start and return

These steps start a separate supervised Codex thread. For a conversation
already in progress, [use the skill](docs/AGENT-SETUP.md#use-your-existing-chat).

Enter a menu number and press **Enter** after each answer.

1. Choose **1** to check [Codex](https://learn.chatgpt.com/docs/codex/cli)
   and your quota without starting a model turn. Use **5** if you need to
   sign in with ChatGPT.
2. Choose **3** and paste the full path of a project you trust. On Mac,
   drag its folder into Terminal. On Windows, right-click the folder and
   choose **Copy as path**. Try a small task first.

   ```text
   Read the README and list the test commands.
   Leave the project files unchanged.
   ```

3. Type a single `.` on its own line to finish, or `/cancel` to go back.
   Press Enter for the defaults. Beta 12 warns at **20%** left and requests a pause at **5%**.
   In Beta 13 and on `main`, warning/pause defaults are 15/5% for 5h, 10/3% for weekly and 20/5% for other limits.
   Type `30/15` to use **30%** and **15%** instead. You can also paste
   the path to a [settings file](docs/CLI.md#configuration).
4. Check the project, settings and task. The prompt above asks Codex to
   leave files alone. By default it can edit them, and Soft Landing saves
   records in `.soft-landing/`. Enter `y` or `yes` to start a separate
   Codex task that uses your quota. Leave the window open. Press **Ctrl+C**
   once to ask Codex to save and pause early.

To return, choose **4** and the same project. Select the task and check
the recorded progress, changed files and uncertain actions. Press `q` for
a live quota check. Press `a` to tell Codex what you verified.
For example, “The review is already queued. Don't send it again.”
Enter `y` to resume with your note, or press Enter to discard it and go
back. If Codex needs a new sign-in, copy the unsent note before you
leave this screen. After signing in, check the task and add the note
again if it’s missing. Press **Ctrl+C** to cancel a slow quota check.

With the current skill installed, you can also ask in your existing chat
`Use Soft Landing. Review my saved tasks in this project.`

## Update

For an in-chat install, see [update or remove](docs/AGENT-SETUP.md#update-or-remove).
The following steps apply to the desktop ZIPs.

Stop active tasks first. Keep your project folders and their
`.soft-landing/` records in place. Use the same Codex profile as before.

- **If you use OPEN**, extract the new ZIP into a separate folder. Open
  that copy and choose **4** to review a saved task before removing the
  previous download.
- **If you used INSTALL**, move the installed `soft-landing` folder
  **outside** the `skills` directory as a backup. Move aside only the
  desktop launcher for this installation. Extract the new ZIP into an
  empty folder and run **INSTALL**. Check the version in the menu and
  review an old task with **4** before discarding the backup.
- **If you connected another agent**, check the app path. Use **7** for
  portable saves only. To keep sharing a Codex save, use **4**,
  choose the task and enter `s`. Review the preview again and select your
  agent. Replace the old server entry with the one shown and restart the client.

Keep using the new version for tasks you resume. Older versions can miss
pending instructions, recovery warnings or newer quota settings.

| What | Default location |
| --- | --- |
| Mac skill | `~/.codex/skills/soft-landing` |
| Windows skill | `%USERPROFILE%\.codex\skills\soft-landing` |
| Custom profile | `<CODEX_HOME>/skills/soft-landing` |
| Desktop launcher | `Soft Landing.command` on Mac or `Soft Landing.lnk` on Windows |
| Task records | `<project>/.soft-landing/` |

Keep project records private. [Check Git tracking](SECURITY.md#keep-task-records-private)
before staging files.

## Uninstall

For plugins or the standalone skill, use the [agent guide](docs/AGENT-SETUP.md#update-or-remove).
For desktop installations, follow the steps below.

Stop active tasks. Remove the MCP server entry from any agents you
connected and restart them. Remove the extracted folder or the installed
skill and its launcher. Codex, Claude Code, OpenCode, your sign-ins and
project records stay in place. Remove records separately only when you
no longer need them.

## Troubleshooting

- **No desktop launcher.** The installer leaves existing files alone and
  prints a command to open the installed menu. You can also use **OPEN**
  in the extracted folder.
- **Mac blocks a launcher.** Review the source and follow
  [Apple's per-file guidance](https://support.apple.com/en-us/102445)
  only if you trust the file. If extraction dropped execute permissions,
  type `/bin/bash ` in Terminal, drag the `.command` file after the space
  and press Enter.
- **Codex missing.** Check [executable discovery](docs/CLI.md#codex-discovery).
  Restart Codex if the new skill does not appear.
- **Account or profile mismatch.** Return to the original ChatGPT account,
  workspace and Codex profile. You can still review the task offline.

## For agents performing installation

Use [INSTALL.md](INSTALL.md) to add Soft Landing to the client the user
already works in. Follow the desktop instructions below only for an
explicit desktop request.

### Desktop installation only

Use this repository's [releases list](https://github.com/c0ntrix/soft-landing/releases)
including prereleases. Match the OS and CPU. Download the platform ZIP and
its `.zip.sha256` file from the same release. Compare SHA-256 before extraction.
If either file is missing or the digest differs, stop and report the problem.
The desktop ZIP includes a runtime and shortcuts.

Review the installer and the helpers it calls in `soft-landing/`. For a
requested installation, run `/bin/bash ./install.sh` on Mac or
`powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\install.ps1`
on Windows. These entry points skip the closing prompt. Preserve existing
installations and unrelated shortcuts. Report the installed path and version.

For an offline check, use the [installed CLI](docs/CLI.md#installed-commands)
with `--version`. For a live setup check, use `doctor --json` and distinguish
`ok` from `canStart`. Leave sign-in to the user. Do not start a model turn
to verify an installation.
