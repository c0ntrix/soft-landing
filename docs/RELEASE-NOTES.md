## Soft Landing 0.4.0-beta.12

**Review the right save.** In desktop option **4** or `status --pick`,
opening details from the compact preview checks the selected portable
save again. If it disappeared, reopen the list and choose explicitly.
On small terminals, a recap beside the copy prompt highlights uncertainty,
file changes and possible conflicts.

**When a save fails**, check whether a controller lock blocked it.
Use `unlock` only after confirming that both the controller and its
app-server have stopped. If a portable record is missing or malformed,
local review can point to an existing `notes.txt`. Treat that copy as
unverified history. Compare it with the original chat and current files
before retrying any action.

**Codex** can check quota again after the first tool when a foreground
prompt starts up to five percentage points above the warning threshold.
If that check finds a warning, one more early check can catch a drop to
the pause threshold. Rapid drops can still go undetected.

**Claude Code** now points to quota recovery and existing offline notes
when a standalone save request is blocked. A blocked prompt saves nothing.

### Install in your chat

Paste this into Codex or Claude Code. Replace `selected chats only`
with `all my chats` for automatic checks in every chat.

```text
Install Soft Landing for selected chats only using
https://raw.githubusercontent.com/c0ntrix/soft-landing/main/INSTALL.md
```

- **Codex** · Reopen your chat. Review and trust both commands in
  `/hooks` or **Settings → Hooks** on desktop if available. Checks use
  the default local ChatGPT profile.
- **Claude Code** · For selected chats, enable **Only when I ask**
  in `/config`. Check `/soft-landing-quota` after a reply. The plugin
  uses the last limits Claude Code reported.
- **OpenCode or Gemini CLI** · The standalone skill supports saving
  and reviewing on request.

For selected chats, begin your first prompt with `Use Soft Landing.`
In an idle chat you can send it on its own to check the setup.

Both plugins ask for a save at **20%** left and hold new prompts at
**5%**. [Change either threshold](https://github.com/c0ntrix/soft-landing/blob/v0.4.0-beta.12/README.md#when-should-it-pause).
A sudden drop or missing reading can leave you without a save.

The install request follows `main`. To [install this version manually](https://github.com/c0ntrix/soft-landing/blob/v0.4.0-beta.12/docs/AGENT-SETUP.md),
use `c0ntrix/soft-landing@v0.4.0-beta.12` for the Codex marketplace or
`c0ntrix/soft-landing#v0.4.0-beta.12` for Claude Code.

### Updating

[Update the plugin](https://github.com/c0ntrix/soft-landing/blob/v0.4.0-beta.12/docs/AGENT-SETUP.md#update-or-remove).
Review both Codex hooks again. In Claude Code, refresh the marketplace
before updating the plugin. If you saved an offline command, [check
its path and version](https://github.com/c0ntrix/soft-landing/blob/v0.4.0-beta.12/docs/CLI.md#find-the-command)
after updating.

### Downloads

Choose an asset under **Assets** and [verify it](https://github.com/c0ntrix/soft-landing/blob/v0.4.0-beta.12/docs/PACKAGE-CHECK.md)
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

[Updating the desktop tools](https://github.com/c0ntrix/soft-landing/blob/v0.4.0-beta.12/INSTALLATION.md#update) ·
[What we tested](https://github.com/c0ntrix/soft-landing/blob/v0.4.0-beta.12/docs/TEST-REPORT.md)
