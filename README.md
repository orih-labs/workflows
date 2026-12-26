# Centralized Workflows (`orih-labs/workflows`)

This repository hosts reusable GitHub Actions workflows for the `orih-labs` organization — all running 100% on GitHub Actions with **no external server and no database**.

It provides two review options:

1. **OpenCodeReview + CodeRabbit + Learn Loop *(recommended)***:
   - **`open-code-review.yml`** (`alibaba/open-code-review`): incremental, sticky-summary, auto-resolving PR reviewer tuned for **OpenCode Go (`deepseek-v4.1-flash`)** with `thinking: disabled` and `x-opencode-session`.
   - **CodeRabbit clean gate**: once OCR finishes with zero findings, automatically posts `@coderabbitai review` (using optional human PAT `CODERABBIT_TRIGGER_TOKEN`) or posts a manual trigger reminder.
   - **`learn-from-coderabbit.yml`**: listens for `coderabbitai[bot]` reviews, distills new reusable rules with `deepseek-v4.1-flash`, and opens a PR updating **both** `.agents/rules/review-learnings.md` (read by OpenCode CLI via `opencode.jsonc`) and `.opencodereview/rule.json` (read by OpenCodeReview on future PRs).
2. **PR-Agent (legacy/alternative)**:
   - **`pr-agent.yml`** (`qodo-ai/pr-agent`): on-demand `/review`, `/improve`, `/describe`, and `/ask` commands.

---

## Structure

```text
.
├── .github/workflows/
│   ├── open-code-review.yml         # Reusable OCR workflow + CodeRabbit clean gate
│   ├── learn-from-coderabbit.yml    # Reusable Hermes-style learning loop (PR-based)
│   └── pr-agent.yml                 # Reusable PR-Agent workflow
├── .pr_agent.toml                   # Organization-wide PR-Agent config
├── templates/
│   ├── ocr-caller.yml               # Caller template for OpenCodeReview
│   ├── learn-coderabbit-caller.yml  # Caller template for CodeRabbit learning loop
│   ├── .coderabbit.yaml             # Recommended CodeRabbit config (auto_review off)
│   └── pr-agent-caller.yml          # Caller template for PR-Agent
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

> No **Webhook** or external server is needed — install the App on the target repositories **and on `orih-labs/workflows`** (or organization-wide).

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
| `OPENAI_API_KEY` | Optional | Direct OpenAI key (PR-Agent only) |
| `ANTHROPIC_API_KEY` | Optional | Direct Anthropic key (PR-Agent only) |
| `GEMINI_API_KEY` | Optional | Direct Google AI Studio key (PR-Agent only) |

> **Never** commit `.pem` keys, tokens, or API keys to any repository.

---

## 3. Enabling OpenCodeReview + CodeRabbit + Learn Loop

Copy these three templates into the target repository:

```bash
cp templates/ocr-caller.yml /path/to/target-repo/.github/workflows/open-code-review.yml
cp templates/learn-coderabbit-caller.yml /path/to/target-repo/.github/workflows/learn-from-coderabbit.yml
cp templates/.coderabbit.yaml /path/to/target-repo/.coderabbit.yaml
```

> **Note for repos with `sha_pinning_required: true`:** replace `@main` in the caller workflows' `uses:` lines with the full 40-character commit SHA of `orih-labs/workflows`. All actions inside the reusable workflows are already pinned to full commit SHAs.

### How the Loop Works

```text
PR opened / updated (non-draft, non-bot)
  └─ OpenCodeReview runs (deepseek-v4.1-flash, OpenCode Go, thinking disabled)
       ├─ Findings posted? -> Fix them & push (OCR runs incrementally & auto-resolves fixed threads)
       └─ 0 findings?      -> Posts "@coderabbitai review" (if CODERABBIT_TRIGGER_TOKEN is set)
                              or posts a reminder to trigger CodeRabbit manually
                                └─ CodeRabbit posts review (coderabbitai[bot])
                                     └─ learn-from-coderabbit.yml extracts new reusable rules
                                          └─ Opens PR updating:
                                               • .agents/rules/review-learnings.md (OpenCode CLI)
                                               • .opencodereview/rule.json         (OpenCodeReview)
```

### Loop-Safety & Security Guards

- `open-code-review.yml` skips draft PRs, bot PRs, fork PRs, and `chore/learn-coderabbit-*` branches.
- Manual re-runs are allowed via `/ocr` or `/review` from `OWNER`, `MEMBER`, or `COLLABORATOR` only.
- `learn-from-coderabbit.yml` fires only on `pull_request_review` (`submitted`) authored by `coderabbitai[bot]`, skips fork PRs, and skips `chore/learn-coderabbit-*` branches to prevent infinite loops.
- Learning rules are **never** pushed directly to the default branch — every update arrives as a Conventional Commits PR (`chore(review): learn rules from coderabbit pr #<n>`).

### Important Note on CodeRabbit Triggering

CodeRabbit typically ignores `@coderabbitai review` comments posted by other bots (including GitHub App bots) to prevent loops:

- **Fully automatic:** add a fine-grained PAT (Issues: Read & write / Pull requests: Read & write) from a human account as the `CODERABBIT_TRIGGER_TOKEN` secret.
- **Semi-automatic (no PAT needed):** leave `CODERABBIT_TRIGGER_TOKEN` unset; the workflow posts a short reminder comment once OCR is clean so you can reply `@coderabbitai review`.

---

## 4. PR-Agent (On-Demand Commands)

To use PR-Agent instead of (or alongside) OpenCodeReview, copy [`templates/pr-agent-caller.yml`](templates/pr-agent-caller.yml) to `.github/workflows/pr-agent.yml`.

### Global Configuration (`.pr_agent.toml`)

The root [`.pr_agent.toml`](.pr_agent.toml) file provides organization-wide defaults for `orih-labs`:

- Model: `openai/deepseek-v4.1-flash` via OpenCode Go (`https://opencode.ai/inference/go/openai/v1`).
- `fallback_models = []` (prevents silent fallback to `gpt-6-luna`).
- `ai_timeout = 300` and `custom_model_max_tokens = 128000`.
- English `extra_instructions` for `/review`, `/improve`, and `/describe`.

### Pull Request Commands

Restricted to `OWNER`, `MEMBER`, and `COLLABORATOR` (bot comments ignored):

| Command | Action |
| :--- | :--- |
| `/review` | Full PR review (security review enabled) |
| `/improve` | Up to 5 inline code suggestions |
| `/describe` | Updates PR description (preserves original title) |
| `/ask <question>` | Answers questions about the PR |

### PR-Agent Environment Variables

| Variable | Value | Purpose |
| :--- | :--- | :--- |
| `GITHUB_TOKEN` | GitHub App token | Posts comments and suggestions as the bot |
| `CONFIG__MODEL` | `inputs.model` (default `openai/deepseek-v4.1-flash`) | Selects the LLM model |
| `CONFIG__AI_TIMEOUT` | `inputs.ai_timeout` (default `"300"`) | Timeout in seconds per LLM request |
| `CONFIG__FALLBACK_MODELS` | `inputs.fallback_models` (default `"[]"`) | Empty prevents silent model switching |
| `CONFIG__ENABLE_CUSTOM_LABELS` | `"true"` | Enables custom PR labels at host level |
| `OPENAI__API_BASE` | `inputs.api_base` (default `https://opencode.ai/inference/go/openai/v1`) | Routes OpenAI-compatible requests to OpenCode Go |
| `OPENAI_KEY` / `OPENAI__KEY` | `secrets.OPENCODE_API_KEY`, OIDC token from `secrets.OPENCODE_CLIENT_ID`, or `secrets.OPENAI_API_KEY` | API key used for OpenCode or OpenAI |
| `LITELLM__EXTRA_HEADERS` | `{"x-opencode-session":"ses_<repo_id>_<pr_number>"}` (OpenCode Go only) | Required session header for OpenCode Go chat requests |
| `CONFIG__CUSTOM_MODEL_MAX_TOKENS` | `inputs.custom_model_max_tokens` (default `"128000"`) | Context window size for custom models |
| `CONFIG__USE_GLOBAL_SETTINGS_FILE` | `inputs.use_global_settings_file` (default `"true"`) | Enables loading the org-wide `.pr_agent.toml` |
| `CONFIG__GLOBAL_SETTINGS_REPO` | `inputs.global_settings_repo` (default `"workflows"`) | Repository holding the org-wide `.pr_agent.toml` |
| `PR_REVIEWER__REQUIRE_SECURITY_REVIEW` | `"true"` | Adds a dedicated security review section |
| `PR_CODE_SUGGESTIONS__NUM_CODE_SUGGESTIONS` | `"5"` | Generates up to 5 improvement suggestions |
| `PR_DESCRIPTION__GENERATE_AI_TITLE` | `"false"` | Preserves the original PR title on `/describe` |
