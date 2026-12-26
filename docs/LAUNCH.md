# Trying Soft Landing with a team

## Show the normal chat first

In a disposable project, use the [install prompt](../README.md#install)
in Codex or Claude Code. Choose **Only when I ask** and show which hooks
are active. Only show a quota warning if you have a real reading or
clearly label it as simulated.

1. Start with `Use Soft Landing. Write an upgrade note in draft.md and
   an example in example.md. Save my place with both files listed.
   Leave the example untested and stop there.`
2. Confirm the save ID and that both files have fingerprints.
3. Edit the draft by hand and move `example.md` out of the folder.
4. Ask `Soft Landing, what changed and what should I check first?`
   Look for the changed draft, the missing file and the untested example.
   The agent should stop for review before changing anything.

## Show an interruption offline

Choose **6** in the [desktop menu](../INSTALLATION.md#2-open-the-menu)
to see a simulated pause at 10% remaining. The saved next step says to
request a review. The draft has changed, the outline is missing and a
review request may already have gone through. Press **r** to see the
receipt. The review is queued, so sending it again would duplicate it.

For a complete pause and resume, run `node scripts/offline-demo.js` from
a source checkout. It simulates a supervised Codex task, including the
20% warning, the 10% pause and a quota reset. It checks that the draft
edit survives and the review happens once.

Keep private paths, real account limits, thread IDs and project text out of
recordings. Link to the [repository](https://github.com/c0ntrix/soft-landing)
and the [download page](https://github.com/c0ntrix/soft-landing/releases).

The [social preview](https://github.com/c0ntrix/soft-landing/blob/main/.github/social-preview.png)
is a 1280 × 640 PNG. GitHub's [repository preview setting](https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/customizing-your-repository/customizing-your-repositorys-social-media-preview)
controls the image shown when sharing the link.

## Collect feedback

**Pending first-use test.** Before showing the demo, give a new user
30 seconds with menu option **6**. Ask what changed and what they would
check before continuing. Without hints, can they find the edited draft,
missing outline and unconfirmed review request? Record the time, anything
they missed and whether they thought to check the receipt before retrying.

Watch someone set up their own client from the README in a disposable
project. Can they tell whether checks are active, where progress is saved
and what to do if they see no save ID? Record any point where they stop
or need a hint. Ask about it after the trial. Collect only voluntary,
redacted reports.
