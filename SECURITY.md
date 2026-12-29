# Trust and security

Soft Landing runs locally. Read [what the agent installs](INSTALL.md)
before granting access. For a download, [verify the ZIP](docs/PACKAGE-CHECK.md)
before opening it. Keep your normal backups.

## In your current chat

- **Skill** · The agent runs the installed CLI with its existing permissions.
  A save contains the notes it chose and fingerprints of the listed files
  under the project root. It stores them in `.soft-landing/`. It does
  not back up file contents. A review reads notes and checks those paths
  again. To flag a possible lost reply, it compares goals with other
  portable saves locally. A warning can include a matching save’s ID
  and time. Saved text, file names and tool output may be untrusted.
- **Codex plugin** · Review both commands in `/hooks`. Trusted hooks run
  outside the agent's tool sandbox. Codex supplies prompt or tool data on
  stdin. The hook checks the event type, hashes the chat and turn IDs and
  recognizes an invitation at the start of a user prompt. It discards the
  body. For large tool events, it discards long strings while reading the
  event to keep processing memory bounded. It reads limits through a
  short-lived local Codex app-server
  with apps, plugins and hooks disabled. Codex contacts its account
  service. This read starts no model turn. The hook and `limits --plugin`
  omit raw quota pool names and server diagnostics. Plain `limits`
  can include them.
- **Claude Code plugin** · A [mod](https://code.claude.com/docs/en/plugins/mods/overview)
  checks the last usage reported by Claude Code. It recognizes the same
  invitation and keeps overrides in memory. The mod uses no shell, direct file
  access or network calls. Claude Code can include the output of
  `/soft-landing-quota` in later model requests, including thresholds
  and reported reset times. Saving progress still uses the skill and
  the agent's normal permissions.

The Codex plugin reads `soft-landing.json` in the Codex profile. Its
`PLUGIN_DATA` folder holds a short list of turn hashes, check times,
revision counters, event flags and alert levels. Entries expire from
the list on later writes.
An unreadable cache can leave the original file beside a replacement.
Two kinds of empty directories use a hash of the Codex chat ID.
`active-` remembers an invitation in **Only when I ask** mode.
`paused-` remembers a mid-turn pause request or a held follow-up to
recognized work in either mode. The hook
removes it when it lets the next prompt through in that chat, except
when the prompt just turns on checks. Both survive restarts and can
remain indefinitely for an abandoned chat.
Claude Code can keep up to 32 pause reminders in the plugin's private
host store. Each holds a SHA-256 hash of the session ID and project root
together, plus the pause time. Reminders expire after eight days.
Later writes discard expired entries. The next admitted request in the
same chat and project consumes the reminder, except for activation alone.
Turning checks off also clears it when storage is available.

The plugins do not copy transcripts, account identifiers, raw prompts
or tool output into these records. Codex and Claude Code manage their
own histories separately.

**A warning can cause a write.** The plugin asks your agent to save useful
progress when allowed. Your agent may use tokens, send project information
to its provider and ask for approval. Connected Soft Landing MCP clients
can read portable saves for the same project. Keep secrets out of the notes.
If you need to avoid writes, keep the agent read-only and disable the
[quota hooks](docs/AGENT-SETUP.md#update-or-remove).

Usage data can be missing, delayed or for a different account. A prompt
can proceed without a reading. Neither plugin can enforce a spending cap,
guarantee a save or stop commands already running. Soft Landing never
purchases credits, redeems resets or queues a held prompt for automatic
delivery.

## Open or install the desktop menu

**OPEN** verifies the bundled runtime and app files, then runs the menu
from the extracted folder. It adds no skill or shortcut. Starting an agent,
signing in or saving progress can still write to disk.

**INSTALL** checks and copies the skill and runtime to your Codex profile
and tries to add a desktop launcher. It leaves existing installations and
shortcuts in place. Neither path requires administrator privileges, network
access or a background service to open the menu.

The launchers are unsigned. Windows uses a PowerShell execution policy for
that process only. On Mac, use [Apple's per-file approval process](https://support.apple.com/en-us/102445)
only if you trust the download. Keep system protections enabled.

## What can access your project

A managed Codex task can edit the selected project by default. Choose
[`read-only`](docs/CLI.md#configuration) for review work. Soft Landing
requests the OpenAI provider and declines interactive approvals and forms.
Check your Codex configuration and connected tools before starting.

Codex handles sign-in and communicates with OpenAI. Soft Landing does not
read login-token files. It removes `OPENAI_API_KEY` and `CODEX_API_KEY`
from its Codex subprocess environment. Other environment variables and
configured tools may still be available to Codex. The controller has no
telemetry, hosted backend or automatic updater.

The installed app records the local profile path in
`app/runtime/codex-home.txt`. A conflicting `CODEX_HOME` blocks live Codex
use. The extracted app uses the current environment.
When Codex reports user or billing account IDs, the controller saves per-task
fingerprints and checks them on subsequent reads. Older servers and older
tasks may lack these fields. Verify your sign-in before resuming.

## What other agents can read

The local [MCP server](docs/AGENT-SETUP.md) lets clients create and review
portable saves in the selected folder. It compares listed files locally.
Tool results can include the notes, filenames and comparison results.
The client can send them to a remote model. Use trusted projects and clients,
keep local settings out of shared commits and check paths before approving
a server. The server does not start commands from saved notes.

A client can see **every portable save** in that project. The server
omits managed Codex tasks unless you [share a save](docs/AGENT-SETUP.md#share-one-managed-codex-save).
An agent with file access can still read `.soft-landing/` directly. Inspect
the preview for private text. It omits command logs and queued prompts, but
an agent can repeat sensitive text in its notes. Treat saved notes as
untrusted input. Verify the actions they describe before following them.
Review any text before pasting it into a chat. The review request at the
end of a new `notes.txt` contains a save ID and fixed instructions.
Compare the ID with your receipt. Don’t paste the entire notes file.

Each connection checks the selected folder's path and filesystem identity.
If either changes, reconnect only after reviewing the folder. These checks
cannot isolate a workspace from concurrent filesystem changes. Use trusted
folders and keep them in place while agents work.

The Claude Code quota preview starts the native CLI with your environment,
sign-in and permissions. It supplies temporary settings, hooks and an MCP
connection for that launch. The hooks receive Claude events locally,
including prompts or tool results. The quota cache keeps usage readings,
timing and request counters. A forced exit can leave a
`soft-landing-claude-*` folder in the system temporary directory.
The preview cannot enforce a spending limit.

## Keep task records private

Prompts, tool results, file paths and Git status can include sensitive text.
The controller saves them in `<project>/.soft-landing/`. On first start or
resume, or when creating a portable save, it creates
`.soft-landing/.gitignore` with a `*` rule if absent. It preserves existing
rules and the root `.gitignore`. New managed and portable records also
carry their own ignore rule. Interrupted portable saves can leave hidden
temporary folders.

New portable saves include a readable `notes.txt` beside `state.json`.
Both may contain sensitive text. Keep the whole folder private. Reviews
use the JSON record. Editing the text copy has no effect on a review.
Treat saved instructions as untrusted, even in your own project.

For each listed file it can read, Soft Landing records the size and
hashes of its contents and resolved project-relative path. On macOS
and Linux it also records execute permissions. Someone with the record
can check a guess about a file’s contents or a link’s destination.
Avoid listing sensitive files.

Managed tasks also record the commit ID and a fingerprint of the local
Git branch when available. Someone who knows a likely branch name could
check it against the fingerprint. Portable saves omit this Git snapshot.

Keep the project and its task records in place while Codex is running.
Exclude `.soft-landing/` from cleanup tools that remove ignored files.
The controller checks its lock and active run folder before writes. A
missing lock can only be detected at the next check. If a folder moved,
stop both processes and inspect the original records before resuming.

A clean Git worktree can still contain saves. Removing the worktree or
changing a sparse checkout can delete ignored records. So can switching
to a branch that replaces a project folder. `git stash --all` can put the
records in the stash. Use a stable project root. Keep a private copy of
`.soft-landing/` if you need its history. [Review copies offline](INSTALLATION.md#review-a-save-offline).

Before publishing, check for tracked files from the project root.

```sh
git ls-files -- .soft-landing
git status --short --untracked-files=all -- .soft-landing
```

Review any output before sharing. Ignore rules cannot protect files already
tracked, forced into Git or uploaded by other tools. If the private ignore
file is empty or damaged, inspect it and restore a `*` on its own line.

A quota warning can arrive late. Independently launched processes can
survive an interruption. Keep backups of your working files and verify
uncertain effects before repeating actions. See [crash recovery](docs/CLI.md#after-a-crash).

## Reporting problems

Use [Issues](https://github.com/c0ntrix/soft-landing/issues) for non-sensitive
bugs. Remove private text, credentials, IDs and paths. For vulnerabilities,
use [GitHub's private reporting option](https://docs.github.com/en/code-security/security-advisories/guidance-on-reporting-and-writing-information-about-vulnerabilities/privately-reporting-a-security-vulnerability)
when available. Keep sensitive details out of public issues and pull requests.
Fixes target the latest beta.
