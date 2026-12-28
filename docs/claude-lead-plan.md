# Claude Code Official Lead & Silent Translation Architecture Plan

This document specifies the AgentHub 1.3.0 architecture for running official Anthropic Claude Code as the default group orchestrator while guaranteeing strict zero-Chinese input isolation and seamless Chinese display for the user.

## 1. Official Claude Code Discovery & Model Routing

- Auto-detect local `claude` CLI binary, sign-in status, and actual provider (`official` vs legacy `deepseek`).
- Dynamically discover available models and per-model effort levels via Claude Code's `stream-json` initialization protocol.
- Support both global default models and per-project model overrides.
- Allow official Claude Code to chair group tasks, decompose requirements, delegate concrete implementation specs (including exact code changes) to Codex, Cursor, and Antigravity, cross-review outputs, request rework, and synthesize final deliverables.
- Preserve user manual overrides for team roles and strategy; keep legacy DeepSeek strictly execution-only.

## 2. Strict Zero-Chinese Input Isolation & Silent Translation

- Every prompt entering official Claude Code passes through `claude-relay.mjs` before CLI invocation.
- Allowed input languages for official Claude Code: English and natural Japanese only. Contiguous runs of 4 or more Han characters are accepted as Japanese only when directly adjacent to a hiragana character.
- Fail-closed guarantee: if translation fails, times out, is cancelled, loses a placeholder, or leaves any Han or third-language residue, the send is blocked and zero bytes reach Claude Code.
- Pinned background translator: `antigravity` running `gemini-4-hydrogen-medium` (unaffected by user model selection in the workbench), with automatic ordered failover to `codex --ephemeral` and then `cursor` when quota or network errors occur.
- Reversible local placeholder vault: Chinese file paths, code string literals, comments, and quoted UI copy are replaced with session-tagged, collision-checked `AGH_*` tokens persisted locally per Claude session, and losslessly restored on output.
- Output localization: all user-facing answers, progress summaries, questions, and options are localized to Simplified Chinese, while internal teammate handoffs use clean English with inner-vault restoration and stripped placeholder map metadata.
- Built-in prompts for official Claude group/chat/parallel/relay turns use native English templates so pure-English requests incur zero unnecessary translator calls.
- CLI isolation flags: `--tools ''`, `--safe-mode`, `--setting-sources ''`, `--strict-mcp-config`, `--disable-slash-commands`, pure-ASCII `cwd` via `safeClaudeCwd`, and raw image input rejection.

## 3. Workspace Sandbox Integration

- Official Claude Code stays strictly disk-isolated and delegates local disk reads/edits to Codex, Cursor, and Antigravity.
- On macOS, Codex uses a named permission profile (`permissions.agenthub.filesystem`) and Cursor/Antigravity run inside a `sandbox-exec` Seatbelt wrapper confined to `<data>/<project>/sandboxes/<task>/work`, followed by line-level Diff review, user approval, locked atomic write-back, and atomic undo.
