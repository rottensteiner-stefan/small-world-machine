# Implementation & Runtime Verification (`plan` Mode)

Reaching proposal consensus on a **plan** does NOT prove the implementation works. Never conflate `P<n> status: accepted` with verified runtime behavior.

---

## 1. Runtime Verification Gate & Retry Circuit Breaker

### Static Green != Runtime Validity
- `npm run typecheck`, `npm test`, and `npm run build` prove static types, unit mocks, and bundling ONLY.
- For GPU/WebGPU/WebGL shaders, scene lifecycles, audio playback, and browser DOM interactions, static green proves **nothing** about runtime validity.
- Implementing workers MUST report accurately (e.g. `"typecheck/test/build passing; runtime not yet verified"`).
- QA (`Charlie`) prepares verification criteria **in parallel** while `Bob` implements, then verifies independently with the actual runtime tool (e.g. headless browser / `chrome-devtools-cli` / visual inspection) and names that exact tool.

### Verification Lifecycle in `collab.mjs`
```bash
# On runtime failure (blocks CONSENSUS until a subsequent PASSED for the same task):
node .agents/skills/collaborate/collab.mjs post-verification <topic> Charlie FAILED --task T1 --tool "chrome-devtools-cli" --summary "WebGPU pipeline error: ..."

# After developer fixes and fresh reviewer verifies:
node .agents/skills/collaborate/collab.mjs post-verification <topic> Charlie PASSED --task T1 --tool "chrome-devtools-cli" --summary "60fps rendered, 0 console/shader errors"

# Final QA sign-off before closing:
node .agents/skills/collaborate/collab.mjs post-verification <topic> Charlie SIGN_OFF --summary "All acceptance criteria and runtime checks satisfied"
```

**Hard Rules:**
1. **Automatic Livelock Circuit Breaker (`--max-cycles 2`):** If the same task logs `FAILED` twice (`2/2`), `collab.mjs` automatically transitions the board to `status: "deadlock"` and stops further worker mutations. Escalate to the human moderator (`board-resume --extend-cycles 1` or re-scope)—never burn tokens in an infinite QA↔Dev loop.
2. **Enforced Verification Gate:** `resolve-board --outcome CONSENSUS` fails automatically if any task's latest verification is still `FAILED` (requires a subsequent `PASSED` or moderator `--force`).
3. **No Unilateral Reviewer Edits:** If QA logs `FAILED`, route the fix back to the assigned developer rather than silently editing their owned files.
4. **Fresh Review Context:** For re-verification after a fix, prefer spawning a fresh lightweight QA worker with the targeted diff + previous failure summary rather than reusing an inflated conversation.

---

## 2. Parallel Workspaces & Deadlock-Free Git Rules (`the-whisper`)

Prevent AB-BA file lock deadlocks by partitioning file ownership **top-down before dispatching workers**:

| Scenario | Strategy |
| :--- | :--- |
| Planning, `decide`, read-only review/QA | `invoke_subagent(..., Workspace="inherit")`. |
| Concurrent code edits in disjoint modules | `invoke_subagent(..., Workspace="share")` (preferred—zero AB-BA mailbox deadlock) OR shared checkout with non-overlapping `session-mailbox` path claims (`mailbox.mjs claim`). |
| Multi-milestone work leaving tree red | **One git worktree per session** (never one worktree per worker). |

### Single Session Worktree Setup (When Needed)
```bash
git worktree add ../the-whisper-<topic> -b <topic>
cd ../the-whisper-<topic> && npm ci
ln -s /Users/stefan.rottensteiner/Projekte/rottensteiner-stefan/the-whisper/.agents/scratches .agents/scratches
echo '.agents/scratches' >> "$(git rev-parse --git-common-dir)/info/exclude"
```

### Shared-Checkout Hygiene
- **Path-Scoped Commits Only:** Follow `session-mailbox` rules (`git add -- <paths>`, `git commit -m "<quote>" -- <paths>`). Never run `git add -A`, `git commit -a`, or `git stash` over peer work.
- **Hot Shared Files in `the-whisper`:** Route edits to `docs/log.md`, `.agents/BACKLOG.md`, `.agents/MEMORY.md`, and `package.json` exclusively through the Coordinator.
- **Cleanup:** Remove any temporary worktree (`git worktree remove ../the-whisper-<topic>`) after merging back to `main`.
