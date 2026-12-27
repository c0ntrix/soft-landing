## Soft Landing 0.4.0-beta.5

**Your five-hour limit resets in an hour. Your weekly limit resets on
Friday.** When both hold a prompt, the Codex and Claude Code plugins
now show both reset times if available. Wait for quota to recover,
then resend the held prompt. It hasn’t run.

**If a reply went missing**, ask your agent to review the last save
you saw in the same project folder. Even when the files haven’t
changed, a later save might say the review was already submitted.
Soft Landing flags a later save with exactly the same goal. You choose
whether to compare them.

> Use Soft Landing. Check this save and any later saves for the same
> goal. What ran, and what should I verify before continuing?

Include the `portable-` ID. You can also [check offline](https://github.com/c0ntrix/soft-landing/blob/v0.4.0-beta.5/INSTALLATION.md#review-a-save-offline)
with `status --pick`.

If work paused **mid-task**, make `Continue.` your first message after
the reset in the same chat. Keep the Claude Code session open.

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
**10%**. [Change either threshold](https://github.com/c0ntrix/soft-landing/blob/v0.4.0-beta.5/README.md#when-should-it-pause).
A sudden drop or missing reading can leave you without a save.

The install request follows `main`. To [install this version manually](https://github.com/c0ntrix/soft-landing/blob/v0.4.0-beta.5/docs/AGENT-SETUP.md),
use `c0ntrix/soft-landing@v0.4.0-beta.5` for the Codex marketplace or
`c0ntrix/soft-landing#v0.4.0-beta.5` for Claude Code.

### Updating

[Update the plugin](https://github.com/c0ntrix/soft-landing/blob/v0.4.0-beta.5/docs/AGENT-SETUP.md#update-or-remove).
Review both Codex hooks again. In Claude Code, refresh the marketplace
before updating the plugin.

If a supervised Codex task needs a new login, the menu keeps an
unsent note on screen. Copy it before leaving to sign in, then add
it again when you return to the saved task.

### Downloads

Choose an asset under **Assets** and [verify it](https://github.com/c0ntrix/soft-landing/blob/v0.4.0-beta.5/docs/PACKAGE-CHECK.md)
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

[Updating the desktop tools](https://github.com/c0ntrix/soft-landing/blob/v0.4.0-beta.5/INSTALLATION.md#update) ·
[What we tested](https://github.com/c0ntrix/soft-landing/blob/v0.4.0-beta.5/docs/TEST-REPORT.md)
