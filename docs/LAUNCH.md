# Showing Soft Landing

Start with a project someone edited during a quota pause. A saved task is
useful if the person returning can see what changed and what still needs
checking. Show that moment first.

## A 30-second walkthrough

Use a disposable project and label the demo **Simulated quota** throughout.
The [offline demo](../README.md#watch-a-simulated-resume) runs from a checkout
without an account. For a shorter example, choose **6** and press `r`
to check the simulated receipt. On a real task, check the destination
yourself and use `a` in **4** to tell Codex what you found.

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

## Repository description

Save work before a Codex usage limit. Review changed files, resume the
same thread or hand a checkpoint to Claude Code or OpenCode.

## Short announcement draft

> Codex stops while adding a changelog entry. Did the write finish?
>
> I built Soft Landing to make that easier to check. It asks Codex to
> save progress as quota runs low. Review uncertain actions and changed
> files, then resume the thread or pass the notes to Claude Code or OpenCode.
>
> Try a paused task offline on Mac or Windows. Extract the ZIP, run OPEN
> and choose 6.
> https://github.com/c0ntrix/soft-landing

## Feedback post draft

> **What do you check before resuming an interrupted Codex task?**
>
> Suppose you edited a file during the break and the last tool call never
> returned a receipt. Should the agent repeat it?
>
> I built Soft Landing to make that decision easier. It monitors quota for
> tasks you start through it. You pick when to ask for a checkpoint and
> when to pause. The defaults are 20% and 10% remaining.
>
> In five signed-in tests, I stopped Codex after a command wrote a local
> receipt, changed a draft and resumed the thread. All five edits survived.
> No duplicate receipts. The test only covers this one task.
> https://github.com/c0ntrix/soft-landing/blob/main/docs/BENCHMARK.md
>
> It can't take over existing chats. A warning can arrive late. The beta
> has an offline example if you want to try it without a Codex account.
>
> https://github.com/c0ntrix/soft-landing
>
> I'd like to know where setup gets confusing and what else you'd need to
> see before resuming.

## First feedback round

**Pending observation.** Give a new user 30 seconds in menu option **6**.
Without hints, can they find the changed draft, the missing outline and
the unconfirmed request? Ask what they would check before trying again.
Listen for a plan to verify the receipt. Record the time and any missed
items. Automated runs cover the display and cannot answer this question.

Watch a few willing testers install, start and resume a disposable task
without coaching. Include both Mac architectures and Windows if possible.
Note where they stopped or needed a hint. Ask what they checked before
resuming and whether they used it again. Prioritize recurring problems over
download counts. Collect only voluntary, redacted reports.
