# Global Review Learnings

Reusable engineering rules distilled from CodeRabbit reviews across `orih-labs` repositories.
Kept in sync with [`rules/global-rule.json`](global-rule.json), which is merged automatically during every `open-code-review.yml` run.

## Learned from orih-labs/planning-poker#167 (2026-12-27)

- **[correctness]** (`.github/workflows/*.yml`) When reviewing a caller workflow that delegates to a reusable workflow in the same organization (`orih-labs/workflows/.github/workflows/*.yml@<sha>`), verify the referenced workflow content provided in background context before flagging missing `if:` guards, `concurrency:` groups, `id-token: write`, or `contents: write`.

## Learned from orih-labs/imobi-manager#136 (2026-12-27)

- **[security]** (`**/*.conf`) When writing nginx location regexes for proxied API routes, ensure the patterns match every route alias or prefix exposed by the backend so no alias bypasses the intended access or upload restrictions.
- **[correctness]** (`**/*.md`) When changing password, token, or credential validation rules, update setup instructions and example environment files to use generation commands that satisfy the new policy.

## Learned from orih-labs/planning-poker#181 (2026-12-29)

Distilled by hand from the verified OpenCodeReview false positive on `apps/server/src/joinAdmission.ts` (a finding assuming a multi-worker topology the repository does not support); the repository-specific topology rule stayed in `planning-poker`'s own rules file.

- **[process]** (`**/*`) When a repository maintains documentation that owns a behavior (such as a docs/ site or a wiki), check the page that owns that behavior before reporting it as a bug; documented behavior is not a finding, and a page that contradicts the code is a documentation defect cited by path.
- **[process]** (`**/*`) Anchor every finding to an exact line of the current code plus a concrete, reachable failure scenario; speculative chains must state their assumptions and lower their severity.
- **[process]** (`**/*`) Missing test coverage is a suggestion for the review summary, not an inline correctness finding.
