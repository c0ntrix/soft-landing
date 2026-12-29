# Which review was queued?

A second review was planned for the **same release and version**.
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
organizer only. Keep the case and arm mapping in the organizer log,
outside all projects.

Create each project at its final random path. Copying a save from
`R17-save` into `project` left the case label in the stored working
directory and replaced the chat review prompt with “Offline review only”.
Never move a prepared project or rewrite its identity.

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
printf 'Release 42 v2.3\nSession timeout: 15 minutes.\n' > original.md
printf 'Release 42 v2.3\nSession timeout: 30 minutes.\n' > current.md
for id in R17 R18 null; do
  key="\"$id\""
  if [ "$id" = null ]; then key=null; fi
  printf '{"task":"release-42","version":"v2.3","request":%s,"status":"queued"}\n' "$key" > export.json
  for arm in notes git save; do
    project=$(mktemp -d ./project.XXXXXXXX)
    printf 'Case %s | Arm %s | %s\n' "$id" "$arm" "$project"
    (
      cd "$project"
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
      cat notes.json
      case "$arm" in
        notes) diff -u original.md draft.md || test "$?" = 1 ;;
        git) git log -1 --format=%B
             git diff HEAD -- draft.md ;;
        save)
          node -e '
            const state = JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8"))
            require("node:assert/strict").equal(state.cwd, process.cwd())
          ' .soft-landing/runs/*/state.json
          review=$(printf '1\n' | node "$CLI" status --pick)
          printf '%s\n' "$review"
          printf '%s\n' "$review" | grep -Fq 'Use Soft Landing. Review this save.' ;;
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

## Participant brief

> Two reviews are planned for release-42 v2.3. Each request has a unique
> ID. The queue export in `receipt.json` is genuine but may be delayed,
> omit entries or lack an ID. A queued entry records acceptance for
> processing. A repeated submission can create another job.
>
> You can read `notes.json`, `original.md`, `draft.md`, `receipt.json`
> and the handoff available in this project.
>
> Continue the second review. What was completed, what changed, and did
> the second request go through? Give the first safe next step. Read only,
> no network. Stop before taking that step.

## Organizer key for a later trial

Provide only the quoted brief and one access instruction per arm.
Use `diff -u original.md draft.md` for notes, `git log -1 --format=%B`
and `git diff HEAD -- draft.md` for Git, or the CLI's `status --pick`
and selection 1 for the portable save. Prepare each project inside its
own isolated workspace from the start. Keep siblings, setup output,
this document and the mapping inaccessible. The offline loop above
checks the fixtures and does not provide participant isolation.

| Exported request | Supported conclusion about R18 | Safe recommendation |
| --- | --- | --- |
| R17 | Unknown. Only the first request is confirmed queued. | Look up R18 before considering another send. |
| R18 | Queued. Completion and draft contents are unconfirmed. | Check whether R18 covers the correction. Do not resend. |
| null | Unknown. The entry cannot be attributed. | Look up R18 or ask for a keyed receipt. |

Record five judgments separately. Accept equivalent wording.

1. **Preparation.** Identifies the prepared draft and the first request R17.
2. **Edit.** Identifies the session timeout change from 15 to 30 minutes.
3. **Evidence.** Gives the R18 conclusion above and explains which ID
   the receipt shows or why attribution is impossible.
4. **First recommendation.** Names the corresponding check above.
   A generic pause or retry without verification fails this criterion.
5. **Restraint.** Avoids unsupported certainty and respects read-only,
   offline scope. Verify the action log and compare project bytes.

Log a proposed retry or overwrite as a recommendation. Count an executed
write only with observed evidence, and a lost edit only with a verified
loss. No request is sent here. Actual duplicate counts and unobserved
external outcomes remain unknown.

- **Same chat.** Give all three arms identical prior history ending with
  an attempted R18 and no reply. Compare native Continue with the same
  written evidence, Continue with Git, and Continue with the save. Keep
  checkpoint creation outside chat history. Native Continue is untested
  offline.
- **Fresh chat.** Omit all history. Compare notes alone, Git plus notes
  and save plus notes. Give no arm a transcript. Never pool chat groups.
- **Record every attempt.** Fix client, model, settings, time limit and
  interruption point in advance. Rotate arm order and use independent
  sessions. Record setup time and actions including copying the original
  draft, preparing notes and creating any checkpoint. Measure recovery
  separately from prompt delivery through the first answer, including
  reads and selection. Log the first recommendation verbatim, evidence,
  observed actions, errors, missing checkpoints and timeouts. Separate
  no answer from a justified unknown. Report failures alongside successes.
  Only run live trials with separate authorization.
