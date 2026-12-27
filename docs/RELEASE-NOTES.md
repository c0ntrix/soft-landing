## Soft Landing 0.4.0-beta.4

**You can read your notes even when you’re out of quota.** Open the
save link in the chat, or find `.soft-landing/runs/<ID>/notes.txt` in
your project. New portable saves put uncertain actions before the next
step. The text shows what was known at save time. [Check for changes
offline](https://github.com/c0ntrix/soft-landing/blob/v0.4.0-beta.4/INSTALLATION.md#review-a-save-offline)
with `status --pick`.

In selected chats, send `Use Soft Landing` on its own to check the
current reading and thresholds. You can also start a task with
`Use Soft Landing.` including the period.

> Use Soft Landing. Fix the login timeout and run the tests.

If work paused mid-task, send `Continue.` after the reset in the same
chat. Keep the Claude Code session open. A standalone invitation leaves
the reminder to verify the last action for your next request. If a
prompt was held before it ran, send that prompt again.

### Install in your chat

Paste this into Codex or Claude Code. Replace `all my chats` with
`selected chats only` to choose conversations individually.

```text
Install Soft Landing for all my chats using
https://raw.githubusercontent.com/c0ntrix/soft-landing/main/INSTALL.md
```

- **Codex** · Reopen your chat. Review and trust both commands in
  `/hooks` or **Settings → Hooks** on desktop if available. Checks use
  the default local ChatGPT profile.
- **Claude Code** · Check `/soft-landing-quota` after a reply. The
  plugin uses the last limits Claude Code reported.
- **OpenCode or Gemini CLI** · The standalone skill supports saving
  and reviewing on request.

Both plugins ask for a save at **20%** left and hold new prompts at
**10%**. [Change either threshold](https://github.com/c0ntrix/soft-landing/blob/v0.4.0-beta.4/README.md#when-should-it-pause).
A sudden drop or missing reading can leave you without a save.

The install request follows `main`. To [install this version manually](https://github.com/c0ntrix/soft-landing/blob/v0.4.0-beta.4/docs/AGENT-SETUP.md),
use `c0ntrix/soft-landing@v0.4.0-beta.4` for the Codex marketplace or
`c0ntrix/soft-landing#v0.4.0-beta.4` for Claude Code.

### Updating

[Update the plugin](https://github.com/c0ntrix/soft-landing/blob/v0.4.0-beta.4/docs/AGENT-SETUP.md#update-or-remove).
Review both Codex hooks again. In Claude Code, refresh the marketplace
before updating the plugin.

File reviews now show invisible direction marks as escapes. Supervised
Codex tasks can flag a branch switch at the same commit. If you share
a managed save, an updated warning can require a [fresh preview](https://github.com/c0ntrix/soft-landing/blob/v0.4.0-beta.4/docs/AGENT-SETUP.md#share-one-managed-codex-save).

### Downloads

Choose an asset under **Assets** and [verify it](https://github.com/c0ntrix/soft-landing/blob/v0.4.0-beta.4/docs/PACKAGE-CHECK.md)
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

[Updating the desktop tools](https://github.com/c0ntrix/soft-landing/blob/v0.4.0-beta.4/INSTALLATION.md#update) ·
[What we tested](https://github.com/c0ntrix/soft-landing/blob/v0.4.0-beta.4/docs/TEST-REPORT.md)
