# Global Review Learnings

Reusable engineering rules distilled from CodeRabbit reviews across `orih-labs` repositories.
Kept in sync with [`rules/global-rule.json`](global-rule.json), which is merged automatically during every `open-code-review.yml` run.

## Learned from orih-labs/planning-poker#167 (2026-12-27)

- **[correctness]** (`.github/workflows/*.yml`) When reviewing a caller workflow that delegates to a reusable workflow in the same organization (`orih-labs/workflows/.github/workflows/*.yml@<sha>`), verify the referenced workflow content provided in background context before flagging missing `if:` guards, `concurrency:` groups, `id-token: write`, or `contents: write`.

## Learned from orih-labs/planning-poker#168 (2026-12-27)

- **[correctness]** (`**/*.ts`) When an operation resets round or session state, also reset any associated countdown timer so the new round does not inherit the previous round's expiry.

## Learned from orih-labs/workflows#12 (2026-12-27)

- **[correctness]** (`**/*.cjs`) When parsing user-supplied command text, exclude opposite-meaning words (for example, 'unapprove' or 'unresolve') from approval and resolution command matching.
- **[correctness]** (`.github/workflows/*.yml`) When a workflow executes scripts from the repository, check out and select scripts from the workflow's merged revision rather than an arbitrary ref.
- **[correctness]** (`.github/workflows/*.yml`) Do not place non-review commands in the same concurrency cancellation group as review jobs, so unrelated commands cannot cancel an in-progress review.
- **[correctness]** (`**/*.cjs`) Coordinate all writers of a shared sticky comment or summary so concurrent jobs cannot overwrite each other's updates.
- **[correctness]** (`**/*.cjs`) Paginate API list lookups (such as review-thread or comment queries) instead of assuming a single page contains all results.
- **[correctness]** (`**/*.cjs`) When requesting JSON from an LLM API, explicitly disable streaming before parsing the response.
- **[correctness]** (`**/*.cjs`) When constructing a multi-line finding range, use the finding's start line as the range start rather than the end line.
- **[correctness]** (`**/*.cjs`) When transforming markdown or HTML, preserve angle brackets inside inline code spans and fenced code blocks.
- **[correctness]** (`**/*.cjs`) Report a resolution or mutation as successful only after the underlying API mutation succeeds.
