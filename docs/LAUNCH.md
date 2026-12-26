# Showing Soft Landing

Start with a project someone edited during a quota pause. A saved task is
useful if the person returning can see what changed and what still needs
checking. Show that moment first.

## A 30-second walkthrough

Use a disposable project and label the demo **Simulated quota** throughout.
The [offline demo](../README.md#watch-a-simulated-resume) runs from a checkout
without an account. Menu option **6** shows the file comparison on its own.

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

## Short announcement draft

> I built Soft Landing for the moment a Codex task runs low on quota.
> It asks Codex to save a checkpoint and pause. When you come back, you
> can see which files changed and resume the same thread.
>
> Mac and Windows beta. Try a paused task offline with menu option 6.
> https://github.com/c0ntrix/soft-landing

## Feedback post draft

> **What do you check before resuming an interrupted Codex task?**
>
> Suppose you edited a file during the break and the last tool call never
> returned a receipt. Should the agent repeat it?
>
> I built Soft Landing to make that decision easier. It monitors quota for
> tasks you start through it, asks for a checkpoint at 20% and requests
> a pause at 10%. The saved view flags changed files and actions that still
> need checking. You decide when to resume.
>
> It can't take over existing chats. A warning can arrive late. The beta
> has an offline example if you want to try it without a Codex account.
>
> https://github.com/c0ntrix/soft-landing
>
> I'd like to know where setup gets confusing and what else you'd need to
> see before resuming.

## First feedback round

Watch a few willing testers install, start and resume a disposable task
without coaching. Include both Mac architectures and Windows if possible.
Note where they stopped or needed a hint. Ask what they checked before
resuming and whether they used it again. Prioritize recurring problems over
download counts. Collect only voluntary, redacted reports.
