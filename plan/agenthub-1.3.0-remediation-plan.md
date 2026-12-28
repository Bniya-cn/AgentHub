# AgentHub 1.3.0 Phase 2 Remediation Plan

Status: Approved (All 5 architectural decisions and all 3 pre-work confirmations closed).
Progress: W0 to W5 implemented and covered by the gate on macOS. Windows Tier-2 verification has not run yet; it needs approval to push one test branch.
Specification reference: `docs/architecture-and-requirements.md`.

---

## Decision Log

1. **File access**: Non-Claude agents (`codex`, `cursor`, `antigravity`) write inside the project's bound local folder (`workspace-write`); unlinked projects default to `isolated` plus explicitly mentioned file text; `claude` stays strictly isolated.
2. **Write safety**: All edits run inside a per-task sandbox copy with diff, peer review (group tasks only), user approval, locked atomic write-back, and undo. No "direct write" bypass toggle in this release.
3. **Storage**: Dedicated SQLite worker thread with WAL + 5000 ms busy timeout; per-task table migration in W5 after W1 to W4 stabilize.
4. **Mixed Chinese/Japanese**: Contiguous run of >= 4 Han characters requires a directly adjacent hiragana character to be treated as Japanese.
5. **Orphan CLIs**: Persist PGID + start time + executable path under data-folder lock; terminate verified orphans on next startup and mark tasks `interrupted`.
6. **Windows edits**: Cursor and Antigravity return structured edit data applied by AgentHub to the sandbox copy on Windows.
7. **macOS confinement**: Named Codex profile + `sandbox-exec` wrapper for Cursor and Antigravity, validated by model-free startup self-check with automatic fallback to structured-data edits if the check fails.
8. **Windows CI verification**: One test branch may be pushed to GitHub after W1 is ready (with explicit confirmation before pushing) to run real Windows build and resilience tests.

---

## Workstreams (Sequential Milestones)

### W0. Honest Behavioral Gate, Rules & Specs (Covers F19)
- **Files**: `scripts/verify-gate.mjs`, `AGENTS.md`, `docs/architecture-and-requirements.md`, `plan/agenthub-1.3.0-remediation-plan.md`, and behavioral test files (`test/resilience.test.mjs`, `test/stream-fuzz.test.mjs`, `test/process-tree.test.mjs`, `test/shell-contract.test.mjs`, `test/access-matrix.test.mjs`, `test/sandbox-edit.test.mjs`, `test/relay-properties.test.mjs`, `test/sync.test.mjs`, `test/migration.test.mjs`, `test/budget.test.mjs`).
- **Mechanics**: Replace regex-only gate checks with behavioral assertions, dynamic `import()` packaging closure, workstream `todo` completion enforcement, and `--self-test` mutation checks.
- **Done criteria**: `node scripts/verify-gate.mjs` and `node scripts/verify-gate.mjs --self-test` both pass; comment-only / rename bypass fails `--self-test`.
- **Rollback**: Revert W0 commit; zero product code modified.

### W1. Process Resilience, Persistence Worker & Shell Observability (Covers F01, F03-F09, F21, F24, F25, F34, F40)
- **Files**: `persistence.mjs`, `process.mjs`, `hub.mjs`, `agents.mjs`, `platform.mjs`, `setup.mjs`, `server.mjs`, `workspace.mjs`, `ego.mjs`, `visual.mjs`, `framework.mjs`, `public/app.js`, `AgentHub.swift`, `windows/AgentHub.cs`, `build.sh`, `windows/build.py`, plus removing W1 `todo` marks in `test/resilience.test.mjs`, `test/stream-fuzz.test.mjs`, `test/process-tree.test.mjs`, `test/shell-contract.test.mjs`.
- **Done criteria**: All Phase 1 crash scenarios leave the server alive or restarted once, with rotating log entry, per-launch stdin token handshake, clean orphan reaping, and truthful task state.
- **Rollback**: Finish active tasks, checkpoint/exit WAL mode, revert W1 commit.

### W2. Workspace Binding, Confinement & Safe Multi-Agent Edits (Covers F02, F12, F13, F18, F20, F27, F31-F33, F39)
- **Files**: `access.mjs`, `sandbox.mjs`, `process.mjs`, `hub.mjs`, `agents.mjs`, `refs.mjs`, `autonomous.mjs`, `workspace.mjs`, `setup.mjs`, `server.mjs`, `public/app.js`, `public/style.css`, `README.md`, `AgentHub.swift`, `windows/AgentHub.cs`, `build.sh`, `windows/build.py`, plus removing W2 `todo` marks in `test/access-matrix.test.mjs` and `test/sandbox-edit.test.mjs`.
- **Pre-implementation W2 micro-checks**: Verify CLI config-file protection inside the wrapper and verify serialized vs concurrent wrapped Cursor launches.
- **Done criteria**: Access matrix blocks all outside reads/writes for Codex/Cursor/Antigravity; deletes, renames, binary files, and 50-file edits approve and undo cleanly; task cards show real mode/folder/downgrade; all API and image requests authenticate with the launch token; explicit mode saved on every project for safe downgrade rollback.
- **Rollback**: Apply or discard pending sandbox edits, then revert W2 commit.

### W3. Reliable Claude Zero-Chinese Relay & Orchestration (Covers F14-F16, F22, F23, F26, F28, F29, F35-F38)
- **Files**: `claude-relay.mjs`, `setup.mjs`, `hub.mjs`, `agents.mjs`, `questions.mjs`, `team.mjs`, `orchestration.mjs`, `README.md`, `docs/claude-lead-plan.md`, plus removing W3 `todo` marks in `test/relay-properties.test.mjs`.
- **Done criteria**: Direct-hiragana check, session-persisted vaults, translator failover chain (`antigravity` -> `codex --ephemeral` -> `cursor`), ASCII `cwd` guard, English built-in Claude instructions, sibling completion on question, and step survival across restart all pass tests.
- **Rollback**: Revert W3 commit and bump relay version so old sessions do not resume mismatched vaults.

### W4. Truthful, Non-Flickering Frontend (Covers F10, F11, F30)
- **Files**: `public/app.js`, `public/hub100.js`, `public/style.css`, `server.mjs`, plus removing W4 `todo` marks in `test/sync.test.mjs`.
- **Done criteria**: Page keeps updating under 3 s server latency, stops timers immediately on disconnect, preserves text selection/scroll/open details during streaming in a real browser check, and caches images by content.
- **Rollback**: Revert W4 commit.

### W5. Per-Task SQLite Storage & Dead-Code Cleanup (Covers F17 & ~250 LOC cleanup; After W1-W4 Bake-In)
- **Files**: `persistence.mjs`, `hub.mjs`, `server.mjs`, `setup.mjs`, `orchestration.mjs`, `artifacts.mjs`, `public/app.js`, `public/hub100.js`, plus removing W5 `todo` marks in `test/migration.test.mjs` and `test/budget.test.mjs`.
- **Done criteria**: Pre-migration backup succeeds, migrated copy matches pre-migration data 100%, and 200-task 4-agent budget test holds main-thread blocking under 10%.
- **Rollback**: Legacy `projects` table remains untouched for 1 release; export post-migration tasks before downgrade.

---

## Regression Checklist (After W1 & W2)
- Private chat, group room, question/answer, stop, undo, image generation, visual edit, autonomous edit, Git branch publish, artifacts, and Grok handoff.
- Existing projects preserve exact ordering, versions, and settings.
- Release is blocked if any Phase 1 reproduction still triggers.
