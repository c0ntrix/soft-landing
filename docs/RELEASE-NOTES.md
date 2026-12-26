## Soft Landing 0.4.0-beta.2

If a usage limit interrupts a command, did it run? After a mid-task
pause, return to the same chat when quota recovers and say

> Continue.

The plugin reminds your agent to verify the last action before retrying
it. Codex remembers across restarts. Claude Code needs the same running
session. If there’s no matching save, the skill checks the conversation
and project files. A held prompt never ran. Submit it again yourself.

[Update from a previous version](https://github.com/c0ntrix/soft-landing/blob/v0.4.0-beta.2/docs/AGENT-SETUP.md#update-or-remove)
or install below. Review both Codex hooks after updating.

### Install in your chat

Give your agent this request. Replace `for all my chats` with
`only when I ask` to choose conversations individually.

```text
Install Soft Landing for all my chats using
https://raw.githubusercontent.com/c0ntrix/soft-landing/main/INSTALL.md
```

- **Codex** · Reopen your chat and review both commands in `/hooks`
  or **Settings → Hooks** on desktop if available. Checks start when
  you trust them. You need a local ChatGPT profile.
- **Claude Code** · Check `/soft-landing-quota` after a response. The
  plugin uses the last limits Claude Code reported.
- **OpenCode or Gemini CLI** · The standalone skill supports saves and
  reviews on request. Try “Use Soft Landing. Fix the login timeout and
  run the tests. Save my place at each milestone.”

The install request follows `main`. To pin a fresh install to this beta,
use the [manual instructions](https://github.com/c0ntrix/soft-landing/blob/v0.4.0-beta.2/docs/AGENT-SETUP.md)
with `c0ntrix/soft-landing@v0.4.0-beta.2` for the Codex marketplace or
`c0ntrix/soft-landing#v0.4.0-beta.2` for Claude Code.

### When quota runs low

At **20% left**, Soft Landing asks your agent to save progress at a
safe point. At **10%**, it holds new prompts. During a turn it asks
Codex to finish or stops Claude Code after a tool batch. Both percentages
are configurable.

Checks can be late or unavailable. A save requires permission and can
use tokens. Keep its `portable-` ID when switching agents. Desktop menu
**4** now gives you a review prompt with that ID. A review checks the
listed files for edits, creations and deletions. Soft Landing does not
restore overwritten contents.

### Downloads

Choose an asset under **Assets** and [verify it](https://github.com/c0ntrix/soft-landing/blob/v0.4.0-beta.2/docs/PACKAGE-CHECK.md)
with the matching `.sha256` file.

| ZIP ending | Use it for |
| --- | --- |
| `-skill.zip` | All four agents on Mac, Linux or Windows with Node.js 22+. Includes the skill without quota hooks. |
| `-macos-arm64.zip` | Optional desktop tools for Apple silicon |
| `-macos-x64.zip` | Optional desktop tools for Intel Macs |
| `-windows-x64.zip` | Optional desktop tools for 64-bit Intel or AMD PCs |
| `-source.zip` | Source, tests and reproducible build instructions |

Desktop packages include Node.js and unsigned launchers. Extract into
an empty folder and run **OPEN** for the menu. Choose **6** for an offline
demo. **INSTALL** adds a desktop shortcut and the Codex skill.

[Updating the desktop tools](https://github.com/c0ntrix/soft-landing/blob/v0.4.0-beta.2/INSTALLATION.md#update) ·
[What we tested](https://github.com/c0ntrix/soft-landing/blob/v0.4.0-beta.2/docs/TEST-REPORT.md)
