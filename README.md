# Centralized Workflows (`orih-labs/workflows`)

This repository hosts reusable GitHub Actions workflows for the `orih-labs` organization.

It currently provides on-demand **PR-Agent** (`qodo-ai/pr-agent`) code reviews (CodeRabbit-style), running entirely on GitHub Actions under a **GitHub App** identity — no external server and no webhook required — ready to use the **OpenCode (Console / Go)** API as the LLM provider.

---

## Structure

```text
.
├── .github/workflows/pr-agent.yml   # Reusable workflow (workflow_call)
├── .pr_agent.toml                   # Organization-wide global PR-Agent config
├── templates/pr-agent-caller.yml    # Caller template for org repositories
└── README.md
```

---

## 1. GitHub App Permissions

When creating (or updating) the organization's GitHub App, configure the following under **Permissions & events > Repository permissions**:

| Permission | Level |
| :--- | :--- |
| **Contents** | `Read and write` |
| **Pull requests** | `Read and write` |
| **Issues** | `Read and write` |
| **Metadata** | `Read-only` *(required by default)* |

> No **Webhook** or external server is needed — install the App on the target repositories **and on `orih-labs/workflows`** (or organization-wide) so the generated token can read the global `.pr_agent.toml`.

---

## 2. Organization Secrets

Configure these under **Organization Settings > Secrets and variables > Actions > Secrets**:

| Secret | Required | Description |
| :--- | :---: | :--- |
| `APP_ID` | Yes | Numeric ID of the GitHub App |
| `APP_PRIVATE_KEY` | Yes | Full contents of the GitHub App private key (`.pem`) |
| `OPENCODE_CLIENT_ID` | Conditional | OpenCode OAuth client ID for OIDC token exchange (no static key needed) |
| `OPENCODE_API_KEY` | Conditional | OpenCode Console/Go API key (`oc_sk_...`) — alternative to `OPENCODE_CLIENT_ID` |
| `OPENAI_API_KEY` | Conditional | OpenAI API key (if using OpenAI directly) |
| `ANTHROPIC_API_KEY` | Conditional | Anthropic API key (if using `anthropic/...` models) |
| `GEMINI_API_KEY` | Conditional | Google AI Studio API key (if using `gemini/...` models) |

Set secret visibility to cover the repositories that will invoke this workflow (*All repositories* or *Selected repositories*).

> **Never** commit `.pem` keys, tokens, or API keys to any repository.

---

## 3. Reusable Workflow Access (Private Repository)

If this repository (`workflows`) is **private**, allow other repositories in the organization to call it:

1. Go to **Settings > Actions > General** in this repository (`orih-labs/workflows`).
2. Under **Access**, select:
   **`Accessible from repositories in the 'orih-labs' organization`**.
3. Click **Save**.

---

## 4. How to Enable in a Repository

Copy [`templates/pr-agent-caller.yml`](templates/pr-agent-caller.yml) to `.github/workflows/pr-agent.yml` in the target repository:

```bash
mkdir -p .github/workflows
cp templates/pr-agent-caller.yml /path/to/target-repo/.github/workflows/pr-agent.yml
```

### Using OpenCode (Go / Console)

By default, the reusable workflow and global `.pr_agent.toml` use **`openai/deepseek-v4.1-flash-1214`** via the **OpenCode Go** endpoint (`https://opencode.ai/inference/go/openai/v1`) with `custom_model_max_tokens = "128000"`. No `with:` override is required in caller repositories.

To override the model or switch to OpenCode Console for a specific repository:

- **Console model catalog:** `https://opencode.ai/inference/v1/models`
- **Go model catalog:** `https://opencode.ai/inference/go/v1/models`

```yaml
    uses: orih-labs/workflows/.github/workflows/pr-agent.yml@main
    with:
      model: "openai/<opencode-model-id>"
      api_base: "https://opencode.ai/inference/openai/v1" # Console (default is OpenCode Go)
      custom_model_max_tokens: "128000" # adjust to match the selected model's context window
    secrets: inherit
```

> **OpenCode notes:**
> - The `openai/` prefix in `model` is required by LiteLLM/PR-Agent to route requests through an OpenAI-compatible endpoint (followed by the exact model ID from the OpenCode catalog).
> - Set `custom_model_max_tokens` when the model ID is not present in LiteLLM/PR-Agent's built-in token limit table.
> - If you use **OpenCode Go** (`https://opencode.ai/inference/go/openai/v1`), the reusable workflow automatically sends a stable per-PR `x-opencode-session` header via `LITELLM__EXTRA_HEADERS`.
> - Both static `OPENCODE_API_KEY` and short-lived OIDC token exchange (`OPENCODE_CLIENT_ID`) are supported.

### Using Another Provider Directly (Optional)

To use Anthropic, Gemini, or OpenAI directly, leave `api_base` unset and set `model` accordingly (e.g., `anthropic/claude-3-5-sonnet-20241022` or `gemini/gemini-2.0-flash`).

---

## 5. Global Configuration (`.pr_agent.toml`)

The root [`.pr_agent.toml`](.pr_agent.toml) file defines organization-wide defaults for `orih-labs`:

- Custom review, code suggestion, and description instructions (`extra_instructions`, all in English).
- Custom PR labels (`[custom_labels]`, enabled via `enable_custom_labels = true`).

By default, the reusable workflow sets `use_global_settings_file = "true"` and `global_settings_repo = "workflows"`, so no extra `pr-agent-settings` repository is required.

### Precedence Order

1. Environment variables explicitly set in `.github/workflows/pr-agent.yml` (highest).
2. Repository-level `.pr_agent.toml` at the root of the target repo's default branch.
3. Organization-wide `.pr_agent.toml` in `orih-labs/workflows`.
4. PR-Agent built-in defaults (lowest).

To use a separate settings repository (e.g., `pr-agent-settings`) or disable global settings for a specific repository, pass the optional inputs in the caller workflow:

```yaml
    uses: orih-labs/workflows/.github/workflows/pr-agent.yml@main
    with:
      use_global_settings_file: "true"
      global_settings_repo: "pr-agent-settings" # or set use_global_settings_file: "false"
    secrets: inherit
```

---

## 6. Pull Request Commands

Comment directly on a Pull Request (restricted to `OWNER`, `MEMBER`, and `COLLABORATOR`; bot comments are ignored):

| Command | Action |
| :--- | :--- |
| `/review` | Runs a full PR review (includes a dedicated security review via `PR_REVIEWER__REQUIRE_SECURITY_REVIEW=true`). |
| `/improve` | Generates actionable inline code suggestions (up to 5 via `PR_CODE_SUGGESTIONS__NUM_CODE_SUGGESTIONS=5`). |
| `/describe` | Generates/updates the PR description (without overwriting the title, via `PR_DESCRIPTION__GENERATE_AI_TITLE=false`). |
| `/ask <question>` | Answers questions about the diff, changed files, or PR decisions. |

### Caller Security Filters

The `templates/pr-agent-caller.yml` template enforces the following guards in the job-level `if:` condition:

- Runs only on Pull Requests (supports both `issue_comment` on PRs and `pull_request_review_comment`).
- Ignores bot comments (`github.event.comment.user.type != 'Bot'`) to prevent infinite loops.
- Restricts triggers to `OWNER`, `MEMBER`, and `COLLABORATOR`.
- Fires only when the comment starts with `/review`, `/improve`, `/describe`, or `/ask`.

> **Note on `pull_request_review_comment`:** for this event, `github.event.issue` does not exist (`null`) because it always fires on a Pull Request. Therefore, the `if:` condition checks `github.event_name == 'pull_request_review_comment' || (github.event_name == 'issue_comment' && github.event.issue.pull_request != null)`.

---

## PR-Agent Environment Variables

The `.github/workflows/pr-agent.yml` workflow sets the following environment variables automatically:

| Variable | Value | Purpose |
| :--- | :--- | :--- |
| `GITHUB_TOKEN` | GitHub App token | Posts comments and suggestions as the bot |
| `CONFIG__MODEL` | `inputs.model` (default `openai/deepseek-v4.1-flash-1214`) | Selects the LLM model |
| `CONFIG__AI_TIMEOUT` | `inputs.ai_timeout` (default `"300"`) | Timeout in seconds per LLM request |
| `CONFIG__FALLBACK_MODELS` | `inputs.fallback_models` (default `"[]"`) | Fallback model list (empty prevents silent switching, e.g., to `gpt-6-luna`) |
| `CONFIG__ENABLE_CUSTOM_LABELS` | `"true"` | Enables custom PR labels at host level |
| `OPENAI__API_BASE` | `inputs.api_base` (default `https://opencode.ai/inference/go/openai/v1`) | Routes OpenAI-compatible requests to OpenCode Go |
| `OPENAI_KEY` / `OPENAI__KEY` | `secrets.OPENCODE_API_KEY`, OIDC token from `secrets.OPENCODE_CLIENT_ID`, or `secrets.OPENAI_API_KEY` | API key used for OpenCode or OpenAI |
| `LITELLM__EXTRA_HEADERS` | `{"x-opencode-session":"ses_<repo_id>_<pr_number>"}` (OpenCode Go only) | Required session header for OpenCode Go chat requests |
| `CONFIG__CUSTOM_MODEL_MAX_TOKENS` | `inputs.custom_model_max_tokens` (default `"128000"`) | Context window size for custom models |
| `CONFIG__USE_GLOBAL_SETTINGS_FILE` | `inputs.use_global_settings_file` (default `"true"`) | Enables loading the org-wide `.pr_agent.toml` |
| `CONFIG__GLOBAL_SETTINGS_REPO` | `inputs.global_settings_repo` (default `"workflows"`) | Repository holding the org-wide `.pr_agent.toml` |
| `ANTHROPIC__KEY` | `secrets.ANTHROPIC_API_KEY` | Anthropic API key |
| `GOOGLE_AI_STUDIO__GEMINI_API_KEY` | `secrets.GEMINI_API_KEY` | Gemini (Google AI Studio) API key |
| `PR_REVIEWER__REQUIRE_SECURITY_REVIEW` | `"true"` | Adds a dedicated security review section |
| `PR_CODE_SUGGESTIONS__NUM_CODE_SUGGESTIONS` | `"5"` | Generates up to 5 improvement suggestions |
| `PR_DESCRIPTION__GENERATE_AI_TITLE` | `"false"` | Preserves the original PR title on `/describe` |
