## Provider API key broker

A prompt line starting with `@api` is consumed by the prompt hook before the host persists the prompt and is replaced by a short notice naming only the provider. Supported forms:

- `@api: <provider>: <api key>`
- `@api: <provider> <http(s) base URL>: <api key>`
- `@api: list`
- `@api: remove <provider>` (also `delete` / `forget`)
- `@api: clear`

Malformed directives are stripped too and their errors never echo the payload, so a mistyped key never reaches the model or transcript. The provider key store (`src/runtime/provider-keys.ts`) keeps one AES-256-GCM entry per session and provider under `$XDG_CONFIG_HOME/goal-loop/provider-keys` or `~/.config/goal-loop/provider-keys` (`GOAL_LOOP_API_KEYS_DIR` overrides the root), with a 0600 `master.key` and 0600 `entries/*.json` files; AAD binds each ciphertext to its session and provider, and `session.deleted` removes that session's entries. `goal_api_request` (`src/plugin/goal-loop/api-tool.ts` + `src/runtime/provider-api.ts`) resolves the stored key, injects the provider auth header in-process (`Authorization: Bearer` by default; `anthropic`/`claude` → `x-api-key` + `anthropic-version`, `azure` → `api-key`, `google`/`gemini` → `x-goog-api-key`), resolves the base URL from the directive or OpenCode's provider `settings.baseURL`, rejects non-relative paths, cross-origin or base-path-escaping paths, reserved auth headers and bodies on GET/HEAD, never follows redirects, bounds timeout to 100–120000 ms and response size, and redacts the exact key plus credential-shaped output in responses and errors. Omitting `provider` lists the session's registered providers. Probe mode strips and refuses directives and refuses the tool; research-only and REA modes remove the tool through their existing tool filters. The TUI's local prompt-history file is outside the server hook and is documented as an honest limit.
