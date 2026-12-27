## Soft Landing 0.4.0-beta.8

**You’ve switched chats. Three saves look familiar. Which one should
your agent open?**

Open the notes linked in the original chat. Copy the last paragraph,
starting with `Use Soft Landing.`, into a chat with the skill in the
original project folder. The request names that exact save. It asks
the agent to check what changed and stop before editing or retrying.

In a [live Codex test](https://github.com/c0ntrix/soft-landing/blob/v0.4.0-beta.8/docs/TEST-REPORT.md#opening-one-of-three-saves-in-a-new-chat),
the agent found the receipt for review #42. The review was already
queued for version 2.3. The draft had moved on to 2.4.

- **Older saves** · Use [the offline picker](https://github.com/c0ntrix/soft-landing/blob/v0.4.0-beta.8/INSTALLATION.md#review-a-save-offline)
  or desktop menu **4** to get the same request. Existing notes stay
  as they were.
- **Same chat** · If the plugin recorded a pause and the next step
  is clear, send `Continue.` after the reset.
- **Held prompt in Codex** · A command may have run before the hold.
  Check first, even if the earlier turn has dropped out of the cache.
  The shorter message leaves room for the quota reading on small screens.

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
**10%**. [Change either threshold](https://github.com/c0ntrix/soft-landing/blob/v0.4.0-beta.8/README.md#when-should-it-pause).
A sudden drop or missing reading can leave you without a save.

The install request follows `main`. To [install this version manually](https://github.com/c0ntrix/soft-landing/blob/v0.4.0-beta.8/docs/AGENT-SETUP.md),
use `c0ntrix/soft-landing@v0.4.0-beta.8` for the Codex marketplace or
`c0ntrix/soft-landing#v0.4.0-beta.8` for Claude Code.

### Updating

[Update the plugin](https://github.com/c0ntrix/soft-landing/blob/v0.4.0-beta.8/docs/AGENT-SETUP.md#update-or-remove).
Review both Codex hooks again. In Claude Code, refresh the marketplace
before updating the plugin.

### Downloads

Choose an asset under **Assets** and [verify it](https://github.com/c0ntrix/soft-landing/blob/v0.4.0-beta.8/docs/PACKAGE-CHECK.md)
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

[Updating the desktop tools](https://github.com/c0ntrix/soft-landing/blob/v0.4.0-beta.8/INSTALLATION.md#update) ·
[What we tested](https://github.com/c0ntrix/soft-landing/blob/v0.4.0-beta.8/docs/TEST-REPORT.md)
