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

- **[process]** (`**/*`) Check the documentation that owns a behavior before reporting it as a regression; documented behavior is context, not automatic proof of a bug, and it does not exempt the behavior from correctness or security review. When documentation and code disagree, report the mismatch citing the page by path and judge from evidence which side regressed instead of presuming it. Softened after review on orih-labs/workflows#21; the strict, docs-authoritative form stays in `planning-poker`, whose update-wiki policy makes the pages the source of truth.
- **[process]** (`**/*`) Anchor every finding to an exact line of the current code plus a concrete, reachable failure scenario; speculative chains must state their assumptions and lower their severity.
- **[process]** (`**/*`) Missing test coverage is a suggestion for the review summary, not an inline correctness finding.

## Curated org-wide rules (2026-12-30)

- **[maintainability]** (`**/*`) When disabling, replacing, or removing a workflow, feature, or helper, flag any unused files, exports, imports, tests, or documentation left behind as dead code.
