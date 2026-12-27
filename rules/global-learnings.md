# Global Review Learnings

Reusable engineering rules distilled from CodeRabbit reviews across `orih-labs` repositories.
Kept in sync with [`rules/global-rule.json`](global-rule.json), which is merged automatically during every `open-code-review.yml` run.

## Learned from orih-labs/renovate-config#8 (2026-12-27)

- **[correctness]** (`**/*.yml`) In workflow-level concurrency groups, include event eligibility in the group expression so rejected or ineligible events use a unique group (e.g., github.run_id) and cannot cancel active runs.
- **[correctness]** (`**/*.yml`) When triggering workflows from issue_comment events, explicitly resolve the target PR's base and head refs before invoking review actions; do not assume the reusable workflow derives them from the PR number.
