## Soft Landing 0.4.0-beta.9

**You switch branches and a review receipt appears. Which release was it for?**

A link like `current/review.json` can point to an older release after
a branch switch. Soft Landing now remembers where a missing receipt
was expected. If the destination changes, the review marks it
`unchecked` and explains why. Check the version and request ID before
sending anything again.

- **Two chats** · If two agents save the same goal while checking files,
  the review can flag the overlap. It keeps the ID you chose.
- **Codex** · A follow-up and a tool result that cross the warning level
  together can now share one request to save progress.

[See the branch and two-chat tests](https://github.com/c0ntrix/soft-landing/blob/v0.4.0-beta.9/docs/TEST-REPORT.md#which-release-does-the-receipt-belong-to)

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
**10%**. [Change either threshold](https://github.com/c0ntrix/soft-landing/blob/v0.4.0-beta.9/README.md#when-should-it-pause).
A sudden drop or missing reading can leave you without a save.

The install request follows `main`. To [install this version manually](https://github.com/c0ntrix/soft-landing/blob/v0.4.0-beta.9/docs/AGENT-SETUP.md),
use `c0ntrix/soft-landing@v0.4.0-beta.9` for the Codex marketplace or
`c0ntrix/soft-landing#v0.4.0-beta.9` for Claude Code.

### Updating

[Update the plugin](https://github.com/c0ntrix/soft-landing/blob/v0.4.0-beta.9/docs/AGENT-SETUP.md#update-or-remove).
Review both Codex hooks again. In Claude Code, refresh the marketplace
before updating the plugin.

### Downloads

Choose an asset under **Assets** and [verify it](https://github.com/c0ntrix/soft-landing/blob/v0.4.0-beta.9/docs/PACKAGE-CHECK.md)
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

[Updating the desktop tools](https://github.com/c0ntrix/soft-landing/blob/v0.4.0-beta.9/INSTALLATION.md#update) ·
[What we tested](https://github.com/c0ntrix/soft-landing/blob/v0.4.0-beta.9/docs/TEST-REPORT.md)
