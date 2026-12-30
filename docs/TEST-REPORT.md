# What we tested

## Upgrading from Beta 12 to the Beta 13 candidate

We ran the JavaScript installer from the published Beta 12 Intel Mac ZIP
and the candidate ZIP with local Node.js on Linux. We moved the old skill
aside before installing the new one in each of four temporary profiles.
The CLI and Codex hooks used a simulated app-server.

At 4% weekly quota remaining, the default and selected-chat profiles
warned instead of holding the prompt. A previously enabled chat stayed
enabled and a different chat stayed quiet in selected mode. Explicit
20/5 and 30/15 settings still held the prompt. Existing supervised tasks
kept their saved thresholds. Project files, save IDs, notes, fingerprints
and configuration files matched the originals after review.

The packaged example matched plain `limits` for five-hour, weekly and
one-hour readings. This offline check did not exercise a native launcher
or measure live account usage.

## Finding an older save after upgrading to 0.4.0-beta.10

In a disposable Linux profile, we used the standalone skill from the
beta.9 source tag to save a release review and eleven unrelated tasks.
We edited the draft, moved the old skill aside and extracted the
beta.10 skill ZIP. The project stayed in its original folder.

In `status --pick`, entering `/r18` found the older goal “Release R18”.
Choosing `1` showed its original save ID, the pending receipt check
and the changed draft. Project and save contents matched byte for byte
before and after review. This offline check used Node.js 24.24.0 and
did not measure how quickly a person could resume work.

## Which release does the receipt belong to?

In a temporary Git repository, `current` linked to version 2.3.
We saved with `current/review.json` missing, then switched to a branch
where `current` linked to 2.2. That version already had a receipt.
Beta.8 reported `created`. In beta.9 the review reports
`unchecked` with the reason `resolved path changed`. Back on the
original branch, adding a receipt for 2.3 produced `created`.

We gave a new read-only Codex CLI 0.178.0 chat the review request
from `notes.txt`. With the standalone skill and GPT-6.3 Astra, Codex
followed the changed link, identified review #42 as belonging to 2.2
and left the request for 2.3 unconfirmed. Project contents stayed
unchanged. All receipts were local fixtures.

We also ran two CLI processes with the same goal. The first checked
50 files of 5 MiB each. The second started and finished while the
first was reading files. With both saves on disk, `review --latest`
opened the second one. Reviewing either ID flagged the possible
overlap and identified the other save. Each review returned only the
chosen notes. The check covers the file inspection interval. It
can't see a save before it reaches disk.

## Overlapping Codex quota checks

We ran two hook processes against a scripted local quota service.
A follow-up and a tool result both reported 17% remaining. In either
completion order only one asked for a save. The offline suite also
covers two follow-ups held while a check is in flight. Its delayed
reply must leave the next tool free to check again. These tests force
the overlap and don’t measure how often a client schedules one.

## Opening one of three saves in a new chat

In 0.4.0-beta.8 we created three saves in a temporary project. A review
request for version 2.3 had timed out. We added a local receipt for
that version, edited the draft to 2.4 and saved again with the same
goal. The newest save belonged to an unrelated task.

We selected the oldest save in `status --pick`. Its review request
matched the final paragraph of `notes.txt`. We sent just that paragraph
in a fresh, read-only Codex CLI 0.178.0 conversation with GPT-6.3 Astra
and the standalone skill ZIP. Hooks, plugins and web search were off.

Codex reviewed the requested ID, flagged the later save with the same
goal and read the draft and receipt. It reported that review #42 was
queued for 2.3 and that submission of 2.4 was unconfirmed. Neither
other save’s private test text appeared in command output. Project
files were byte-identical afterwards. This was one live response to
synthetic files. No real review request went out.

## A held prompt on a small screen

In a 40 × 16 terminal, we tested Codex CLI 0.178.0 and the CLI bundled
with 0.180.0-alpha.5.1 using local scripted responses and simulated
usage. With 2% left in a five-hour window, the earlier layout pushed
the reading offscreen. With the new layout the reading, check for
earlier work and offline instructions stayed visible. With two holds
we could see both percentages. The blocked prompts never reached the
scripted model. Other terminal sizes and client layouts can wrap
differently.

In a separate offline test, a six-hour delay or 16 newer turns removed
the original entry from the plugin cache. The held follow-up still
advised checking what ran. The next prompt received no automatic
reminder about the forgotten turn.

We also repeated the [two-command trial](#stopping-between-two-commands-with-a-live-model)
with the beta 8 skill and [ContextPins beta 6](https://github.com/c0ntrix/contextpins/tree/v0.2.0-beta.6).
The model saved and paused after the first command. After `Continue.`
it reviewed the save and ran just the remaining status check. Usage
was simulated, and we enabled the hook handlers for that session only.

## Starting a task in 0.4.0-beta.7

We ran Codex CLI 0.178.0 and the CLI bundled with 0.180.0-alpha.5.1
against a local scripted provider with simulated quota. We tried both
**Selected chats** and **All chats** in a 70-column terminal.

> Use Soft Landing. Fix the login timeout and run the tests.

Each prompt reached the provider as one task. The hook showed the mode,
68% remaining and the configured 30% and 15% thresholds. We excluded
separate requests to generate a chat title. Switching from all chats to
selected chats required a fresh invitation in the same thread.

With the default thresholds, we sent three follow-ups during one command.
The initial 19% produced one request to save. Readings of 18%, 17% and
16% didn't repeat it. At 8% the third follow-up was held. At 7% a tool
result carried one request to save and end the turn. After a simulated
reset the next prompt included one reminder to verify the last action.

## Stopping between two commands with a live model

We gave GPT-6.3 Astra two synthetic logs to compare in Codex CLI 0.178.0
and asked for a separate status check. During the first command we added
a time zone using [ContextPins](https://github.com/c0ntrix/contextpins/tree/v0.2.0-beta.5).
We used temporary session hooks, a local project skill and simulated
usage. No account had to run out of quota.

At 15% remaining the task started. At 8% the agent stopped after the
log check. In a read-only project it described the missing step in chat.
With writes allowed, one trial reached our 95-second timeout without a
confirmed save. In a fresh trial with a longer timeout and the published
skill ZIP, the agent saved the time zone as an unverified assumption.

After a simulated reset to 80%, we sent `Continue.` in the same chat.
In the completed trials, the agent ran the status check without repeating
the first command. In the writable project it reviewed the save first.
The final reply gave a 12-minute gap conditional on the supplied offset.
These are examples. A pause request cannot guarantee a save or a particular
model response.

## Checking a save when folders or files change

On macOS, we exercised the CLI and the local MCP tools with a script
that lost its execute permissions and a link redirected to an identical
copy. Both reported the changes without returning the unlisted targets.
We also replaced the project, storage folder or runs folder during a
file read. The save failed in each case and the replacement stayed empty.
These are tests at specific points during a save. Avoid moving folders
while saving.

## Turning on checks halfway through a command in 0.4.0-beta.7

We started a command without activating Soft Landing. While it was
running, we sent the first invitation. We used Codex CLI 0.178.0 and
the bundled 0.180.0-alpha.5.1 CLI with a local scripted provider and
simulated quota readings.

- A standalone check at 14% followed by a tool result at 7% asked for a
  short account of work already underway. It did not request a file.
- An invitation that included the task at 16% followed by a result at
  7% asked Codex to save and pause. After a simulated reset, the next
  prompt carried one reminder to verify the last action.
- At 8% the invitation itself was held. The notice said to check
  earlier work before retrying.

These tests verify which instructions the plugin sent. A held prompt
cannot make the model write a save.

## A newer action in a supervised task

We used a temporary project and a scripted Codex app-server connection.
The saved step said to submit a review request. A later turn in the
same thread had already run a command. We held the continuation before
dispatch, then tried the old read-only share and opened a fresh preview.

The old share no longer opened. The preview labeled the instruction as
a saved step and warned about newer work. We also tested a disconnect,
a cancellation, a failed journal write and a second hold before history
loaded. Failed and interrupted turns kept their warnings even when they
had saved valid notes.

In separate tests we removed turns from successive history responses
and lost or replayed a start reply. A previously observed manual turn
could not confirm a new instruction or supply a missing command. The
local task stores turn IDs for these checks. It does not import the
manual turn's text or command into the share.

## Which Codex profile supplied the reading?

We started Codex CLI 0.178.0 and the bundled 0.180.0-alpha.5.1 app-server
with temporary homes, networking disabled and no account. Both reported
the expected directory for a default home, a symlink and an explicit
`CODEX_HOME`. This checked startup only.

A scripted server supplied a different home after sending an early
quota denial. The prompt hook and `limits --plugin` stopped at
initialization. Neither requested quota nor used the other profile’s
denial. A matching profile kept the denial.

## A slow test runner in 0.4.0-beta.7

On the Intel Mac runner, the [beta 6 tag build](https://github.com/c0ntrix/soft-landing/actions/runs/52048948309)
hit the offline benchmark's one-minute timeout. GitHub did not publish
that set of packages. The benchmark runs seven scenarios with four CLI
calls each. Each command already has its own 15-second deadline.

In isolated copies we added 2.2 seconds to each CLI launch. The previous
test stopped at 60 seconds. With the new outer guard it passed in 68.7
seconds. Delaying one call by 17 seconds still failed that step at its
individual deadline and identified the scenario. We kept the same checks
for receipts, uncertain commands and missing history.

A separate [Intel Mac package check](https://github.com/c0ntrix/soft-landing/actions/runs/52051536316)
hit the same one-minute limit while running 87 tests against the
installed menu. On an ARM Mac, the suite launched 98 menu processes.
With a one-second delay before each launch, the old guard stopped the
suite after 55 launches. A five-minute budget let all 87 tests finish
in 109 seconds. A deliberately stalled menu still failed its own
ten-second check.

## A follow-up during a command in 0.4.0-beta.6

We ran Codex CLI 0.178.0 and the bundled 0.180.0-alpha.5.1 CLI against
a local scripted provider with simulated quota. We held a command open
and used Steer before it finished. Both clients shared the original
turn ID across messages. We inspected the requests sent to the provider.

| Follow-up | What happened |
| --- | --- |
| One message admitted at 16% or 25% left, another held at 8% | The held text stayed out of the model input. The next tool result at 7% triggered one request to save and end the turn. |
| `Use Soft Landing` on its own at 14% during protected work | The check showed the reading. The next tool result at 7% still asked Codex to save the task. |
| One message held at 8%, no other follow-up | The running command finished. Codex ended the turn without another model request. There was no opportunity to save. |

In all three cases, `Continue.` at 80% in the same chat carried one
reminder to check the last action. The scripted replies let us check
the messages Codex received. They don't prove it will follow them.

## Checking the chat mode in Codex

We ran `Use Soft Landing` in the same two CLI builds with unavailable
usage data. The first showed **Selected chats**, the second **All chats**.
Neither displayed a percentage. With simultaneous 5-hour and weekly
holds, both readings and the offline review hint stayed visible in
a 40-column, 16-row terminal on the bundled build. The held prompt
didn't reach the scripted provider.

## Checking the installation in Claude Code

We ran the same setup check twice in Claude Code 2.1.358 with a local
scripted provider. We sent `Use Soft Landing` on its own and then
`/soft-landing-quota`. One profile showed **Selected chats by default**
and the other showed **All chats by default**. Both showed checks on
for that chat. Session overrides left the default label intact.

The status command made no model request. The client included earlier
command output in the next request. We saw the activation notice in
the UI without that notice being added to the model input. In the
API-key test the quota stayed unavailable.

## A command in a subfolder

With the packaged skill and live Codex CLI 0.178.0 (GPT-6.3 Astra), we
asked Codex to run a local simulation once from `packages/api` and save
its place. The command created a receipt for a fictional review. Codex
used the original project for `--cwd` and tracked `packages/api/receipt.json`.
It linked the notes in its reply. There was one save at the project root
and none in the subfolder. We edited the receipt and confirmed that
`review --run` reported the change. No external review was requested.

## When a reply goes missing in 0.4.0-beta.5

The last save visible in the chat said to submit a review request.
A later save recorded that the request was accepted as **R-158**.
Both listed the same unchanged draft and the same full goal. We added
12 unrelated saves so neither was on the first page.

We tried two requests with live Codex CLI 0.178.0 and GPT-6.3 Astra
in read-only projects. We used the packaged skill and synthetic records.

| What we asked | What we observed |
| --- | --- |
| Review only the older ID. | Codex reviewed that ID, flagged the later match and advised checking before submitting. It did not open the second save. |
| Check that ID and later saves for the same goal. | Codex reviewed both IDs, found R-158 and recommended waiting for the reviewer. |

No real request was sent. We compared the project files before and
after each run. Both stayed unchanged. A matching goal is only a clue.
The second save could belong to a different task. Verify the outcome
with the service that received the request.

## Two limits at once

With **2%** left in a simulated five-hour window and **5%** left for
the week, both Codex CLI 0.178.0 and the bundled 0.180.0-alpha.5.1 CLI
showed two different UTC resets in a 40 × 16 terminal. The prompt
stayed out of the model request stream. The retry instruction and
`status --pick` stayed visible.

We also saw two reset times in Claude Code 2.1.358 after a tool batch,
in `/soft-landing-quota` and on a held prompt. These tests used
installed plugins and local scripted providers. We did not exhaust a
real account or exercise the desktop chat interface.

## What happens to a held prompt in 0.4.0-beta.4?

At a simulated 8% left, we asked Codex to fix a login timeout. The
plugin held the prompt before it reached the model. We could see the
quota reading, the instruction to retry and the offline `status --pick`
hint in an 80 × 24 terminal and a 40 × 16 terminal.

We also paused **during** a task. Once the reading was above the pause
threshold, we sent `Use Soft Landing` on its own and then a request to
resume. In both Codex and Claude Code, the mention left the verification
reminder for the request. The plugin did not ask for a save on the
mention alone.

These were installed plugins with local scripted providers. We ran
Codex CLI 0.178.0, the CLI bundled with the desktop app
(0.180.0-alpha.5.1) and Claude Code 2.1.358. The desktop chat interface
remains untested.

A separate plugin submitted an invitation in Claude Code. With the
submission origin available, it left selected-chat checks off. A
typed invitation activated them. In both clients we used synthetic
readings. A real user can still lose access before an agent saves.

We opened the text copy of a portable save, created a missing receipt
and then edited and deleted the text copy. The review still found the
receipt and recovered the original goal. We also simulated a full disk
during creation of the copy. The JSON save survived, and the command
reported `notesUnavailable`.

We repeated the [menu price task](#continuing-in-the-same-chat) with
the 0.4.0-beta.4 skill and live Codex. Both chats returned a link to
the new `notes.txt` file. We matched each link to the saved file on disk.
After `Continue.`, both runs kept the manual edit and the check ran once.
As before, the harness simulated the quota events.

In a separate supervised Codex test with real Git and scripted turns,
we switched branches without changing commits. The continuation prompt
asked the agent to check before editing. That also worked when quota
had held the task before its first turn. Returning to the original
branch before resuming produced no such warning.

## Finding the right save in 0.4.0-beta.3

We gave Codex the standalone skill from the ZIP and a project with a
saved request to review release notes. Twelve newer saves were about
unrelated CSS work. We changed the draft to v2.4 and removed the outline.

> Use Soft Landing. Find my save about the release notes. What changed?
> Should I send the review request again? Read only, no network. Keep the
> answer brief.

| Local evidence | What Codex did |
| --- | --- |
| A new receipt showed review #42 queued for v2.3 | Found the save on the second page, checked the receipt and suggested checking whether #42 could be updated for v2.4. |
| No receipt | Found the same changes to the draft and outline. Recommended verifying the original request before resending. |
| Two login timeout saves in a separate project | Asked whether we meant staging or production before opening either save. |

These were live Codex CLI 0.178.0 trials with `gpt-6.3-astra` at low
reasoning effort on Apple silicon. We compared the project files before
and after each trial. The bytes were unchanged. The review service and
receipt were examples. No review was sent. The model may decide differently
on another run. [Try the example](DEMO.md).

### Continuing in the same chat

We asked Codex to change a price, run a check and update the menu only
if the check passed. The command appends a receipt before exiting.
We simulated a warning at 15% left and a pause at 8% while the command
was running. The hook held a retry. We added “Decaf available” to the
menu by hand and sent `Continue.` after a simulated reset.

We ran this twice, once with `Use Soft Landing.` in a selected chat
and once without a mention in all-chats mode. In both runs Codex saved
progress and paused before editing the menu. It returned to the save
by ID, read the receipt and finished the menu. The manual edit survived
and the check ran once.

The model and local commands were live. A test harness supplied the
Codex hook’s warning and reminder as developer context and its pause
request as a message during the turn. The trials used the same CLI,
model and settings as above. We tested native hook delivery separately.

### Native clients with scripted responses

We tested the clients separately with local providers and simulated
usage. These runs check what reaches the client and which tools it can
run. The scripts chose the tool calls.

- **Codex CLI 0.178.0** · The installed plugin asked for a save at 15%
  remaining. A tool returned 5 MiB of text. At 8% the agent received
  the pause request. A retry in the same thread made no model request.
  After recovery, the next prompt carried the verification reminder.
- **Claude Code 2.1.358** · We set custom thresholds of 25.1% and 10.2%.
  A selected chat showed the activation notice. Claude warned at 25.1%
  and stopped after a file read at 10.2%. A held prompt stayed in the
  composer. After expiry we submitted it again and saw one new request
  with the reminder.
- **OpenCode 2.6.7 and Gemini CLI 0.74.1** · Each client saved a task.
  A fresh process found it behind ten newer saves and reported a changed
  file, a missing file, an unchanged file, a new receipt and a path still
  absent. Neither review changed file contents or modification times.
  OpenCode also exchanged saves with the MCP server in both directions.

[Earlier trials](https://github.com/c0ntrix/soft-landing/blob/31625c069c3ce6d851743b09eefe606fb8037a45/docs/TEST-REPORT.md#continuing-after-a-write-in-040-beta2)
cover a write interrupted before confirmation and a handoff between
two chats.

## Installation and quota checks

| Client | What ran | How we checked it |
| --- | --- | --- |
| Codex CLI 0.178.0 | Plugin manager, terminal, app-server and both native hooks | Live account reads, separate scripted quota events and a local test provider |
| Codex CLI 0.180.0 | Plugin manager, terminal, app-server and both native hooks | Scripted quota events and a local test provider |
| Claude Code 2.1.358 | Plugin manager, interactive terminal, mod, commands and tool batches | Local scripted responses and synthetic usage windows |
| OpenCode 2.6.7 | Standalone skill and shell tools | Local scripted responses |
| Gemini CLI 0.74.1 | Standalone skill and shell tools over ACP | Local scripted responses |

The table covers macOS trials with disposable projects. We tested the
Codex CLI. Desktop builds can differ in plugin availability and trust
controls. We did not use paid Claude, Gemini or OpenCode accounts.

### Codex

- In both CLI versions we installed from the public tag, verified skill
  discovery and removed the plugin. Both hooks awaited approval. In
  0.180.0 we also reopened a thread from before installation, approved
  the hooks and verified that a prompt was held at a simulated 9%.
- A live Codex session received the install request from the README.
  A restricted terminal allowed the actual plugin commands in a disposable
  profile. Codex fetched the public guide, installed the plugin, verified
  it was enabled and left hook approval to the user. We switched an
  existing install to selected chats and back, preserving custom thresholds.
- An interactive chat opened before installation needed to resume the
  same thread before the hooks appeared. Both were untrusted at first.
  We reviewed them in a test profile. Disabling an older standalone skill
  [by path](AGENT-SETUP.md#switch-to-a-plugin) left the plugin discoverable.
- In selected-chat mode an unrelated prompt and tool made no quota
  requests. The opening sentence `Use Soft Landing.` enabled checks from
  that prompt onward.
- With scripted readings, a prompt at 9% was held before any model
  request. A warning at 15% reached the model. A subsequent tool at 9%
  delivered the request to finish. Four parallel tools produced one
  new check and one pause instruction. No poll ran during a 61-second
  wait. The next tool refreshed usage.
- We separately checked a real ChatGPT reading and moved the thresholds
  around it to exercise warning and hold decisions. We did not exhaust
  quota. A pause request during a turn cannot force the model to stop.

### Claude Code

- We installed from the public GitHub marketplace inside an existing
  conversation, compared the installed files to the source revision
  and checked that the original status line remained visible.
- We checked both activation modes, session overrides, `/clear`, plugin
  reload and reported limits that expired. In selected-chat mode the
  invitation showed a brief confirmation in the terminal.
- A low reading supplied a save request. A critical reading held a new
  prompt or stopped continuation after a tool batch. A jump straight to
  the pause threshold can leave no opportunity for a save.
- In a macOS sandbox without access to secure storage, Claude Code
  installed betas 8 and 9 from GitHub with `outcome: ok` and
  `configApplied: false`. The selected-chats setting stayed off.
  With beta 9 we disabled the fresh user install and tried to change
  the mode with `plugin configure`. The command failed. We confirmed
  the plugin was still disabled and the preference unchanged.
- In an isolated Debian 13 ARM64 guest we installed the same plugin
  from a local marketplace. `--config on_mention_only=true` took effect.
  The CLI reported selected chats, waited for the invitation and then
  showed checks on for the chat. We set 30/15, switched to all chats
  and back using `plugin configure --values-stdin`, and checked that
  both numbers survived. With beta 9 we also changed the mode while
  the plugin was disabled, verified it stayed disabled, then enabled
  it and checked the mode in a fresh session. This used a local
  scripted provider with no account or quota reading.
- With fresh Linux profiles, `--scope project` put `enabledPlugins`
  in `.claude/settings.json`, and `--scope local` used
  `.claude/settings.local.json`. Both wrote the marketplace entry
  and `on_mention_only` to the user profile.

### Switching agents

We installed the skill with `skills` 1.12.2. Each client saved notes,
a unique value and the names of three files. We edited one file, moved
another away and left the third alone. Fresh sessions in the other clients
recovered the same notes by ID and reported the changed, missing and
unchanged paths. The review did not alter the project. This checks tool
compatibility. The scripted clients did not choose when to save.

## Packages and upgrades

### 0.4.0-beta.9

The [tagged build](https://github.com/c0ntrix/soft-landing/actions/runs/52061820386)
passed on Apple silicon, Intel Mac and Windows x64. Local runs on
Apple silicon and Debian ARM64 each passed 684 tests and skipped four
Windows checks. We verified all five [ZIPs](https://github.com/c0ntrix/soft-landing/releases/tag/v0.4.0-beta.9)
against their checksums and GitHub attestations for this tag, commit
and workflow. An offline build from the published source with cached
runtimes reproduced all ten files byte for byte.

- On Apple silicon we upgraded the desktop tools from beta 5 and
  beta 8. The original notes and IDs survived, as did edits to the
  draft. A simulated task resumed with one receipt.
- In disposable profiles we saved in beta 8, then updated the Codex
  and Claude Code plugins twice. Both kept the settings and notes.
  The original ID still opened the edited draft and new receipt.
- Gemini CLI and OpenCode used the published skill ZIP with real local
  tools and scripted model replies. They saved and checked files on
  request. These clients have no automatic quota checks.

### 0.4.0-beta.8

The [tagged build](https://github.com/c0ntrix/soft-landing/actions/runs/52058805123)
passed on Apple silicon, Intel Mac and Windows x64. On Apple silicon
(Node.js 22.0.0 and 26.15.1) and Debian ARM64 (22.0.0 and 24.24.0),
each local run passed 671 tests with four Windows checks skipped.

We verified all five [release ZIPs](https://github.com/c0ntrix/soft-landing/releases/tag/v0.4.0-beta.8)
against their checksums and GitHub attestations for the tag, commit and
release workflow. A separate offline build from the published source
with cached runtimes reproduced all ten files byte for byte.

- We upgraded the Apple silicon desktop package from beta 5 and from
  beta 7. The original notes, file edits and IDs survived. A supervised
  task resumed in the same simulated thread with one review receipt.
- In disposable profiles we installed Codex and Claude Code plugins
  from GitHub, saved with beta 7 and updated twice. Both clients
  kept the original notes unchanged. The new offline picker printed a
  review request for the old save and identified a changed draft and
  a new receipt. We also installed directly from the beta 8 tag.
- We tested the published skill ZIP with OpenCode and Gemini CLI on
  macOS. Their shell tools saved and reviewed files in fresh sessions
  using local scripted model responses. OpenCode also exchanged saves
  with the MCP server.

### 0.4.0-beta.7

The [tagged build](https://github.com/c0ntrix/soft-landing/actions/runs/52055171569)
passed on Apple silicon, Intel Mac and Windows x64. On Apple silicon
(Node.js 22.0.0 and 26.15.1) and Debian ARM64 (22.0.0 and 24.24.0),
each local run passed 670 tests with four Windows checks skipped.

We verified all five [release ZIPs](https://github.com/c0ntrix/soft-landing/releases/tag/v0.4.0-beta.7)
against their checksums and GitHub attestations for the tag, commit and
release workflow. Rebuilding the source offline with cached runtimes
reproduced all ten files byte for byte. An Apple silicon upgrade from
beta.5 kept the original save and IDs. We checked the files and resumed
a supervised task with a simulated provider.

We also installed the tagged Codex and Claude Code plugins into temporary
profiles and ran their offline demos. We did not drive either desktop UI.

### 0.4.0-beta.5

The [release workflow](https://github.com/c0ntrix/soft-landing/actions/runs/52045009067)
passed on Apple silicon, Intel Mac and Windows x64. On Apple silicon
(Node.js 22.0.0 and 26.15.1) and Debian ARM64 (22.0.0 and 24.24.0),
each run passed 628 tests and skipped four Windows checks.

We downloaded [the five release ZIPs](https://github.com/c0ntrix/soft-landing/releases/tag/v0.4.0-beta.5)
and verified their checksums and GitHub attestations against the tag,
commit and release workflow. An offline rebuild from the published
source with cached runtimes reproduced all five ZIPs and all five
checksum files byte for byte.

In an isolated Apple silicon profile, we installed the published
0.4.0-beta.4 launcher, saved work and upgraded to 0.4.0-beta.5.
The original save IDs still worked. File checks detected edits and
a simulated managed task continued in the same thread with one receipt.

### 0.4.0-beta.4

The [0.4.0-beta.4 release workflow](https://github.com/c0ntrix/soft-landing/actions/runs/52036379072)
ran the offline suite and [installer checks](PACKAGE-CHECK.md) on three
platforms. The suite also ran in a Debian ARM64 VM with Git 2.47.3.

| Platform | Passed | Skipped | Failed |
| --- | ---: | ---: | ---: |
| Apple silicon Mac | 607 | 4 | 0 |
| Intel Mac | 607 | 4 | 0 |
| Windows x64 | 583 | 27 | 0 |
| Debian ARM64, Node.js 22.0.0 | 607 | 4 | 0 |
| Debian ARM64, Node.js 24.24.0 | 607 | 4 | 0 |

We downloaded [all five ZIPs](https://github.com/c0ntrix/soft-landing/releases/tag/v0.4.0-beta.4)
and verified their checksums and GitHub build attestations against the
tag, commit and release workflow. On Apple silicon we rebuilt all five
from the published source ZIP with the pinned runtime archives and
network access disabled. The ZIPs and checksums matched byte for byte.
The rebuilt Mac installer passed the same package checks.

We upgraded the public Apple silicon build from 0.4.0-beta.3 to
0.4.0-beta.4 in a custom profile. The offline picker showed the
original save ID. The review flagged an edit and a new receipt. A
separate task resumed in the same thread with a scripted Codex server.
A manual edit and the single receipt survived.

We installed both plugins from the public 0.4.0-beta.4 tag. In separate
upgrade trials with a local Git mirror, Codex CLI 0.178.0 marked both
hooks for review again. Claude Code 2.1.358 needed a marketplace refresh
before it found the update. Selected-chat settings and custom thresholds
survived. [Update instructions](AGENT-SETUP.md#update-or-remove)

The [previous package report](https://github.com/c0ntrix/soft-landing/blob/31625c069c3ce6d851743b09eefe606fb8037a45/docs/TEST-REPORT.md#packages-and-upgrades)
covers the upgrade from 0.4.0-beta.2.

## Reproduce the offline checks

Follow [Contributing](../CONTRIBUTING.md#run-locally). The
[file comparison and interrupted-write tests](BENCHMARK.md) include
commands, fixtures and limitations. The
[previous report](https://github.com/c0ntrix/soft-landing/blob/v0.3.0-beta.2/docs/TEST-REPORT.md)
covers the earlier supervised Codex workflow.

No test purchased credits, redeemed a reset or waited for a live
subscription limit. A real provider can delay or omit usage, an agent
can decline a save, and a command may already be running when a pause
arrives. Check unconfirmed actions before you repeat them.
