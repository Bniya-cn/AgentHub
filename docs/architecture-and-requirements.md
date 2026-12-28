# AgentHub 1.3.0 Unified Architecture & Functional Requirements Specification

Status: Approved Baseline (Workstreams W0 to W5 implemented).
Target repository: `<repository-root>` (v1.3.0, branch `main`, base `493a0cc`).

---

## 1. Governing Product & Engineering Decisions

1. **Multi-Agent Local Workspace Editing**: Every non-Claude member (`codex`, `cursor`, `antigravity`) can write inside a project's explicitly bound local folder (ordinary directory or Git repository) under OS-enforced confinement. Official Claude Code (`claude`) remains strictly isolated from local disk with zero Chinese input.
2. **Sandbox-First Write & Approval Flow**: All edits by non-Claude members (private chat, group room, engineering, autonomous, and visual build) land in a per-task sandbox copy `<data>/<project>/sandboxes/<task>/work`. Tasks that make no file changes finish immediately without approval; tasks with actual file changes present a diff, receive peer review in group tasks, require user approval for atomic write-back (with workspace locking), and support one-click undo while originals remain unchanged. No "direct write" bypass switch is shipped in this release.
3. **Platform Confinement Strategy**:
   - **macOS**: Codex runs under a named permission profile hiding `$HOME`, `/tmp`, and AgentHub data while allowing the sandbox work copy. Cursor and Antigravity run inside an AgentHub `sandbox-exec` wrapper with a private temp directory, real resolved paths, no shell (`--deny Bash` for Cursor; `command(*)` denied for Antigravity), no web tools, Cursor's nested sandbox disabled, and `agy --no-server`. A model-free confinement self-check runs at startup and after CLI updates; any member failing the check automatically degrades fail-closed to read-only mode (no direct writes to the bound workspace).
   - **Windows**: Because Cursor's built-in sandbox does not support Windows and macOS `sandbox-exec` is unavailable, this release enforces fail-closed read-only confinement on Windows until native Windows confinement or structured-data sandbox edits are implemented and verified on Windows runners.
4. **Off-Main-Thread Persistence**: SQLite runs inside a dedicated Node worker thread (`persistence.mjs`) with `WAL` and `busy_timeout >= 5000`. Projects are stored as per-task rows (`projects_meta`, `project_versions`, `tasks`, `legacy_rows`, `quarantine_rows`). The 1.3.0 `projects` table is read once for the migration and never written again.
5. **Mixed Chinese/Japanese Relay Gate**: Any clause with a contiguous run of 4 or more Han characters is treated as Chinese unless a hiragana character directly touches that run (katakana or kana separated by whitespace/punctuation does not exempt it). Placeholders are stable per session, persisted locally with the session, and restored strictly with the vault that created them.
6. **Crash Orphan Recovery**: Active child process groups are recorded with PID/PGID, start time, and executable path under a data-folder lock. On next startup, verified surviving orphan processes are terminated and unfinished tasks become `interrupted` while preserving completed steps for optional resume.

---

## 2. Functional Requirements by Workflow

- **Private chat**: Single member per private conversation. The original room and each named conversation are independent. Default `workspace-write` when linked, `isolated` when unlinked. Edits land in a private-chat sandbox copy; if files changed, the user reviews and approves directly (no peer review in private chat). Follow-up messages continue from the pending sandbox copy until approved or discarded. Terminal states: `done`, `failed`, `stopped`, `question`, `approval`, `interrupted`.
- **Group room**: Lead assigns, members deliver (one shared sandbox copy used in turns by default; separate copies only when the lead assigns disjoint file lists; overlapping edits fail cleanly with a conflict report), peers review (copy-wording changes go to a non-Claude reviewer because Claude sees placeholder tokens), lead synthesizes. Maximum one review round. Siblings finish their active step when one member asks a question.
- **Engineering, autonomous and visual build**: All edits happen in `sandbox.mjs` copies. Supports ordinary folders and Git repositories; Git branch publishing activates only when `isGit === true`. Nothing reaches original files without tests/checks, independent review, and explicit user approval. Every write-back supports undo.
- **File references and bound workspace**: Native folder picker (reusing existing OS dialog support in `setup.mjs`) binds ordinary folders or Git repos. Mentioning a file (`@` or message path) grants read-only access to that single file only (never parent directory access; hidden `$HOME/.*` directories denied by default). Prompts state both the real path (read-only reference) and sandbox copy path.
- **Plugins and skills**: Read-only capability guidance with visible size bounds and per-agent skill copies (`codex-*` vs `claude-*`).
- **Artifacts**: Versioned files with content-based caching, downloadable and comparable. Running artifact jobs are marked `interrupted` on restart.
- **External handoff (Grok)**: Outgoing only, dispatched once, never retried automatically; results pasted manually.
- **Setup and models**: Main window renders immediately without waiting up to 35 s for Claude discovery (marking Claude as `checking`); queued tasks start only after discovery completes. External API keys are never persisted.
- **Versions, backup, restore and diff**: Available for project files and approved workspace writes. WAL-safe SQLite native backup (`VACUUM INTO`, keeping 3 backups with free-space check) is built in before W5 migration.
- **Explicit non-goals**: Remote multi-user access, automatic `git push`, unattended direct writes outside a bound workspace sandbox.

---

## 3. Single-Owner Module Architecture

- `persistence.mjs` (W1/W5): Exclusive SQLite owner running in a worker thread (`commit`, `markChanged`, `flush`, `status`, `backup`, quarantine handling). Synchronous in-memory adapter retained for existing unit tests that instantiate `Hub` directly.
- `process.mjs` (W1/W2): Exclusive child process launcher, `sandbox-exec` / named-profile confinement wrapper, sanitized environment builder (`buildCleanEnv`), data-folder lock + PGID registry, whole-group grace-period termination (5 s max), and startup orphan cleanup.
- `access.mjs` (W2): Exclusive policy engine for bound folder validation, access modes (`workspace-write`, `read`, `isolated`), cross-platform path normalization, web-content isolation downgrade (propagated across downstream steps), secret-file filtering, and truthful UI safety copy generation.
- `sandbox.mjs` (W2): Exclusive workspace sandbox manager (worker-thread copy using APFS clonefile on macOS when available; excludes `.git`, `node_modules`, build/cache outputs, and hidden CLI hook folders `.cursor`, `.claude`, `.grok`; links `node_modules` read-only; initial hard cap 20,000 files or 500 MB with clear largest-folder error; full change format supporting create, modify, delete, rename, binary files, and file modes; conflict detection; locked atomic write-back; original-content preservation for undo).
- `agents.mjs`: Pure CLI flag serialization from `access.mjs` policy + unified defensive stream event normalizer (treats empty Antigravity `SUCCESS` as refused action).
- `claude-relay.mjs`: Sole fail-closed path to/from Claude Code (direct-hiragana clause check, sentence-level Latin diacritic check, session-persisted collision-free placeholder vaults, per-text vault restoration, pure-ASCII `cwd` check, English built-in instruction templates).
- `hub.mjs`: Task/run/question state machine and concurrency scheduler (max 4 concurrent members globally, max 2 per CLI, Cursor serialized 1-at-a-time start). No direct SQLite, filesystem copy, or child spawn calls.
- `framework.mjs`: Sole framework detection module.
- `server.mjs`: HTTP routes, per-launch token authentication, version handshake, content-cached artifact responses, and crash handlers.
- `public/app.js`: Single-flight polling, 4 connection states (`live`, `slow`, `offline`, `error`), server-confirmed task timers, keyed incremental card rendering, and blob-fetched authenticated image loading.

---

## 4. Canonical Task, Run & Question State Machine

- **Task states**: `waiting`, `queued`, `running`, `question`, `approval`, `done`, `failed`, `stopped`, `rejected`, `returned`, `interrupted`.
- **Legal transitions**:
  - `queued` -> `running` | `stopped`
  - `running` -> `question` | `approval` | `done` | `failed` | `stopped` | `interrupted`
  - `question` -> `queued` | `stopped`
  - `approval` -> `done` | `rejected` | `returned` | `stopped`
  - `waiting` -> `done` | `stopped`
- **Terminal states**: `done`, `failed`, `stopped`, `rejected`, `returned`, `interrupted`. Retrying creates a new linked task; returning a task and creating its replacement commit atomically.
- **Run states**: `running`, `done`, `failed`, `stopped`, `interrupted`.
- **Invariants**:
  - State commits before work starts; commit failure rolls back in-memory claim.
  - Watchdog marks any `running` task without a live run `interrupted`.
  - Every run settles within its timeout + 5 s.
  - At most one open question per task; sibling runs complete their current step.

---

## 5. Security, Launch Token & Desktop Shell Contract

- **Launch token delivery**:
  - Shell -> Server: first line of `stdin` (keeping stdin open ties server lifetime to shell on both macOS and Windows; never passed via environment variables or cookies).
  - Shell -> Page: page requests token via `WKScriptMessageHandlerWithReply` (macOS) or `WebMessageReceived` (Windows); shell verifies origin matches AgentHub's exact loopback address and main frame.
  - Images & binary endpoints: fetched with the launch token header and rendered as `blob:` URLs.
  - Health endpoint proves knowledge of the launch token without echoing it, alongside `APP_VERSION`.
- **Forbidden bind/write roots**: Disk root, `$HOME`, `$HOME/.*`, Desktop/Documents/Downloads roots themselves (subfolders allowed), system directories, AgentHub data directory (except `<data>/<project>/sandboxes/<task>/work`), and symlinks resolving into any of them.
- **Desktop shell observability**: Rotating `engine.log` capturing child `stderr`, exit detection (`terminationHandler` / `Exited`), at most 1 automatic restart per 10 minutes with visible notice, and `webViewWebContentProcessDidTerminate` reload on macOS.

---

## 6. Storage Evolution (W1 -> W5) & Code Cleanup

- **W1**: Worker-thread SQLite with WAL + `busy_timeout = 5000`, non-throwing `markChanged()` (<= 2 writes/s streaming, immediate on terminal/approval/question), visible unsaved circuit breaker, and `quarantine_rows` table.
- **W5 (schema version 2)**: Tables `schema_meta`, `projects_meta(id, seq, revision, updated_at, data)`, `project_versions(project_id, seq, data)`, `tasks(project_id, task_id, seq, status, updated_at, data)`, `legacy_rows(id, hash)`, `quarantine_rows`, and existing `model_defaults`. Migration flow: check free space -> `VACUUM INTO` backup (keep 3) -> single-transaction migrate unchanged (quarantining duplicate/corrupt tasks) -> in-transaction exact equivalence check -> flip `schema_version`. Thinking trace truncation happens in a subsequent release.
  - **Failed migration**: everything rolls back, the backup made for that attempt is removed, the project list shows the reason, and the next attempt waits 30 s.
  - **Saving**: a changed project is only marked, and turned into rows when it is sent. `hub.save(p, {task})` compares just that task, project fields and new versions; `hub.save(p)` compares every task. Use the short form only where no other task was changed. A failed save is never sent again as it was: the project is saved in full from its newest state.
  - **Downgrade and return**: 1.3.0 still opens its own table, without tasks created after the migration. When the newer version starts again, `legacy_rows` shows which rows changed; new projects, tasks and versions are added, and a conflicting row goes to `quarantine_rows` while the newer copy stays.
  - **Damaged rows**: only that row is quarantined. A damaged version keeps its number.
- **Dead code removed in W5**: Non-Claude reply translation fallback in `setup.mjs`, duplicate framework detectors in `orchestration.mjs` and `server.mjs` (now only `framework.mjs`), branch record formats that were never saved in `hub100.js`, unused `pickReviewerAgent`, `modeHasPeer`, `inspectArtifactCapabilities`, and the duplicate syntax check in `hub.mjs`.
- **Kept on purpose**: the `validateBranchName` and `cleanText` variants. They look alike but apply different limits, so merging them would change behavior.


## Single-window increment 1A through 1E (isolated branch only)

The baseline release remains a separate installation. No existing database is opened. Each stage must pass its behavioral checks before the next stage is activated. The execution plan, design impact cards, decision log and rollback checkpoints are kept outside this source tree.

### 1A. Private conversation identity

- The private room is the member name. The legacy conversation omits conversationId. No new field is sent for an unmodified legacy submission. Private conversations are project-owned records in the existing project metadata JSON. Each record has a server-created id, room, title and createdAt. Tasks in a named conversation carry conversationId in the task JSON. No DDL or copying of legacy history.
- POST /api/action supports createConversation with id, room, title and renameConversation with id, room, conversationId, title. Both return the conversation record under conversation. The existing send action accepts an optional conversationId, under existing authentication, membership and workspace rules. GET /api/state returns project.conversations when present. Invalid member, group, foreign project or unknown conversation fails before enqueue, parent mutation or retry. No client-controlled session directory.
- The hub owns identity checks, prior-message linkage, deduplication, native continuation, queue admission and recovery. A private conversation lock does not replace the existing write lock. The UI routes by project, room and conversation before selecting a task. Draft text, uploads, references, transient permissions, reply target, plugin mode and send keys never migrate silently. Only text, read-only guidance names, matching mode and navigation metadata may persist locally across reloads, scoped to their owner. Attachments and permission grants stay ephemeral. Failed sends retain drafts. Completion may only clear the exact submitted revision.
- A manual selection with zero skills stays manual across both send paths, deselection, explicit reference conversion and filtering. Only an explicit switch back to automatic restores matching. Explicit references are separate.
- Run HTTP submission/readback, restart, wrong owner and parent denial, A/B continuation, same-key replay, pending question, delayed return and group compatibility tests. Exercise the real composer and both plugin selection branches on synthetic data. Preserve the existing single-flight polling and language gate.

### Subsequent stage boundaries

- 1B. An opt-in local development preview transfers one bounded style adjustment to a draft on explicit user action. Reject foreign frames, stale previews, changed conversation or target, unsupported scope and non-project paths. Require a dry-run against the same version and compare before and after with an unaffected neighbor. Preserve the separate generic visual picker.
- 1C. Show the resolved source of the model and guidance before sending and the observed receipt after. Session settings cannot mutate project defaults. Changing the model must respect the native session continuity policy. No fabricated tool, model or delivery claim.
- 1D. An explicitly confirmed excerpt starts a separate, linked local task. Preserve the source response and actor identity, approvals, sandbox diff, denial, undo and readback. No new local capability for official Claude.
- 1E. Search and notification links resolve to an exact task and owner. Restore without replay. Hiding the window and quitting are distinct user actions. No background service or automatic import.

### 1B. Bounded element handoff

Only the Hub server sets AGENTHUB_VCT_PARENT_ORIGIN from its own verified loopback origin in the preview development child. Fixture Vite dev mode opts in to a launcher with #vct-launch. A standalone page can tune locally without a parent. A client embedded at a different origin cannot request an adjustment.

The Hub button sends {type:"agenthub:vct-request",version:1,requestId} only to the active frame's exact origin. The overlay accepts only its actual parent at the configured origin and responds to that source with {type:"agenthub:vct-response",version:1,requestId,change} or the same envelope with error instead of change. A change contains only {file,line,column,tag,scope,styleKey,before,after}. The file is a source path relative to the fixture root. Hub validates it and prefixes fixtures/react-playground/ or fixtures/vue-playground/ from the actual target. File, tag and before/after are bounded and checked. Only a current, successfully previewed single style on a single element or call site can transfer. Never include snippets, tokens, internal patches, remote URLs, page text or unrelated surrounding source. Recheck the previewed source revision. The host reconstructs a concise diff, shows the target and scope, and offers removal or replacement. Discard unsolicited, replayed, late or foreign messages. On project, conversation, preview or frame change invalidate pending requests. No automatic write, network submission or persistence of the handoff.

Acceptance includes the actual local entry, 28/30/32/30/28 font sequence, reversible single-card radius changes, disabled ambiguous scope, stale patch and undo denial, target binding across A/B/A, user draft preservation and no automatic message. A generic page continues to use the independent visual pick path.

### 1C. Plans and evidence for a single turn

- The local POST /api/action conversationModelSettings action takes id, room, optional conversationId and choice (model, optional effort, or null for inheritance). Project metadata conversationModels is keyed by the validated conversationId, or by the original member name if omitted. The UI reads project.conversationModels[key].model and optional effort. Snapshot the chosen provider/route identity privately, validate against the current catalog, fail on stale routes, and never mutate global, project or API binding defaults. Preserve in-flight task snapshots. Keep model selectors in the existing dialog.
- previewTurn accepts the same task fields as send, omitting its send key. It returns {preview:{fingerprint,lead,peer,mode,route,choice,modelSource,access,plugins,refs}}. Route is official, cli, or api. Model source is conversation, project, global, route, or default. Access is a safe human-readable planned policy string. Plugins contain mode, enabled and skills with name, resolvedName, source, truncated and chars. Refs have only kind and name. Preview may read explicitly attached references and local guidance, never infer extra files from unsubmitted text, call a provider, start a job, consume a parent approval, auto-install, or mutate history. Only explicit preview actions trigger the read. No secrets, file bodies, private arguments or bindings in the response.
- Send accepts an optional previewFingerprint, recalculates material preparation and rejects mismatch before effects. Omitted fields preserve old callers and cost. Check idempotent retry before revalidating a stale draft, no hidden fallback from manual to auto. The ordinary composer, its VCT attachment and the generic visual prompt use the exact text and references being previewed. Changing the draft drops the old preview. A stale preview response cannot replace an active one.
- Use the actual run's policy for its receipt. The run receipt shape is {route,access,continuation,skills}; continuation is native, excerpt or new. The existing requestedModel, modelReported and model fields distinguish a request from provider confirmation. A route label or requested model does not certify the model used. External text APIs do not receive file-system access. No native session resume across different conversations, routes, provider bindings or effective models. No raw routing tickets in state or handoff.
- Exercise the authenticated action endpoint, actual queue and readback, default and overridden choice, stale preview, empty manual selection, explicit references, denial and a provider without model evidence. Test script execution using injected runners only. Keep a real model and account test explicitly unverified.

### Revalidation of earlier surfaces

A one-row view cannot prove that a loop source belongs to one item. Inspect both generator and child element provenance for JSX map and Vue v-for. Shared template nodes default to local preview only even if filtering leaves one visible item. An ordinary single heading remains independently editable. Recheck current and future neighbors. A late composer acknowledgement must respect a newer draft in a second window, and cannot pull the active project back to its previous value. A retry cannot inherit unrelated draft attachments or the next-turn write grant. These are behavioral fixtures, not permanent new release gates.

### 1D. Execute a reviewed excerpt in place

POST /api/action previewReplyExecution takes id, room, optional conversationId, task (source task id), run (source run id), executor, excerpt (exact contiguous part of the completed answer, up to 6000 characters), and instruction (optional, up to 1200). It returns {preview:{fingerprint,executor,workspace,access,choice}} with workspace the bound local folder and access a plain-language description. executeReply takes the same fields plus confirm:true, previewFingerprint and key. It returns {task} with a linked task ID. Reject an unowned source, ineligible executor, stale intent, external web-derived content, missing write approval, revoked workspace, or channel escalation before dispatch. No implicit plugin, path, external browser or attachment grants. Source identity is checked on the server, never inferred by the client. No tool authority for official Claude.

The source must be a completed original private chat reply or completed project discussion. The derived task uses the local executor as lead and internal room, chat mode, and replyOrigin:{room,conversationId?,taskId,runId}. The UI shows the child immediately after its source and the true execution actor, without turning it into executor chat history. A child cannot itself become a source or normal parent. It receives no prior member conversation, native session, private file mentions, or third-party route. No implicit history replay in the opposite direction. Persist the job under the existing task format. Serialize concurrent writes to an overlapping tree where necessary. Deduplicate repeated confirmation of the same intent. Do not mutate an unapproved source task.

On pause and authorized resume, retain the same validated work copy, including changes made before a question. A changed owner, source, binding, permission or missing baseline must not silently rebuild an empty copy or fall through to success. Check the exact current workspace binding and authorization at approval and undo for ordinary and derived sandbox changes. Reject or stop remains available. Use the existing diff, atomic approval and undo owner. A failed diff cannot masquerade as successful completion. No real project is used for validation.

Exercise actual local API entry, source reply, selection, user confirmation, isolated draft, question and resume, reject, approve, stale conflict, restart, late or duplicate events, undo and exact file readback. Keep a read-only neighbor, cross-project and cross-conversation counterpart. Distinguish the response from the returned file and the commit decision.

### 1E. Find, return, and resume

- GET /api/state may additionally return activity:{pending,running,recent}. Each is an array of records with projectId, room, optional conversationId, taskId, optional questionId, status and at (ms). A linked execution uses the verified source room and conversation while retaining its own taskId. For written or reverted tasks use optional outcome (written or undone). Derive these from the in-memory task owner, not from a second database or extra workspace inspection. Include all actionable entries, active queued or running items, and the latest 30 terminal results across all projects. Exclude foreign conversation names, replies, file contents, titles, prompts, session IDs, commands, metadata and credentials. Skip invalid identities and broken ownership. No DDL. Use the existing rev and auth. An older response without activity retains current-project functionality.
- The current conversation search reads only the rendered conversation's own submitted text, member replies, linked work and question history. Find results return to their source inside the existing feed. No hidden reasoning, other rooms, external resources or cross-project full text index. Use text escaping and bounded snippets. Protect the current editor before navigating. On navigation refresh the target state, verify project, task, current owner and optional question, and resolve stale entries to a historical view or a clear error only. Never execute a task, retry, approve or answer as a side effect. Provide a path back to the previous place. Reload restores only a valid local location without replaying actions.
- The macOS shell reuses one NSWindow, NSStatusItem and engine. Red close and Cmd-W hide the window. Menu or Dock reopen it. Explicit quit must still shut down the service, invalidate callbacks and remove the item. Use only the exact verified main frame for the existing token and a separate agenthubActivity message containing pending and running integer counts only. Shell menu commands call window.__agenthubOpenActivity() or window.__agenthubFind() on the main document. Never use native notification permissions, login services, plaintext bodies in the status item or independent window data. Keep existing Windows behavior.
- An offline trial is a separate build configuration only, with a unique identity and local synthetic data, a strict process environment, verified non-production loopback port, stdin token handshake, lifetime bound to the parent, no real CLI, no accounts, workspace changes, external links or user file access beyond the bundled fixtures. Trial packaging must not change installed apps or reuse their paths. No production endpoint fallback. Probe the engine with and without authentication, close stdin, verify cleanup and restore the same fixture across launches. Compile and exercise the macOS lifecycle independently. Test stale items, privacy, direct links to ordinary and linked tasks, keyboard navigation, draft retention, menu actions and restart.

### 1E. Offline walkthrough

The standalone trial reports both setup.simulation and setup.trial. Only this explicit combination can present the trial entry. List the synthetic members that are available, keep the real conversation, search, activity, turn preview, controlled VCT build, linked execution and approval components, and omit navigation to unavailable providers, file pickers, external integrations or account settings. The lab engine owns access control even for direct requests. A scenario can switch to an existing sample owner or offer an unsent draft. Never overwrite other text, automatically send, approve, navigate to a foreign workspace, or start a build merely by opening a page. Revalidate the destination after switching. User-triggered builds target React or Vue copies and keep the standard stop and teardown controls. The trial icon and bundle identity must remain distinct. Test the signed resources with an isolated launcher, reverify the actual authenticated AppKit lifecycle using a disposable nonpersistent wrapper, and check narrow and desktop states. A real provider run and an installation remain out of scope.

### 1F. Explicit Claude guide sources

GET /api/catalog?guides=1 may add guideSources to the existing list. Each entry contains a qualified name (project:slug or personal:slug) and a source label only. Without this flag do not enumerate either new directory. GET /api/reference and the existing ref freeze path must use identical verified roots, size limits and source identity. Only explicit user selections read SKILL.md. Project access requires a readable binding. Reject links, ambiguous source selections, stale approvals and workspace changes. Keep the original key through preview, dispatch, member receipt and retry. No auto-injection of project guides, no executable plugin loading, no new tools, paths or provider permissions. Legacy unqualified guides keep their existing routing. Verify a same-name pair, rebind, rejection and removal, simulated worker readback, desktop packaging and UI. No schema changes.

### 1G. Reversible private conversation archive

POST /api/action setConversationArchived accepts id, room, conversationId, archived (boolean) and expectedRevision (nonnegative integer) for an owned named private thread. Return {conversation} after the existing persistence flush. Missing archiveRevision means zero. A change increments archiveRevision and sets archived to true or removes it. Old projects require no DDL. Only the named thread changes. Include reply-origin jobs when blocking archive for pending work. Preserve readback, drafts, model choices, original sessions and previous deduplication checks. Reject stale toggles and new sends, reply executions and resumes into archived threads until restored. Keep history and undo reachable. Exercise same-name siblings, active, pending, stale, restart, restore and a normal follow-up through actual routing.

### 1H. Observed tool results

Pair structured use and result events within each local CLI invocation, keyed by the reported call ID. Keep at most 64 calls. Emit only fixed categories and reported statuses in optional receipt.tools, with a limit indication on overflow. Never expose raw IDs, input, output, paths or provider-defined names. Duplicate starts and repeated completion events must not inflate counts. A missing, conflicting or unpaired result cannot certify success. Keep the existing permission rules, official Claude isolation, manual guide counts, approval, cancellation and late-event guards. This is observation only. Test with fake executables, real HTTP and worker restart, and a clearly identified sample operation in the trial.

### 1I. Background results

Track newly observed finished, failed or interrupted tasks in the existing 30-entry recent window, in process memory only. The first snapshot is a baseline. Use project, owner room, optional conversation and task identity. Pending approvals and questions remain separate. A visible open conversation clears only its own results. Do not persist bodies or request system notifications. Reorder and repeated polls must not recreate read marks. Test two same-member conversations, a foreign project, an archived source and an initial snapshot.

### 1J and 1K. In-flight directions and project navigation

Extend POST /api/action steer with the existing id, task, run and text. The server selects only the current active step of a team or non-starter chat, including linked chat. Retain task, room, original prompt, attachments, and permission. Replay the selected step with ordered corrections and ensure previous writers settle before writing. Reject stale and late events. No new file, network or plugin grants. Persist and verify the note. Exercise through the actual route, restart, and visible UI.

Explicit conversation navigation may request names, IDs and timestamps only across saved projects. Sort by project or descending activity, resolve the destination after loading, and preserve drafts. Project access is the shared default and upper bound of ordinary sends; keep provider and web isolation stricter and keep approval separate. A dedicated project setting affects future turns, not a running step. No DDL or existing database import. Exercise cross-thread and cross-project behavior, denial and restart.

### 1L. Review attachments and manual plugins together
Offer a single keep-list from the current composer's selected items. Cancel is inert. Apply only to the same unchanged draft and leave manual empty explicit. Preserve original references, other drafts, plugin installation and project defaults. No new APIs, file reads or imports. Test mixed types and real preview.
