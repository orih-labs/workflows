# Global Review Learnings

Reusable engineering rules distilled from CodeRabbit reviews across `orih-labs` repositories.
Kept in sync with [`rules/global-rule.json`](global-rule.json), which is merged automatically during every `open-code-review.yml` run.

## Learned from orih-labs/planning-poker#167 (2026-12-27)

- **[correctness]** (`.github/workflows/*.yml`) When reviewing a caller workflow that delegates to a reusable workflow in the same organization (`orih-labs/workflows/.github/workflows/*.yml@<sha>`), verify the referenced workflow content provided in background context before flagging missing `if:` guards, `concurrency:` groups, `id-token: write`, or `contents: write`.
