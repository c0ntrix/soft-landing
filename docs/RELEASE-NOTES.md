## Soft Landing 0.4.0-beta.10

**Find a saved task by goal or ID.** In the desktop menu, choose **4**
and open the project folder. You can also run `status --pick` offline.
At the task number prompt, type `/release` to search all pages for
“release”, or type `/` followed by part of a save ID. Choose a number
to review that save. Enter `/` alone to clear the filter.

When long notes would scroll off screen, the picker first shows a
compact review with the selected goal, file checks and what to verify.
For supervised Codex tasks, resume now flags conflicting tool history
and warns if a complete turn history lacks the expected checkpoint.
Check uncertain actions before retrying them.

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
**10%**. [Change either threshold](https://github.com/c0ntrix/soft-landing/blob/v0.4.0-beta.10/README.md#when-should-it-pause).
A sudden drop or missing reading can leave you without a save.

The install request follows `main`. To [install this version manually](https://github.com/c0ntrix/soft-landing/blob/v0.4.0-beta.10/docs/AGENT-SETUP.md),
use `c0ntrix/soft-landing@v0.4.0-beta.10` for the Codex marketplace or
`c0ntrix/soft-landing#v0.4.0-beta.10` for Claude Code.

### Updating

[Update the plugin](https://github.com/c0ntrix/soft-landing/blob/v0.4.0-beta.10/docs/AGENT-SETUP.md#update-or-remove).
Review both Codex hooks again. In Claude Code, refresh the marketplace
before updating the plugin. If you saved an offline command, [check
its path and version](https://github.com/c0ntrix/soft-landing/blob/v0.4.0-beta.10/docs/CLI.md#find-the-command)
after updating.

### Downloads

Choose an asset under **Assets** and [verify it](https://github.com/c0ntrix/soft-landing/blob/v0.4.0-beta.10/docs/PACKAGE-CHECK.md)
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

[Updating the desktop tools](https://github.com/c0ntrix/soft-landing/blob/v0.4.0-beta.10/INSTALLATION.md#update) ·
[What we tested](https://github.com/c0ntrix/soft-landing/blob/v0.4.0-beta.10/docs/TEST-REPORT.md)
