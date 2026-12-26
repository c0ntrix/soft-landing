## Soft Landing 0.2.0-beta.2

When quota runs low, Soft Landing asks Codex to save a checkpoint and pause.
Come back after the reset, check what changed and resume the same thread.
This beta manages tasks you start through Soft Landing.

### Try it without an account

1. Under **Assets**, choose a ZIP ending in `macos-arm64.zip` for Apple silicon,
   `macos-x64.zip` for Intel Macs or `windows-x64.zip` for 64-bit Intel or AMD PCs.
2. Extract into an empty folder. Open **INSTALL.command** on Mac or
   **INSTALL.cmd** on Windows. The installer works offline and includes Node.js.
3. Open **Soft Landing** on your desktop and choose **6**. You'll see an edited
   draft, a missing outline and a review request that still needs checking.

[Installing or updating from beta 1](https://github.com/c0ntrix/soft-landing/blob/v0.2.0-beta.2/INSTALLATION.md)
· [Verifying the download](https://github.com/c0ntrix/soft-landing/blob/v0.2.0-beta.2/docs/PACKAGE-CHECK.md)

### What's changed

- Review saved work offline. Compare listed files, check uncertain actions and
  press `q` for a live quota check before you resume.
- Paste a multiline task. Press Ctrl+C once to request a checkpoint and pause.
  A blocked continuation keeps your instructions for the next attempt.
- Set earlier pauses or change five-hour thresholds by weekday.
  Missing quota data and unconfirmed resets hold new turns.
- Recover actions from the saved thread after an interruption. A missing
  receipt stays visible even if a later request succeeds.

### Before using a real project

Live tasks require Codex signed in with ChatGPT. Keep the terminal open.
Warnings can arrive late. Keep your files backed up, verify uncertain actions
and resume manually. Installers are unsigned.

We tested a real pause and resume on Apple silicon with **simulated low quota**.
Native Windows and Mac package checks use a scripted server.
[See the test cases and limits](https://github.com/c0ntrix/soft-landing/blob/v0.2.0-beta.2/docs/TEST-REPORT.md).
