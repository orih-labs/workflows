# Global Review Learnings

Reusable engineering rules distilled from CodeRabbit reviews across `orih-labs` repositories.
Kept in sync with [`rules/global-rule.json`](global-rule.json), which is merged automatically during every `open-code-review.yml` run.

## Learned from orih-labs/planning-poker#167 (2026-12-27)

- **[correctness]** (`.github/workflows/*.yml`) When reviewing a caller workflow that delegates to a reusable workflow in the same organization (`orih-labs/workflows/.github/workflows/*.yml@<sha>`), verify the referenced workflow content provided in background context before flagging missing `if:` guards, `concurrency:` groups, `id-token: write`, or `contents: write`.

## Learned from orih-labs/planning-poker#168 (2026-12-27)

- **[correctness]** (`**/*.ts`) When an operation resets round or session state, also reset any associated countdown timer so the new round does not inherit the previous round's expiry.

## Learned from orih-labs/imobi-manager#136 (2026-12-27)

- **[security]** (`**/*.conf`) When writing nginx location regexes for proxied API routes, ensure the patterns match every route alias or prefix exposed by the backend so no alias bypasses the intended access or upload restrictions.
- **[correctness]** (`**/*.md`) When changing password, token, or credential validation rules, update setup instructions and example environment files to use generation commands that satisfy the new policy.

## Learned from orih-labs/planning-poker#177 (2026-12-29)

- **[correctness]** (`**/*.ts`) When clearing tab-scoped state after a failed restoration or cleanup, remove only the current tab's entries and preserve newer same-key records written by other tabs.
- **[testing]** (`**/*.test.ts`) When testing a token or credential comparison, include the credential in every request under test so the test exercises the intended comparison rather than a credential-less path.

## Learned from orih-labs/planning-poker#177 (2026-12-29)

- **[correctness]** (`**/*.ts`) When validating persisted identifiers that the server normalizes (for example by trimming), normalize them the same way before comparison and return the normalized value so client-side checks match server responses.
- **[testing]** (`**/*.test.ts`) Ensure test fixtures and request payloads actually include the credential or token named in the test's intent so the test exercises the intended path rather than a credential-less branch.
- **[correctness]** (`**/*.ts`) When the server confirms a shared resource is permanently gone, clear all shared records for that resource regardless of whether the current tab holds a session token, while preserving newer-token protection for stale restore refusals.
