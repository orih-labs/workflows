# Global Review Learnings

Reusable engineering rules distilled from CodeRabbit reviews across `orih-labs` repositories.
Kept in sync with [`rules/global-rule.json`](global-rule.json), which is merged automatically during every `open-code-review.yml` run.

## Learned from orih-labs/planning-poker#167 (2026-12-27)

- **[correctness]** (`.github/workflows/*.yml`) When reviewing a caller workflow that delegates to a reusable workflow in the same organization (`orih-labs/workflows/.github/workflows/*.yml@<sha>`), verify the referenced workflow content provided in background context before flagging missing `if:` guards, `concurrency:` groups, `id-token: write`, or `contents: write`.

## Learned from orih-labs/imobi-manager#136 (2026-12-27)

- **[security]** (`**/*.conf`) When writing nginx location regexes for proxied API routes, ensure the patterns match every route alias or prefix exposed by the backend so no alias bypasses the intended access or upload restrictions.
- **[correctness]** (`**/*.md`) When changing password, token, or credential validation rules, update setup instructions and example environment files to use generation commands that satisfy the new policy.

## Learned from orih-labs/planning-poker#177 (2026-12-29)

- **[testing]** (`**/*.test.*`) When testing that a state is cleared or a request fails, deliver or trigger a subsequent event/request and assert the state remains cleared or the error belongs only to the new request, so stale state cannot mask regressions.
- **[correctness]** (`**/*`) When a user explicitly leaves or disconnects from a session, track that explicit state and prevent later broadcasts or updates from restoring the cleared session state until the user explicitly rejoins.
