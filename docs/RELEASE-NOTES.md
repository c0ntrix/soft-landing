## Soft Landing 0.3.0-beta.2

The checkpoint says to request a review. You check the queue and find
receipt #42. In **4**, press `a` and tell Codex “The review is already
queued. Skip it.” Check the note, then press `y` to resume the same thread.

### Changes since beta 1

- **Review before retrying.** Saved steps appear separately from current
  files. Timeouts and broken pipes now flag possible partial writes.
- **Safer restarts.** A corrected quota reset time can no longer hide a
  critical update during the final check. Soft Landing stops if the
  active task folder moves or the controller loses its lock.
- **Narrower sharing.** `status --list` omits task text. A shared Codex
  checkpoint expires when its notes or warnings change, even on an
  open connection. Failed and interrupted turns carry a warning.
- **Claude Code preview.** A newer critical reading can still request
  a pause after the previous one expires. Look for a checkpoint ID
  to confirm the save.

### Try it without an account

1. Under **Assets**, choose the ZIP ending in `macos-arm64.zip` for Apple
   silicon, `macos-x64.zip` for Intel Macs or `windows-x64.zip` for
   64-bit Intel or AMD PCs.
2. [Verify the download](https://github.com/c0ntrix/soft-landing/blob/v0.3.0-beta.2/docs/PACKAGE-CHECK.md),
   then extract the entire ZIP into an empty folder. Run **OPEN.command**
   on Mac or **OPEN.cmd** on Windows. The ZIP includes Node.js.
3. Choose **6**. Find the edited draft, missing outline and unconfirmed
   request. Press `r` to check the simulated receipt.

**INSTALL** adds a desktop shortcut and the Codex skill.
[Keep your saved tasks when updating](https://github.com/c0ntrix/soft-landing/blob/v0.3.0-beta.2/INSTALLATION.md#update).
The launchers and installers are unsigned.

### Use it with your agent

- **Codex** · Sign in with ChatGPT and start a task with **3**. Press
  Enter to warn at 20% remaining and request a pause at 10%, or enter
  your own pair such as `30/15`. Review and resume with **4**. Tasks keep
  their settings. Existing chats can't be attached.
- **Claude Code and OpenCode** · Choose **7** to save and review notes
  in the same project through MCP. You can also share one reviewed Codex
  checkpoint from **4**. Sharing alone does not monitor quota.
- **Claude Code on Mac** · Choose **8** to try quota warnings and pause
  requests in an interactive session. This preview needs recent status
  line data. It can't check quota before launch. Events over 4 MiB can
  skip the pause check. [Set up a client and review the limits](https://github.com/c0ntrix/soft-landing/blob/v0.3.0-beta.2/docs/AGENT-SETUP.md)

Keep the window open. Warnings can arrive late. Verify uncertain actions
before trying again. You decide when to resume.

### What we tested

[Five interrupted Codex sessions](https://github.com/c0ntrix/soft-landing/blob/v0.3.0-beta.2/docs/BENCHMARK.md)
preserved all five draft edits and produced no duplicate local receipts.
We used a signed-in account on Apple silicon and forced each interruption.
The Claude Code and OpenCode checks used real clients with simulated
responses. We did not exhaust a subscription or test a live reset.
[Full test report](https://github.com/c0ntrix/soft-landing/blob/v0.3.0-beta.2/docs/TEST-REPORT.md)
