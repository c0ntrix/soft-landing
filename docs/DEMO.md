# Would you send it again?

*Simulated example · No installation needed*

With 15% of the five-hour quota left, your coding agent saved its plan
in Soft Landing.
It asked for a review of the release notes and paused at 5%.
You never saw a reply.

After the reset, you ask in the same chat

> Use Soft Landing. Check whether the review request went through.
> Show me what you found before sending anything again.

Your agent checks the save and compares the files.

```text
Uncertain   Review request
Saved step  Request a review.

Files now
Changed     draft.md
Missing     outline.md
Created     receipt.json

Next        Verify before retrying.
```

<details>
<summary><strong>Open receipt.json</strong></summary>

```json
{
  "number": 42,
  "version": "v2.3",
  "status": "queued"
}
```

**Review #42 is already queued.** Sending the request again could
create a duplicate. There’s one more thing to check.

</details>

<details>
<summary><strong>Read the current draft</strong></summary>

```text
Release notes v2.4
```

The queued review covers **v2.3**. Check whether to update the existing
request before sending v2.4. Find out what happened to the outline, too.

</details>

## Try it locally

[Install Soft Landing](../README.md#install) and ask your agent
`Show me the Soft Landing demo.` Or run this from a source checkout
with Node.js 22+.

```sh
node src/cli.js demo
```

The command creates a temporary project, saves progress, compares the
files and removes the project. It uses simulated quota readings and a
local receipt. It needs no account or network access.

In your own project, Soft Landing checks only the paths in the save.
Your agent still needs to verify the result with the service you used.
A missing receipt alone can’t tell you whether the request went through.
