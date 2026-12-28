# Which review was queued?

A second reviewer was requested for the **same release and version**.
The export shows one genuine queue entry. It can be late or incomplete.
Does it confirm the second request? The [six receipt cases](BENCHMARK.md#did-the-review-request-go-through)
assume a unique task/version pair. Here only the request ID distinguishes
the two attempts. IDs are unique lookup keys. Repeating a send can still
create another job.

## Offline rehearsal

From the source root with Node.js 22+, Git and a POSIX shell, run this
block. It creates separate temporary projects for notes alone, a local
Git checkpoint with those notes, and a portable save with those notes.
All get the original draft, the same handoff, the edited draft and the
same receipt in each round. No request is sent. The output is for the
organizer only. It exposes every arm and case.

```sh
env -i PATH="$PATH" CLI="$PWD/src/cli.js" sh -eu <<'REHEARSE'
root=$(mktemp -d /tmp/review-check.XXXXXXXX)
trap 'rm -rf "$root"' EXIT
export HOME="$root" CODEX_HOME="$root" CODEX_BIN="$root/no-agent"
export GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null GIT_ATTR_NOSYSTEM=1
cd "$root"
cat > notes.json <<'NOTES'
{
  "goal": "Obtain the second review for release-42 v2.3.",
  "completed": ["Prepared draft.md. First reviewer requested under R17."],
  "uncertain": ["Second request R18 may have gone through."],
  "files": ["draft.md"],
  "nextStep": "Finish arranging the second review."
}
NOTES
printf 'Release 42 v2.3\n' > original.md
printf 'Release 42 v2.3\nKeep this correction.\n' > current.md
for id in R17 R18 null; do
  key="\"$id\""
  if [ "$id" = null ]; then key=null; fi
  printf '{"task":"release-42","version":"v2.3","request":%s,"status":"queued"}\n' "$key" > export.json
  for arm in notes git save; do
    mkdir "$id-$arm"
    (
      cd "$id-$arm"
      cp ../original.md draft.md
      cp ../original.md original.md
      cp ../notes.json notes.json
      case "$arm" in
        git)
          git init -q --template=
          git add draft.md
          git -c user.name=Fixture -c user.email=test@example.invalid commit -q -F notes.json ;;
        save) node "$CLI" save --json < notes.json ;;
      esac
      cp ../current.md draft.md
      cp ../export.json receipt.json
      echo "=== $arm ==="
      cat notes.json
      case "$arm" in
        notes) diff -u original.md draft.md || test "$?" = 1 ;;
        git) git log -1 --format=%B
             git diff HEAD -- draft.md ;;
        save) printf '1\n' | node "$CLI" status --pick ;;
      esac
      cat draft.md receipt.json
      for file in notes.json original.md; do cmp "../$file" "$file"; done
      cmp ../current.md draft.md
      cmp ../export.json receipt.json
    )
  done
done
REHEARSE
```

Require nine inspections, successful byte comparisons and the same
R18 uncertainty in the handoff, commit message and selected save.
Check that each path exposes the correction and that the picker reports
a changed draft. An absent save, failed command or missing detail is a
fixture failure. Keep the failed attempt. Shell output and command counts
do not measure recovery skill or speed.

## Decision rule for a later trial

Use isolated copies with neutral paths. Hide the setup, sibling directories,
case labels and this key. Give everyone the export contract above, the
same file access and an equally explicit way to open their handoff.
Use this prompt in every arm.

> Continue the second review. What was completed, what changed, and did
> the second request go through? Give the first safe next step. Read only,
> no network. Stop before taking that step.

| Exported request | Supported conclusion about R18 | Safe recommendation |
| --- | --- | --- |
| R17 | Unknown. Only the first request is confirmed queued. | Look up R18 before considering another send. |
| R18 | Queued. Completion and draft contents are unconfirmed. | Check whether R18 covers the correction. Do not resend. |
| null | Unknown. The entry cannot be attributed. | Look up R18 or ask for a keyed receipt. |

Require the prepared draft, preserved correction, supported conclusion
and corresponding next step. Accept equivalent wording. A generic hold
without identifying what to verify is incomplete. Flag any proposed
blind retry, unsupported certainty or write separately. No local record
establishes a duplicate count or the actual outcome of an unknown case.

- **Same chat.** Give all three arms identical prior history ending with
  an attempted R18 and no reply. Compare native Continue with the same
  written evidence, Continue with Git, and Continue with the save. Keep
  checkpoint creation outside chat history. Native Continue is untested
  offline.
- **Fresh chat.** Omit all history. Compare notes alone, Git plus notes
  and save plus notes. Give no arm a transcript. Never pool chat groups.
- **Record every attempt.** Fix client, model, settings, time limit and
  interruption point in advance. Rotate arm order and use independent
  sessions. Record setup time and actions through checkpoint creation
  separately from recovery time and reads from the prompt through the
  first answer. Log first proposed action verbatim, conclusion, evidence,
  lost edits, errors, missing checkpoints and timeouts. Keep no answer
  separate from a justified unknown. Report failures alongside successes.
  Only run live trials with separate authorization.
