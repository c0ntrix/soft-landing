# Trying Soft Landing with a team

## Show the normal chat first

In a disposable project, install the plugin in a local Codex or Claude
Code profile. Show which hooks are active. Use an ordinary request to
edit a draft, then ask for a save. Only show a quota warning if you have
a real reading or clearly label it as simulated.

1. Ask the agent to draft an upgrade note and leave the example untested.
2. Say `Soft Landing, save my place.` Confirm the ID and the files checked.
3. Edit the draft by hand and move one listed file aside.
4. Ask `Soft Landing, what changed and what should I check first?`
   Look for the changed draft, the missing file and the untested example.
   The agent should stop for review before changing anything.

## Show an interruption offline

The optional desktop menu has a [simulated task](../INSTALLATION.md#2-open-the-menu)
under **6**. From a source checkout, use `node scripts/offline-demo.js`.
This demonstrates a separate supervised Codex task. Label the entire demo
**Simulated quota**.

| Time | Show | Explain |
| --- | --- | --- |
| 0–6 s | The paused draft | The editor changed the draft and removed the outline. |
| 6–13 s | The 20% and 10% messages | Soft Landing requested a checkpoint, then a pause. |
| 13–21 s | The file comparison and unconfirmed review | The review might have gone through. Check the receipt first. |
| 21–30 s | The resumed task's result | The edit survived. The review happened once. |

Keep private paths, real account limits, thread IDs and project text out of
recordings. Link to the [repository](https://github.com/c0ntrix/soft-landing)
and the [download page](https://github.com/c0ntrix/soft-landing/releases).

The [social preview](https://github.com/c0ntrix/soft-landing/blob/main/.github/social-preview.png)
is a 1280 × 640 PNG. GitHub's [repository preview setting](https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/customizing-your-repository/customizing-your-repositorys-social-media-preview)
controls the image shown when sharing the link.

## Collect feedback

Watch someone set up their own client from the README in a disposable
project. Can they tell whether checks are active, where progress is saved
and what to do if they see no save ID? Record any point where they stop
or need a hint. Ask about it after the trial. Collect only voluntary,
redacted reports.
