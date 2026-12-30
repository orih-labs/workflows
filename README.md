# Centralized Workflows (`orih-labs/workflows`)

This repository hosts reusable GitHub Actions workflows for the `orih-labs` organization — running 100% on GitHub Actions with **no external server and no database**.

It provides the **OpenCodeReview + CodeRabbit + Learn Loop**:

- **`open-code-review.yml`** (`alibaba/open-code-review`): incremental, sticky-summary, auto-resolving PR reviewer tuned for **OpenCode Go (`deepseek-v4.1-flash`)** with `thinking: disabled`, `x-opencode-session`, progress/status updates, all findings inline by default, inline `@orih explain` / `@orih resolve` commands, emoji reactions, AI-agent fix prompts, an optional LLM walkthrough, silent auto-resolution of outdated findings (the count is folded into the sticky summary instead of a per-thread reply), hourly verification of resolved findings via `reopen-resolved-poll.yml` (reopens a thread whose finding still reproduces at head), and `auto_approve_when_clean` (default `"true"`).
- **CodeRabbit clean gate**: once OCR finishes with zero findings, automatically posts `@coderabbitai review` (using optional human PAT `CODERABBIT_TRIGGER_TOKEN`) or posts a manual trigger reminder.
- **`learn-from-coderabbit.yml`**: listens for `coderabbitai[bot]` reviews across any org repository, distills new reusable rules with `deepseek-v4.1-flash`, and opens a PR in **`orih-labs/workflows`** updating [`rules/global-learnings.md`](rules/global-learnings.md) and [`rules/global-rule.json`](rules/global-rule.json) — which `open-code-review.yml` merges automatically on every future PR across the organization. The source PR's OCR sticky summary is updated with the new rules.
- **`learn-from-ocr.yml`**: repository-scoped learning loop for OCR's own findings. After a finding is resolved (manually or by the outdated sweep), the resolved-but-unlearned threads are triaged on the next review run: each one is re-verified against the current code before anything is learned, the triage verdict is posted as a thread reply, and only findings judged false positives are distilled into suppression rules that open a PR against the repository's own rules file (`.opencodereview/rule.json`), which the next review merges automatically. A human merges the PR; the loop never auto-merges.

---

## Structure

```text
.
├── .github/
│   ├── scripts/
│   │   ├── lib/                     # Shared helpers (commands, summaries, bot identity, reactions, LLM)
│   │   ├── tests/                   # node:test unit tests for the scripts
│   │   ├── detect-command.cjs       # Tolerant @orih command parser
│   │   ├── resolve-credentials.cjs  # OIDC / API key token resolution
│   │   ├── resolve-context.cjs      # PR metadata, merged rules, workflow background
│   │   ├── status-start.cjs         # Sticky progress comment + start reaction
│   │   ├── enhance-inline-comments.cjs
│   │   ├── resolve-outdated.cjs
│   │   ├── auto-approve.cjs
│   │   ├── reopen-resolved.cjs      # Scheduled poll entrypoint: reopens resolved OCR findings still present at head
│   │   ├── trigger-coderabbit.cjs
│   │   ├── inline-command.cjs       # @orih explain / @orih resolve in inline threads
│   │   ├── status-finalize.cjs      # Completion/failure summary + walkthrough/learnings
│   │   ├── command-reaction-finalize.cjs
│   │   ├── learn-from-coderabbit.cjs
│   │   └── learn-from-ocr.cjs       # Triages resolved OCR threads and distills repo rules
│   └── workflows/
│       ├── code-review.yml              # Unified reusable workflow (entrypoint for all repos)
│       ├── code-review-caller.yml       # Dogfood caller for this repository
│       ├── open-code-review.yml         # Internal OCR workflow + CodeRabbit clean gate (thin wrappers)
│       ├── reopen-resolved-poll.yml     # Hourly (`23 * * * *`) re-check of resolved OCR findings
│       ├── learn-from-coderabbit.yml    # Internal Hermes-style global learning loop (thin wrapper)
│       └── learn-from-ocr.yml           # Internal repository-scoped OCR learning loop (thin wrapper)
├── rules/
│   ├── global-learnings.md          # Human-readable global rules log
│   └── global-rule.json             # Global OpenCodeReview rules (auto-merged)
├── templates/
│   └── code-review-caller.yml       # Minimal single-file caller for org repos
└── README.md
```

### Workflow Scripts

All business logic lives in `.github/scripts/` as **JavaScript/Node.js (`.cjs`)** modules; the YAML workflows only contain orchestration and call:

```js
await require(`${process.env.RUNNER_TEMP}/ocr-scripts/status-start.cjs`)({ github, context, core });
```

At job start, the workflow checks out `orih-labs/workflows` at the commit of the running workflow (`job.workflow_sha`, i.e. the caller's pinned `uses:` ref), validates that the ref is a full 40-character commit SHA, copies `.github/scripts` into `$RUNNER_TEMP/ocr-scripts`, and removes the workspace copy so later `actions/checkout`/OCR steps cannot delete it. There is no mutable default: an explicit `scripts_ref` must also be a full commit SHA, and branch or tag names are rejected before anything is staged, so PR-controlled content is never executed with the App token. Callers normally do not pass `scripts_ref` at all — pinning `uses: orih-labs/workflows/...@<sha>` is enough.

Run the script tests locally with Node.js:

```bash
node --test .github/scripts/tests/*.test.cjs
```

---

## 1. GitHub App Permissions

When creating (or updating) the organization's GitHub App, configure under **Permissions & events > Repository permissions**:

| Permission | Level |
| :--- | :--- |
| **Contents** | `Read and write` |
| **Pull requests** | `Read and write` |
| **Issues** | `Read and write` |
| **Metadata** | `Read-only` *(required by default)* |

> No **Webhook** or external server is needed — install the App on the target repositories **and on `orih-labs/workflows`** (or organization-wide) so the token can read global rules and open global learning PRs. Comment reactions use the same Issues / Pull requests write access; a reaction failure is logged as a warning and does not block the review.

---

## 2. Secrets

Configure these under **Organization Settings > Secrets and variables > Actions > Secrets** (or repository secrets):

| Secret | Required | Description |
| :--- | :---: | :--- |
| `APP_ID` | Yes | Numeric ID of the GitHub App |
| `APP_PRIVATE_KEY` | Yes | Full contents of the GitHub App private key (`.pem`) |
| `OPENCODE_CLIENT_ID` | Conditional | OpenCode OAuth client ID for OIDC token exchange (preferred; no static key needed) |
| `OPENCODE_API_KEY` | Conditional | Static OpenCode Console/Go API key (`oc_sk_...`) — alternative to `OPENCODE_CLIENT_ID` |
| `CODERABBIT_TRIGGER_TOKEN` | Optional | Human PAT with permission to comment on PRs, used so CodeRabbit does not ignore `@coderabbitai review` from a bot account |

> **Never** commit `.pem` keys, tokens, or API keys to any repository.

---

## 3. Enabling OpenCodeReview + CodeRabbit + Learn Loop

Copy [`templates/code-review-caller.yml`](templates/code-review-caller.yml) to `.github/workflows/code-review.yml` in the target repository (27 lines total; all `if:` guards, `concurrency:` settings, and logic live centrally in `orih-labs/workflows`):

```bash
cp templates/code-review-caller.yml /path/to/target-repo/.github/workflows/code-review.yml
```

> **Updating an existing repo:** re-copy the template so the caller includes the `pull_request_review_comment` trigger. Without it, top-level `@orih` commands still work, but inline thread commands (`@orih explain` / `@orih resolve`) will not fire. Resolved-finding re-checks are **not** an event: `pull_request_review_thread` is a webhook-only event and is invalid as an Actions trigger, so they run centrally from `reopen-resolved-poll.yml` on the `orih-labs/workflows` **default branch** (hourly schedule). Callers need nothing new for that; the poll only sees repositories the App installation covers.

`walkthrough` can be set to `"false"` in the caller if you want to skip the optional LLM PR walkthrough.

`enable_coderabbit_learn` defaults to `"false"` to avoid leaking single-PR domain rules into `rules/global-rule.json` (`learn-from-ocr.yml` remains active for repository-local false positives). Add `with:` to the caller if you want to opt in to automatic CodeRabbit distillation:

```yaml
    with:
      enable_coderabbit_learn: "true"
```

### CodeRabbit Configuration (Web Dashboard)

CodeRabbit does not support loading `.coderabbit.yaml` from a separate central repository, so manage it centrally in the **CodeRabbit organization dashboard** (`https://app.coderabbit.ai` → **Settings > Reviews**) with **no per-repo `.coderabbit.yaml` file**:

- **`auto_review.enabled`**: `false` *(lets OpenCodeReview run first)*
- **`auto_approvals.enabled`**: `true` *(allows `@coderabbitai approve` / `@coderabbitai resolve`)*
- **`auto_approvals.allow_author_approval`**: `true` *(allows PR authors to request approval on their own PRs)*

> **Note for repos with `sha_pinning_required: true`:** replace `@main` in the caller's `uses:` line with a full 40-character commit SHA of `orih-labs/workflows`. The scripts checkout follows that same commit automatically; `scripts_ref` only exists as an explicit full-SHA override and rejects branch or tag names. All actions inside the reusable workflows are already pinned to full commit SHAs.

### How the Loop Works

```text
PR opened / updated (non-draft, non-bot)
  └─ OpenCodeReview runs (deepseek-v4.1-flash, OpenCode Go, effort & reasoning_effort: high)
       ├─ Findings posted? -> Fix them & push (OCR runs incrementally & auto-resolves fixed threads)
       └─ 0 findings?      -> Auto-approves PR (auto_approve_when_clean: "true") and
                              posts "@coderabbitai review" (if CODERABBIT_TRIGGER_TOKEN is set)
                              or posts a reminder to trigger CodeRabbit manually
                                └─ CodeRabbit posts review (coderabbitai[bot])
                                     └─ learn-from-coderabbit.yml (opt-in: enable_coderabbit_learn: "true")
                                          └─ Opens PR in orih-labs/workflows updating:
                                               • rules/global-learnings.md (org-wide log)
                                               • rules/global-rule.json    (merged by OCR on every org repo)
```

### Loop-Safety & Security Guards

- `open-code-review.yml` skips draft PRs, bot PRs, fork PRs, and `chore/learn-coderabbit-*` branches.
- Manual commands (restricted to `OWNER`, `MEMBER`, or `COLLABORATOR`; a comment must start with one of the recognized command prefixes below — other `@orih` mentions never start a command job):
  - `@orih review` — incremental review from the last checkpoint
  - `@orih full review` — full review from merge-base (ignores checkpoint and records a fresh one)
  - `@orih resolve` — resolves outdated OCR threads and posts the reason
  - `@orih approve` — approves the current PR commit under the bot identity
- Inline thread commands (reply inside an OCR-generated inline thread):
  - `@orih explain` — asks the configured LLM to explain the finding using the finding, reply, and `diff_hunk`; replies in the same thread
  - `@orih resolve` — verifies the finding against the current head first; resolves the thread and replies inline only when the finding is gone. If it still reproduces, the thread stays open and the reply shows the evidence.
- **Resolved thread re-checks (scheduled poll):** GitHub treats thread resolution as a webhook-only event (`pull_request_review_thread` is invalid as an Actions trigger), so `reopen-resolved-poll.yml` runs hourly (`cron: '23 * * * *'`, plus `workflow_dispatch`). It enumerates the repositories the App installation can see, walks their open non-draft PRs (bot PRs, forks, drafts and closed PRs skipped), and picks OCR-owned threads that are resolved by **any** actor. The hourly schedule runs from the default branch; `workflow_dispatch` is there for an on-demand check, but dispatch it from `main`: checkout has no `ref` and these scripts run with production App credentials.
  - Anchor file missing at head → the finding is gone; thread stays closed and the pair is cached as verified-resolved.
  - Thread still current (`isOutdated == false`, the anchored lines did not change) → the finding still reproduces (no LLM call) and the thread is reopened with `unresolveReviewThread` plus a short inline reply (`Still present at \`<sha>\`: …`); a stale bot approval at the same head is dismissed.
  - Thread outdated (`isOutdated == true`) or a file-level finding → the LLM decides from the finding text, old and new code; only an explicit `still present` verdict reopens. `resolved` leaves the thread closed; an ambiguous verdict, empty answer, or LLM/network error leaves the thread closed and is recorded in the sticky summary as "could not verify" and cached as `unknown@<headSha>` until the head moves (anti-loop).
  - Reopens are capped at 2 per thread per head SHA; after that the thread stays closed, is listed in the sticky summary as "resolved but still failing", and is cached as `capped@<headSha>` until the head moves. Threads not opened by the OpenCodeReview bot are ignored and per-repo/per-PR API failures are logged warnings that never fail the run.
  - Verified-resolved threads get **no comment at all**; resolved, unverified (`unknown@<headSha>`), and reopen-capped (`capped@<headSha>`) threads are remembered in an `actions/cache` state file so the next hourly run skips them until the head moves (no repeated LLM calls). A missing or corrupt state file is treated as empty state, never a failure.
  - At most 10 LLM verifications per run (unchanged-anchor checks are free and always run); the run log prints the updated count. The App must be installed on the repositories to poll, and the workflow reuses `APP_ID` / `APP_PRIVATE_KEY` — no new secret.
  - Expect up to an hour of latency between a fix being reverted and the thread reopening, and re-check state to lag the schedule if the workflow is disabled on the default branch.
  - While any OpenCodeReview thread is unresolved, `auto-approve.cjs` refuses to approve (it reads thread state from the API on every run) and dismisses an existing bot approval submitted at the same head, so a reopened finding re-blocks the gate.
- `learn-from-coderabbit.yml` fires only on `pull_request_review` (`submitted`) authored by `coderabbitai[bot]`, skips fork PRs, and skips `chore/learn-coderabbit-*` branches to prevent infinite loops.
- Learning rules are **never** pushed directly to the default branch — every update arrives as a Conventional Commits PR (`chore(review): learn rules from coderabbit pr #<n>`).

### Review UX and Interactions

- **One sticky summary per PR:** OpenCodeReview reuses a single top-level comment for progress and the final summary. During a run it shows a text checklist (context/rules loaded, files/lines changed, review in progress, inline publication, final checks) with a link to the workflow logs; no GIF or external asset is used. At the end the comment contains a completion/failure status, the OCR coverage summary, and optional walkthrough/learnings sections.
- **Findings are inline by default:** `route_severity_below` and `route_categories` default to empty, so every finding with a valid diff line is posted inline. Only findings without valid line info, or inline comments the GitHub API rejects, fall back to the summary with an explicit warning.
- **Emoji reactions:** on `@orih` command comments and inline commands the bot reacts with 👀 while working, then replaces it with 🎉 (clean/zero findings), 🚀 (completed), or 😕 (failed/error). Reactions are best-effort and never fail a review. GitHub does not emit Actions events for reactions, so reactions are acknowledgements — commands are driven by comments. Thread resolutions emit no Actions event either (webhook only), which is why resolved findings are re-checked by `reopen-resolved-poll.yml` on a schedule. Outdated findings that the OCR action auto-resolves are fixed silently: its `comments_resolved` output is folded into the sticky summary (`Auto-resolved N outdated finding(s)`) instead of a per-thread reply, while the explicit `@orih resolve` command still replies inline.
- **Inline comment enhancements:** new inline comments from the current run receive a short footer with the `@orih explain` / `@orih resolve` hints and a collapsible “Prompt for AI agents” block containing path, line, finding context, and safety instructions.
- **Walkthrough:** when `walkthrough` is `"true"` (default) and `llm_protocol` is `openai`, a concise LLM walkthrough (overview, grouped file table, change type, estimated review effort) is added to the sticky summary. Failure to generate it is non-fatal and leaves the OCR summary intact.
- **Learnings transparency:** the completion summary lists the merged global/repo rules loaded for the run in a collapsed `Learnings used` section. When `learn-from-coderabbit.yml` opens a global learning PR, it appends a `Learnings added` section to the source PR's sticky summary (falling back to a top-level comment only if no OCR summary exists).
- **Checkpoint and failure safety:** the progress comment preserves `<!-- ocr-checkpoint:v1 ... -->` markers so incremental ranges keep working, and embeds a compact backup of the previous summary so a cancelled run does not lose it. A same-head no-op restores the previous summary; failures restore the previous summary/checkpoint (or show an error with logs when there is none); an ownership marker prevents a cancelled/stale run from overwriting a newer run's comment. Auto-approval and CodeRabbit triggers are skipped when OCR reports `publication_stop_reason`. `<code-review.yml>` concurrency: `pull_request` runs and `@orih review`/`@orih full` commands share the `review` group and cancel each other (`cancel-in-progress: true`; literal `startsWith` in Actions expressions, so typo/spacing variants accepted by the script parser run in their own `command-<id>` group), while every other command invocation (issue comment or inline review comment) gets its own `command-<comment id>` group with `cancel-in-progress: false`, so they never cancel a running review and are never cancelled by it. `reopen-resolved-poll.yml` has its own `reopen-resolved-poll` group (`cancel-in-progress: false`), so a scheduled poll never runs concurrently with itself and never touches a review run.
- **Limitations:** per-file progress is streamed to the workflow logs (`stream_progress: true`), not updated live inside the comment (the upstream OCR action reviews and publishes in one step). `@orih explain` and the LLM walkthrough require `llm_protocol: openai`; other protocols are skipped gracefully.

### Important Note on CodeRabbit Triggering

CodeRabbit typically ignores `@coderabbitai review` comments posted by other bots (including GitHub App bots) to prevent loops:

- **Fully automatic:** add a fine-grained PAT (Issues: Read & write / Pull requests: Read & write) from a human account as the `CODERABBIT_TRIGGER_TOKEN` secret.
- **Semi-automatic (no PAT needed):** leave `CODERABBIT_TRIGGER_TOKEN` unset; the workflow posts a short reminder comment once OCR is clean so you can reply `@coderabbitai review`.
