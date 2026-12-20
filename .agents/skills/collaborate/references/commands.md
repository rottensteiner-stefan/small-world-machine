# `collab.mjs` Commands & Architecture Reference

Helper script: `node .agents/skills/collaborate/collab.mjs <command> <topic> [args...]` (zero external dependencies).

---

## 1. Blackboard Architecture & Safety Invariants

- **Single-Writer Default:** Workers return structured results; the Coordinator persists them via `batch` in one CLI call (0 ID collisions, minimal token overhead).
- **POSIX Atomic Appends:** `appendBoardEvent` enforces `<= 4096` bytes per JSON line (`fs.appendFileSync(..., { flag: 'a' })`). Put large specs/diffs in markdown files and cite their path.
- **Voter vs. Observer:** Agents joined with `--observer` appear in the roster without blocking `CONSENSUS` or `reveal-blind`.
- **Circuit Breakers:**
  - `--max-cycles <C>` (default `2`): hitting `C` `FAILED` verifications on a task automatically transitions the board to `deadlock`.
  - `--max-events <E>` (default `40`): blocks runaway boards until moderator resolves or runs `board-resume --extend-events <K>`.
- **Verification Gate:** `resolve-board --outcome CONSENSUS` automatically rejects closure if any task's latest verification is `FAILED` (requires a subsequent `PASSED` or explicit `--force`).
- **Git Hygiene:** Session files in `.agents/collaborate/` (override via `COLLAB_DIR`) are transient working artifacts—never stage or commit them unintentionally.

---

## 2. Blackboard Commands

### Session, Roster & Circuit Breakers
| Command | Purpose |
| :--- | :--- |
| `board-init <topic> [Coord] [--mode plan\|decide] [--role <R>] [--observer] [--team "Bob:Dev,Charlie:QA"] [--max-agents <N>] [--max-cycles <C>] [--max-events <E>] [--question "<Q>"]` | Create `<topic>.board.jsonl` and register coordinator + team in one call. |
| `board-join <topic> <Agent> [--role <R>] [--stance <S>] [--observer]` | Register an additional participant (enforces `--max-agents`). |
| `board-limit <topic> <N>` | Change team cap dynamically; evicts excess workers and reopens incomplete tasks. |
| `board-pause <topic> [Author] [--reason "<R>"]` | Freeze worker writes while keeping moderator controls active. |
| `board-deadlock <topic> [Author] [--reason "<R>"]` | Explicitly transition board to `deadlock` (e.g. `decide` stagnation). |
| `board-resume <topic> [Author] [--extend-cycles <K>] [--extend-events <K>]` | Resume a `paused` or `deadlock` board and optionally raise budgets. |
| `board-kick <topic> <Agent> [--by <Author>] [--reason "<R>"]` | Evict worker, drop its vote weight, and reopen its incomplete tasks. |

### Tasks, Findings, Notes & Batching
| Command | Purpose |
| :--- | :--- |
| `batch <topic> --ops '<JSON>' \| --file <path> \| stdin` | Execute an array of `{ "cmd", "args", "opt" }` operations in a single Node invocation. |
| `post-task <topic> <Author> "<Title>" [--assign <Agent>] [--id <T>] [--overlap "<Domain>"]` | Post work package (monotonic `T1, T2...`, registers assignee, enforces `max_agents`). |
| `claim-task <topic> <Agent> <TaskId>` | Mark task `in_progress`. |
| `complete-task <topic> <Agent> <TaskId> --result "<Summary>"` | Mark task `completed`. |
| `post-finding <topic> <Agent> --title "<Title>" [--task <T>] [--severity info\|minor\|major\|critical] [--evidence MEASURED\|SOURCED\|ASSUMED\|JUDGMENT] [--file <Path>] [--line <N>] [--desc "<Desc>"]` | Record structured observation, bug, or evidence-tagged claim. |
| `post-note <topic> <Author> "<Text>"` | Record concise note, `[TEAM_QUESTION]`, or `[OBJECTION]`. |

### Blind Phase, Consensus, Verification & Inspection
| Command | Purpose |
| :--- | :--- |
| `post-blind <topic> <Agent> [--file <Path>]` | Commit SHA-256 hash of `<topic>.blind.<Agent>.md` (`decide` mode). |
| `reveal-blind <topic> <Author> [--allow-partial]` | Verify hashes of all voting participants' blind files and output revealed content. |
| `post-proposal <topic> <Agent> <P<n>> "<Title>" [--desc "<D>"] [--retract "<Cond>"]` | Open proposal `P<n>` (voting proposer auto-votes `AGREE`; observer does not). |
| `post-vote <topic> <Agent> <P<n>> <AGREE\|DISAGREE\|DISSENT> [--reason "<R>"] [--doubt "<D>"]` | Register vote; reports `proposalStatus` and `missing_votes`. |
| `post-verification <topic> <Reviewer> <PASSED\|FAILED\|SIGN_OFF> [--task <T>] [--tool "<Tool>"] [--summary "<S>"]` | Record runtime check; triggers `deadlock` circuit breaker if task hits `max_cycles` failures. |
| `resolve-board <topic> <Author> --outcome <CONSENSUS\|MAJORITY_WITH_DISSENT\|NO_CONSENSUS\|MODERATOR_DECISION> [--summary "<S>"] [--force]` | Enforce consensus/majority/verification gates and close the board. |
| `board <topic> [--json]` | Compact live diagnostics (`budget`, `missing_votes`, `missing_blind`, `unresolved_failed_verifications`). |
| `render <topic> [--stdout]` | Compile `<topic>.board.jsonl` into `<topic>.md`. |
| `board-watch <topic> [--task <T>] [--agent <A>] [--proposal <P>] [--status <S>] [--timeout <sec>]` | External CLI watcher (`fs.watch`). Never run inside LLM subagents. |
| `status` | Summary table across all boards in `COLLAB_DIR`. |

---

## 3. Moderator Steering Mapping

| Moderator Intent | `collab.mjs` Command |
| :--- | :--- |
| `/collaborate --limit <N>` | `board-limit <topic> <N>` |
| `/collaborate --pause` | `board-pause <topic> moderator` |
| `/collaborate --resume` | `board-resume <topic> moderator [--extend-cycles 2 --extend-events 20]` |
| `/collaborate --kick <Agent>` | `board-kick <topic> <Agent>` |
| `/collaborate --decide "<Decision>"` | `resolve-board <topic> moderator --outcome MODERATOR_DECISION --summary "<Decision>"` + `render <topic>` |
| `/collaborate --stop [--outcome <O>]` | `resolve-board <topic> moderator --outcome <O or NO_CONSENSUS>` + `render <topic>` |
| `/collaborate --status` | `status` |

---

## 4. Lean Single-Writer 3-Agent Example (`plan` Mode)

```bash
# 1. One-shot team & task init
node .agents/skills/collaborate/collab.mjs board-init stage-audio Alice \
  --mode plan --role "Coordinator & Architect" --team "Bob:Implementation,Charlie:QA" \
  --max-agents 3 --max-cycles 2 --question "Eliminate per-frame allocations in StageAudioController"

node .agents/skills/collaborate/collab.mjs batch stage-audio --ops '[
  {"cmd":"post-task","args":["Alice","Refactor update() scratch buffers"],"opt":{"assign":"Bob"}},
  {"cmd":"post-task","args":["Alice","Verify runtime WebAudio playback and tests"],"opt":{"assign":"Charlie"}}
]'

# 2. Coordinator dispatches Bob (inherit) & Charlie (flash for test prep, then runtime verify) via invoke_subagent.
# 3. After workers return structured outputs, Coordinator records results + votes in ONE batch call:
node .agents/skills/collaborate/collab.mjs batch stage-audio --ops '[
  {"cmd":"complete-task","args":["Bob","T1"],"opt":{"result":"Moved temp arrays to scratch pool"}},
  {"cmd":"post-finding","args":["Bob"],"opt":{"task":"T1","severity":"info","evidence":"MEASURED","file":"src/audio/StageAudioController.ts","title":"Zero allocations in update(dt)"}},
  {"cmd":"post-verification","args":["Charlie","PASSED"],"opt":{"task":"T2","tool":"vitest + headless browser","summary":"0 console warnings, audio clean"}},
  {"cmd":"complete-task","args":["Charlie","T2"],"opt":{"result":"Runtime and tests verified"}},
  {"cmd":"post-proposal","args":["Alice","P1","Accept StageAudioController zero-GC refactor"]},
  {"cmd":"post-vote","args":["Bob","P1","AGREE"],"opt":{"reason":"Benchmarks clean"}},
  {"cmd":"post-vote","args":["Charlie","P1","AGREE"],"opt":{"reason":"Runtime verified"}},
  {"cmd":"post-verification","args":["Charlie","SIGN_OFF"],"opt":{"summary":"All acceptance criteria satisfied"}},
  {"cmd":"resolve-board","args":["Alice"],"opt":{"outcome":"CONSENSUS","summary":"Zero-GC refactor verified and signed off."}},
  {"cmd":"render","args":[]}
]'
```
