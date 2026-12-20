---
name: collaborate
description: >-
  Multi-agent deliberation, planning, and parallel problem-solving protocol backed by an event-sourced Blackboard (collab.mjs).
  Use when the user invokes /collaborate or asks for multi-perspective architecture design, trade-off decisions (decide mode),
  or coordinated plan-implement-verify cycles across specialized subagents. Do not use for trivial 1-2 step tasks, single-agent
  lookups, or code-driven fan-out better served by run_workflow.
---

# Multi-Agent Collaborate Protocol (Blackboard v2)

Fast, cost-bounded protocol for parallel deliberation, planning, and verified implementation across specialized AI agents guided by a human moderator.

**Inter-Agent Language Rule:** All subagent prompts, structured outputs, tasks, findings, proposals, votes, and CLI inputs MUST be in **English**. Replies to the human moderator match the moderator's language.

**Companion References** (load on demand):
- [commands.md](./references/commands.md) — `collab.mjs` CLI reference (`board-init --team`, `batch`, `--observer`, circuit breakers) & end-to-end example.
- [decide-mode.md](./references/decide-mode.md) — `decide` mode with `run_workflow` blind isolation template, evidence tags, early exit, and Outcome Block.
- [implementation-phase.md](./references/implementation-phase.md) — Runtime verification gate (`PASSED`/`FAILED`/`SIGN_OFF`), max-cycle circuit breaker, and workspace/worktree rules.
- [discussion-rules.md](./references/discussion-rules.md) — Token discipline, `[TEAM_QUESTION]`, `[OVERLAP]`, `[OBJECTION]`, and single-agent `Red Team` self-planning.

---

## 1. Pre-Flight Triage (Avoid Unnecessary Sessions)

Before launching a multi-agent session, check scope:
- **<= 2 files & unambiguous fix:** Solve directly—do **not** spawn `/collaborate`.
- **Uniform scan/audit over many files:** Use `run_workflow` with `model="flash"` (cheaper, faster fan-out).
- **Real trade-offs, cross-cutting architecture, or high-risk implementation + QA:** Launch `/collaborate`.

---

## 2. Adaptive Team Sizing & Model Tiering

### Default Team (3 Agents — Scales Up or Down)
Start lean; only add a 4th agent when architectural risk justifies the extra tokens:

| Size | Roster | Model Tier | Best For |
| :--- | :--- | :--- | :--- |
| **1 + Moderator** | `Alice` (Self-Plan + Red Team) | `inherit` | Solo planning / red-teaming with human approval |
| **2 (Fast)** | `Alice` (Coord + Impl), `Charlie` (Adversarial QA) | `inherit` + `flash` | Focused feature + independent runtime verification |
| **3 (Default)** | `Alice` (Coordinator & Architect), `Bob` (Implementation), `Charlie` (QA & Verification) | `inherit` / `inherit` / `flash` (or `inherit` for complex QA) | Standard plan-implement-verify & `decide` sessions |
| **4 (High-Stakes)** | `Alice` (Coord `--observer`), `Bob` (Dev), `Charlie` (QA), `Dave` (Systems Architect) | `inherit` / `inherit` / `flash` / `pro` or `inherit` | High-risk refactors, engine contracts, major ADRs |

- Use `research` subagent (`flash`) for codebase exploration, log checks, and test runs instead of burning heavy reasoning tokens.
- Pass `--observer` on `board-init` when `Alice` only mediates and does not vote—prevents Coordinator self-deadlock on `reveal-blind` and `CONSENSUS`.
- Dynamically resize via `board-limit <topic> <N>` (evicts excess workers and reopens incomplete tasks).

### Mandatory Startup Briefing
Whenever work starts or limits change, the Coordinator MUST output a concise briefing:
- **Topic & Mode:** `<topic>` (`plan` or `decide`)
- **Team & Budgets:** roster, model tiers, `--max-agents`, `--max-cycles` (default `2`), `--max-events` (default `40`)
- **Initial Parallel Dispatch:** exact work packages assigned

---

## 3. Single-Writer Orchestration & Cost Guardrails

1. **Single-Writer Coordinator (Zero Race Conditions, Minimal Tokens):**
   - Workers are pure specialists. They do **NOT** need to read `commands.md` or invoke `collab.mjs` directly.
   - Give each worker a narrow file scope, a hard output cap (<= 250 words or strict JSON), and ask for structured return data (`summary`, `findings[]`, `vote`, `rationale`, `verification`).
   - Only the **Coordinator** writes to `.board.jsonl` via `collab.mjs batch <topic> --ops '[...]'` (single CLI call, zero ID collisions, 3–5 fewer tool turns per worker).
2. **Parallel Subagents & Reactive Wakeup:**
   - Dispatch independent workers concurrently via `invoke_subagent` (`Workspace: "inherit"` for read-only/plan/decide; `Workspace: "share"` or `session-mailbox` path claims for concurrent edits).
   - **Never** poll with `board-watch` inside LLM subagents; rely on reactive completion notifications.
   - For Round 2 reviews, prefer a **fresh, compact worker** fed only the diff + concise summary rather than dragging an 80k-token conversation via `send_message`.
3. **Blind Isolation (`decide` Round 1):**
   - Prefer `run_workflow` `parallel(...)` with JSON `schema` (see [decide-mode.md](./references/decide-mode.md))—guarantees true isolation, structured evidence tags, and automatic early exit when all agents converge.
4. **Hard Circuit Breakers (Prevent Cost Explosions & Livelocks):**
   - **Max QA Fix Cycles (`--max-cycles 2`):** `collab.mjs` automatically enters `status: "deadlock"` if the same task fails runtime verification twice—escalate to the human moderator instead of looping.
   - **Max Critique Rounds (`2`):** In `decide`, stop after Round 2 (or immediately when Round 1 converges or Round 2 yields all `Novelty: no`).
   - **Max Event Budget (`--max-events 40`):** Blocks runaway boards until moderator resolves or grants budget (`board-resume --extend-events`).
5. **Swarm Boundary:** Do **not** invoke the `swarm` tool unless the human moderator explicitly invoked `/swarm`.

---

## 4. Core Blackboard Lifecycle

All state lives in `.agents/collaborate/<topic>.board.jsonl` (overrideable via `COLLAB_DIR`), appended atomically (<= 4 KB JSON lines):

```
[1. Init Team] ──► [2. Dispatch Workers] ──► [3. Batch Record] ──► [4. Vote & Verify] ──► [5. Resolve & Render]
board-init --team   invoke_subagent /         collab.mjs batch      post-proposal /        resolve-board
                    run_workflow              (tasks, findings)     post-verification      render
```

1. **Init Team (1 call):** `collab.mjs board-init <topic> Alice --mode plan|decide --team "Bob:Implementation,Charlie:QA" --question "<Goal>"`
2. **Parallel Work:** Launch workers with narrow file scopes and output caps. (In `plan`, QA drafts verification criteria in parallel while Dev implements.)
3. **Batch Persist:** Coordinator records completed tasks, evidence-tagged findings, and votes in a single `collab.mjs batch <topic> --ops '[...]'`.
4. **Gate & Resolve:**
   - `plan` mode: requires accepted proposal (`CONSENSUS`) and zero unresolved `FAILED` verifications (see [implementation-phase.md](./references/implementation-phase.md)).
   - `decide` mode: supports `CONSENSUS`, `MAJORITY_WITH_DISSENT` (> 50% active voters), `NO_CONSENSUS`, or `MODERATOR_DECISION` (see [decide-mode.md](./references/decide-mode.md)).
5. **Render & Hygiene:** Compile `<topic>.md` via `collab.mjs render <topic>`. Keep transient `.agents/collaborate/*` files out of git commits unless explicitly requested.
