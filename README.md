# Centralized Workflows (`orih-labs/workflows`)

This repository hosts reusable GitHub Actions workflows for the `orih-labs` organization — running 100% on GitHub Actions with **no external server and no database**.

It provides the **OpenCodeReview + CodeRabbit + Learn Loop**:

- **`open-code-review.yml`** (`alibaba/open-code-review`): incremental, sticky-summary, auto-resolving PR reviewer tuned for **OpenCode Go (`deepseek-v4.1-flash`)** with `thinking: disabled`, `x-opencode-session`, progress/status updates, all findings inline by default, inline `@orih explain` / `@orih resolve` commands, emoji reactions, AI-agent fix prompts, an optional LLM walkthrough, automatic resolution replies, and `auto_approve_when_clean` (default `"true"`).
- **CodeRabbit clean gate**: once OCR finishes with zero findings, automatically posts `@coderabbitai review` (using optional human PAT `CODERABBIT_TRIGGER_TOKEN`) or posts a manual trigger reminder.
- **`learn-from-coderabbit.yml`**: listens for `coderabbitai[bot]` reviews across any org repository, distills new reusable rules with `deepseek-v4.1-flash`, and opens a PR in **`orih-labs/workflows`** updating [`rules/global-learnings.md`](rules/global-learnings.md) and [`rules/global-rule.json`](rules/global-rule.json) — which `open-code-review.yml` merges automatically on every future PR across the organization. The source PR's OCR sticky summary is updated with the new rules.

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
│   │   ├── trigger-coderabbit.cjs
│   │   ├── inline-command.cjs       # @orih explain / @orih resolve in inline threads
│   │   ├── status-finalize.cjs      # Completion/failure summary + walkthrough/learnings
│   │   ├── command-reaction-finalize.cjs
│   │   └── learn-from-coderabbit.cjs
│   └── workflows/
│       ├── code-review.yml              # Unified reusable workflow (entrypoint for all repos)
│       ├── code-review-caller.yml       # Dogfood caller for this repository
│       ├── open-code-review.yml         # Internal OCR workflow + CodeRabbit clean gate (thin wrappers)
│       └── learn-from-coderabbit.yml    # Internal Hermes-style global learning loop (thin wrapper)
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

Copy [`templates/code-review-caller.yml`](templates/code-review-caller.yml) to `.github/workflows/code-review.yml` in the target repository (22 lines total; all `if:` guards, `concurrency:` settings, and logic live centrally in `orih-labs/workflows`):

```bash
cp templates/code-review-caller.yml /path/to/target-repo/.github/workflows/code-review.yml
```

> **Updating an existing repo:** re-copy the template so the caller includes the `pull_request_review_comment` trigger. Without that event, top-level `@orih` commands still work, but inline thread commands (`@orih explain` / `@orih resolve`) will not fire.

`walkthrough` can be set to `"false"` in the caller if you want to skip the optional LLM PR walkthrough.

### CodeRabbit Configuration (Web Dashboard)

CodeRabbit does not support loading `.coderabbit.yaml` from a separate central repository, so manage it centrally in the **CodeRabbit organization dashboard** (`https://app.coderabbit.ai` → **Settings > Reviews**) with **no per-repo `.coderabbit.yaml` file**:

- **`auto_review.enabled`**: `false` *(lets OpenCodeReview run first)*
- **`auto_approvals.enabled`**: `true` *(allows `@coderabbitai approve` / `@coderabbitai resolve`)*
- **`auto_approvals.allow_author_approval`**: `true` *(allows PR authors to request approval on their own PRs)*

> **Note for repos with `sha_pinning_required: true`:** replace `@main` in the caller's `uses:` line with a full 40-character commit SHA of `orih-labs/workflows`. The scripts checkout follows that same commit automatically; `scripts_ref` only exists as an explicit full-SHA override and rejects branch or tag names. All actions inside the reusable workflows are already pinned to full commit SHAs.

### How the Loop Works

```text
PR opened / updated (non-draft, non-bot)
  └─ OpenCodeReview runs (deepseek-v4.1-flash, OpenCode Go, thinking disabled)
       ├─ Findings posted? -> Fix them & push (OCR runs incrementally & auto-resolves fixed threads)
       └─ 0 findings?      -> Auto-approves PR (auto_approve_when_clean: "true") and
                              posts "@coderabbitai review" (if CODERABBIT_TRIGGER_TOKEN is set)
                              or posts a reminder to trigger CodeRabbit manually
                                └─ CodeRabbit posts review (coderabbitai[bot])
                                     └─ learn-from-coderabbit.yml extracts new reusable rules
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
  - `@orih resolve` — resolves that specific review thread and replies inline
- `learn-from-coderabbit.yml` fires only on `pull_request_review` (`submitted`) authored by `coderabbitai[bot]`, skips fork PRs, and skips `chore/learn-coderabbit-*` branches to prevent infinite loops.
- Learning rules are **never** pushed directly to the default branch — every update arrives as a Conventional Commits PR (`chore(review): learn rules from coderabbit pr #<n>`).

### Review UX and Interactions

- **One sticky summary per PR:** OpenCodeReview reuses a single top-level comment for progress and the final summary. During a run it shows a text checklist (context/rules loaded, files/lines changed, review in progress, inline publication, final checks) with a link to the workflow logs; no GIF or external asset is used. At the end the comment contains a completion/failure status, the OCR coverage summary, and optional walkthrough/learnings sections.
- **Findings are inline by default:** `route_severity_below` and `route_categories` default to empty, so every finding with a valid diff line is posted inline. Only findings without valid line info, or inline comments the GitHub API rejects, fall back to the summary with an explicit warning.
- **Emoji reactions:** on `@orih` command comments and inline commands the bot reacts with 👀 while working, then replaces it with 🎉 (clean/zero findings), 🚀 (completed), or 😕 (failed/error). Reactions are best-effort and never fail a review. GitHub does not emit Actions events for reactions or thread resolutions, so reactions are acknowledgements — commands are driven by comments.
- **Inline comment enhancements:** new inline comments from the current run receive a short footer with the `@orih explain` / `@orih resolve` hints and a collapsible “Prompt for AI agents” block containing path, line, finding context, and safety instructions.
- **Walkthrough:** when `walkthrough` is `"true"` (default) and `llm_protocol` is `openai`, a concise LLM walkthrough (overview, grouped file table, change type, estimated review effort) is added to the sticky summary. Failure to generate it is non-fatal and leaves the OCR summary intact.
- **Learnings transparency:** the completion summary lists the merged global/repo rules loaded for the run in a collapsed `Learnings used` section. When `learn-from-coderabbit.yml` opens a global learning PR, it appends a `Learnings added` section to the source PR's sticky summary (falling back to a top-level comment only if no OCR summary exists).
- **Checkpoint and failure safety:** the progress comment preserves `<!-- ocr-checkpoint:v1 ... -->` markers so incremental ranges keep working, and embeds a compact backup of the previous summary so a cancelled run does not lose it. A same-head no-op restores the previous summary; failures restore the previous summary/checkpoint (or show an error with logs when there is none); an ownership marker prevents a cancelled/stale run from overwriting a newer run's comment. Auto-approval and CodeRabbit triggers are skipped when OCR reports `publication_stop_reason`. `<code-review.yml>` concurrency: `pull_request` runs share the `review` group and cancel each other (`cancel-in-progress: true`), while every command invocation (issue comment or inline review comment) gets its own `command-<comment id>` group with `cancel-in-progress: false`, so commands never cancel a running review and are never cancelled by it.
- **Limitations:** per-file progress is streamed to the workflow logs (`stream_progress: true`), not updated live inside the comment (the upstream OCR action reviews and publishes in one step). `@orih explain` and the LLM walkthrough require `llm_protocol: openai`; other protocols are skipped gracefully.

### Important Note on CodeRabbit Triggering

CodeRabbit typically ignores `@coderabbitai review` comments posted by other bots (including GitHub App bots) to prevent loops:

- **Fully automatic:** add a fine-grained PAT (Issues: Read & write / Pull requests: Read & write) from a human account as the `CODERABBIT_TRIGGER_TOKEN` secret.
- **Semi-automatic (no PAT needed):** leave `CODERABBIT_TRIGGER_TOKEN` unset; the workflow posts a short reminder comment once OCR is clean so you can reply `@coderabbitai review`.
