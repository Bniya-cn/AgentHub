# AgentHub Repository Engineering & Architecture Rules

These rules bind every AI agent and human contributor working in `<repository-root>`.

## 0. Governing Principle

Fix systems through one unified architecture and functional specification (`docs/architecture-and-requirements.md`) rather than piecemeal symptom patches. Before modifying code for a multi-module or systemic issue, update the specification, state ownership, failure recovery behavior, and deterministic behavioral gate checks.

## 1. Mandatory Honest Zero-Token Gate

Every code edit, bug fix, or packaging run MUST pass the deterministic repository gate before handoff:

```bash
node scripts/verify-gate.mjs
```

Fast static/behavioral triage without the full test suite:

```bash
node scripts/verify-gate.mjs --quick
```

Verify that the gate itself cannot be fooled by comments, variable renames, or skipped checks:

```bash
node scripts/verify-gate.mjs --self-test
```

### Gate Honesty Rules
- **Behavior over string matching**: A gate check MUST execute real observable behavior (unit/integration tests or runtime assertions). Source text searches may only support a check, never decide pass/fail alone.
- **Workstream todo enforcement**: Findings belonging to an unstarted workstream are tracked as `{ todo: 'WX:FYY ...' }` tests in `test/*.test.mjs`. Once a workstream is added to `COMPLETED_WORKSTREAMS` in `scripts/verify-gate.mjs`, any remaining `todo` test for that workstream fails the gate.
- **Full packaging closure**: Packaging parity MUST traverse both static `import` declarations and dynamic `import()` calls reachable from `server.mjs`, and verify both `build.sh` (macOS) and `windows/build.py` (Windows) plus staged bundles when provided.

## 2. Single-Owner Module Boundaries

Do not scatter cross-cutting concerns across modules:
- **`persistence.mjs`**: Sole owner of SQLite database connections, schema/migration, quarantine of corrupt rows, and WAL-safe native backups. No other module may open `DatabaseSync` directly.
- **`process.mjs`**: Sole owner of child process launching, OS confinement wrapping, sanitized environment construction (`buildCleanEnv`), process-group tracking (PGID registry), grace-period termination, and startup orphan reaping.
- **`access.mjs`**: Sole owner of workspace validation, file-mention scoping, cross-platform path normalization, sensitive-file filtering, web-content isolation downgrade, and per-CLI permission policy calculation.
- **`sandbox.mjs`**: Sole owner of workspace copy creation, snapshot hashing, diff computation, merge conflict checks, atomic write-back, and undo.
- **`claude-relay.mjs`**: Sole route for content entering or leaving official Claude Code.

## 3. Non-Negotiable Architecture & Reliability Invariants

### 3.1 SQLite, Off-Main-Thread Persistence & Crash Safety
- Every SQLite connection MUST configure `PRAGMA journal_mode = WAL` and `PRAGMA busy_timeout >= 5000`, and MUST run off the main event loop in a dedicated worker thread (`persistence.mjs`) so lock waits never freeze the HTTP server.
- State MUST be persisted before external work starts (`pump()` commits before spawn and rolls back on failure).
- `save()` / `markChanged()` and callbacks reachable from timers, HTTP handlers, or child stdout/stderr handlers MUST NEVER throw an uncaught synchronous exception.
- Live user data (`~/Library/Application Support/AgentHub-M2` on macOS, `%LOCALAPPDATA%\AgentHub` on Windows, and backup archives) must never be opened, locked, or mutated directly during development, testing, or agent tasks.

### 3.2 Process Resilience & Desktop Shell Observability
- `server.mjs` MUST register `uncaughtException` and `unhandledRejection` handlers that write timestamped diagnostics to a persistent log, stop active child process groups, and exit cleanly.
- Desktop shells (`AgentHub.swift` on macOS and `windows/AgentHub.cs` on Windows) MUST:
  - Deliver a per-launch random token and bind server lifetime via stdin (never via inherited environment variables or cookies).
  - Persist child engine `stderr` to a rotating log file (`engine.log`) instead of discarding it.
  - Observe child termination (`terminationHandler` in Swift, `Exited` in C#) and perform at most one controlled automatic restart per 10 minutes with a visible diagnostic notice.
- Frontend polling (`public/app.js`) MUST execute one request at a time, separate `live`, `slow`, `offline`, and `error` states, and freeze task timers at the last server-confirmed timestamp whenever disconnected.

### 3.3 Workspace Access Modes & Agent Isolation
- Canonical project access modes are `workspace-write`, `read`, and `isolated`:
  - `workspace-write`: default for projects with a bound folder; `codex`, `cursor`, and `antigravity` edit inside `<data>/<project>/sandboxes/<task>/work`, followed by diff, optional peer review (group tasks), user approval, atomic write-back, and undo.
  - `read`: read-only access to the bound folder and explicitly mentioned files.
  - `isolated`: no local disk access (default when no workspace folder is bound, plus text of explicitly mentioned files).
- **Sole allowed writable path inside AgentHub's data folder**: `<data>/<project>/sandboxes/<task>/work`. Every other path inside AgentHub's data folder (`projects.sqlite`, `setup.json`, `workspaces.json`, backups, other tasks) MUST remain inaccessible to CLI subprocesses.
- Never allow binding or writing to disk roots, `$HOME`, hidden directories under `$HOME` (`.*`), Desktop/Documents/Downloads roots themselves (subfolders inside them are allowed), OS system folders, or symlinks resolving into forbidden targets.
- Untrusted external web content MUST downgrade the task (and downstream steps/answers carrying it) to `isolated`.
- Task UI copy about file safety MUST be generated directly from the actual granted access policy object, never hardcoded from task mode strings.
- Official Claude Code MUST remain strictly isolated (`--tools ''`, `--safe-mode`, `--setting-sources ''`, `--strict-mcp-config`, `--disable-slash-commands`, pure-ASCII `cwd`, `assertSafeForClaude(prompt)`, fail-closed `prepareClaudeInput`). Keep all files consumed by Claude Code 100% free of Han characters (`\p{Script=Han}`).

### 3.4 Stream Parsing, Cancellation & Cross-Platform Parity
- Every CLI stream parser (`agents.mjs`) MUST normalize and validate every stdout line defensively and treat an empty Antigravity `SUCCESS` reply as a refused action.
- Cancellation, timeouts, and shutdown MUST signal the entire process group even after the leader PID exits, verify process identity (data-folder lock + start time + executable path) before startup orphan cleanup, and settle all promises within timeout + 5 s.
- Version identifiers in `server.mjs` (`APP_VERSION`), `Info.plist` (`CFBundleShortVersionString`), and `windows/AgentHub.cs` (`Assembly*Version`) MUST match. Never run `~/Applications/AgentHub.app` or bind port `48739` during automated checks unless explicitly instructed.

## 4. When a Fix Causes a New Problem

Record every problem that an earlier fix caused in `docs/regression-ledger.json`. `scripts/regression-check.mjs` checks them, and the full gate runs it.

### 4.1 Process

1. **Reproduce** the new problem and name the fix that caused it.
2. **Record** it with the next `RG-` id: severity, `introducedBy`, `symptom`, and a one-sentence `lesson`. Set `status` to `open`.
3. **Add one check** that fails now. It needs at least one `block` case (what must stay impossible) and one `allow` case (normal work that must keep working).
4. **Read the lessons** of earlier entries in the same area, then make the smallest fix. Do not reformat or fix anything else in the same change.
5. **Prove it**: the check passes, and its `break` patch (which puts the bug back) makes it fail. Set `status` to `closed`.
6. **Run the full gate.** If the fix caused another problem, start again at step 1. After two failed fixes in the same area, stop patching: rethink the design and ask the user.

### 4.2 What blocks

- A closed problem that returns, or a check that crashes, fails the gate.
- An open problem is only reported in daily work. Open P0 and P1 items block a release (`--staged <dir>` or `--release`).
- A check based on source search is marked `advisory`. It can warn but never fail.

### 4.3 Reviewing the checks

```bash
node scripts/regression-check.mjs --review --record
```

Run this after changing the script, before a release, and at least every 30 days. The gate says when it is due. In scratch copies, the review confirms that each check notices its own bug, gives the same answer twice, stays fast, and leaves no files behind.

Then answer these questions by hand:

- Does any check block normal work, or force a fix to be stricter than the problem needs? Fix or remove that check first.
- Does each check still match a real incident? Delete the ones whose code is gone.
- Do two checks cover the same behavior? Merge them.

### 4.4 Limits against over-defensive work

- Add a check only for a problem that was reproduced, never for one that might happen. One incident gets one check.
- Limit a new restriction to the item that carries the risk. One failing member, file or message must not restrict the others.
- Never weaken an `allow` case to make a fix pass.
