# Centralized Workflows (`orih-labs/workflows`)

This repository hosts reusable GitHub Actions workflows for the `orih-labs` organization — running 100% on GitHub Actions with **no external server and no database**.

It provides the **OpenCodeReview + CodeRabbit + Learn Loop**:

- **`open-code-review.yml`** (`alibaba/open-code-review`): incremental, sticky-summary, auto-resolving PR reviewer tuned for **OpenCode Go (`deepseek-v4.1-flash`)** with `thinking: disabled`, `x-opencode-session`, automatic resolution replies explaining why outdated threads were closed, and `auto_approve_when_clean` (default `"true"`).
- **CodeRabbit clean gate**: once OCR finishes with zero findings, automatically posts `@coderabbitai review` (using optional human PAT `CODERABBIT_TRIGGER_TOKEN`) or posts a manual trigger reminder.
- **`learn-from-coderabbit.yml`**: listens for `coderabbitai[bot]` reviews across any org repository, distills new reusable rules with `deepseek-v4.1-flash`, and opens a PR in **`orih-labs/workflows`** updating [`rules/global-learnings.md`](rules/global-learnings.md) and [`rules/global-rule.json`](rules/global-rule.json) — which `open-code-review.yml` merges automatically on every future PR across the organization.

---

## Structure

```text
.
├── .github/workflows/
│   ├── code-review.yml              # Unified reusable workflow (entrypoint for all repos)
│   ├── code-review-caller.yml       # Dogfood caller for this repository
│   ├── open-code-review.yml         # Internal OCR workflow + CodeRabbit clean gate
│   └── learn-from-coderabbit.yml    # Internal Hermes-style global learning loop
├── rules/
│   ├── global-learnings.md          # Human-readable global rules log
│   └── global-rule.json             # Global OpenCodeReview rules (auto-merged)
├── templates/
│   └── code-review-caller.yml       # Minimal single-file caller for org repos
└── README.md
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

> No **Webhook** or external server is needed — install the App on the target repositories **and on `orih-labs/workflows`** (or organization-wide) so the token can read global rules and open global learning PRs.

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

Copy [`templates/code-review-caller.yml`](templates/code-review-caller.yml) to `.github/workflows/code-review.yml` in the target repository (21 lines total; all `if:` guards, `concurrency:` settings, and logic live centrally in `orih-labs/workflows`):

```bash
cp templates/code-review-caller.yml /path/to/target-repo/.github/workflows/code-review.yml
```

### CodeRabbit Configuration (Web Dashboard)

CodeRabbit does not support loading `.coderabbit.yaml` from a separate central repository, so manage it centrally in the **CodeRabbit organization dashboard** (`https://app.coderabbit.ai` → **Settings > Reviews**) with **no per-repo `.coderabbit.yaml` file**:

- **`auto_review.enabled`**: `false` *(lets OpenCodeReview run first)*
- **`auto_approvals.enabled`**: `true` *(allows `@coderabbitai approve` / `@coderabbitai resolve`)*
- **`auto_approvals.allow_author_approval`**: `true` *(allows PR authors to request approval on their own PRs)*

> **Note for repos with `sha_pinning_required: true`:** replace `@main` in the caller workflows' `uses:` lines with the full 40-character commit SHA of `orih-labs/workflows`. All actions inside the reusable workflows are already pinned to full commit SHAs.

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
- Manual commands (restricted to `OWNER`, `MEMBER`, or `COLLABORATOR`):
  - `@orih review` — incremental review from the last checkpoint
  - `@orih full review` — full review from merge-base (ignores checkpoint)
  - `@orih resolve` — resolves outdated OCR threads and posts the reason
  - `@orih approve` — approves the current PR commit under the bot identity
- `learn-from-coderabbit.yml` fires only on `pull_request_review` (`submitted`) authored by `coderabbitai[bot]`, skips fork PRs, and skips `chore/learn-coderabbit-*` branches to prevent infinite loops.
- Learning rules are **never** pushed directly to the default branch — every update arrives as a Conventional Commits PR (`chore(review): learn rules from coderabbit pr #<n>`).

### Important Note on CodeRabbit Triggering

CodeRabbit typically ignores `@coderabbitai review` comments posted by other bots (including GitHub App bots) to prevent loops:

- **Fully automatic:** add a fine-grained PAT (Issues: Read & write / Pull requests: Read & write) from a human account as the `CODERABBIT_TRIGGER_TOKEN` secret.
- **Semi-automatic (no PAT needed):** leave `CODERABBIT_TRIGGER_TOKEN` unset; the workflow posts a short reminder comment once OCR is clean so you can reply `@coderabbitai review`.
