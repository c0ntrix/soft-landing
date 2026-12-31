# Trying Soft Landing with a team

## Show the normal chat first

In a disposable project, use the [install prompt](../README.md#install)
for selected chats. Show the trusted Codex hooks or Claude Code’s
**Only when I ask** setting. Only show a quota warning if you have a real reading or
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

Start with [Would you send it again?](DEMO.md) on GitHub. Give people
a moment to decide before they open either file.

Ask the installed skill to `Show me the Soft Landing demo.` Or run
`node src/cli.js demo` from a checkout for a model-free rehearsal.
The demo saves real files in a temporary folder. The pause and review
service are simulated.

To let someone decide what to do before seeing the receipt, choose **6**
in the [desktop menu](../INSTALLATION.md#2-open-the-menu). The saved plan
says to request a review. The draft has changed, the outline is missing
and a receipt appeared. Ask whether to send the request. Press **r** to
reveal that review #42 is queued for v2.3. The draft is already at v2.4.

For a complete pause and resume, run `node scripts/offline-demo.js` from
a source checkout. It simulates a supervised Codex task with a five-hour
quota window. The agent gets a warning at 15% remaining and pauses at 5%.
After a simulated reset, the script checks that the draft edit survives
and the review happens once.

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
