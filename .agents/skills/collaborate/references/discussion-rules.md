# Discussion Rules, Markers & Self-Planning

---

## 1. Context Diet & Output Caps

- **Strict Worker Budget:** Worker summaries and findings MUST stay under **250 words** (or compact JSON). Cite `file:line` and IDs (`Ref F2`, `Ref T1`, `Ref P1`)—never paste full files or quote peer output verbatim.
- **Narrow Input Scope:** Coordinator passes each worker *only* the files and constraints relevant to its task—never dump the entire `.board.jsonl` or unrelated worker transcripts.
- **Atomic Event Limit:** Every `collab.mjs` event is capped at `4096` bytes. For long specs or diffs, write a separate markdown artifact and reference its path.

---

## 2. Structured Coordination Markers

| Marker | Usage & Rule |
| :--- | :--- |
| `[TEAM_QUESTION: <Title>]` | Posted via `post-note`. Every active voter MUST answer before voting `AGREE` on a final proposal. |
| `[OVERLAP: <Domain>: <A> <-> <B>]` | Passed via `post-task --overlap "<Domain>"`. Coordinator assigns exact file ownership before implementation begins to prevent AB-BA edit conflicts. |
| `[OBJECTION: <Agent>]` | Recorded via `post-vote ... DISAGREE` or `post-note`. Blocks `CONSENSUS` until resolved or retracted. |
| `[POSITION_CHANGE: <A> -> <B>]` | Explicitly records a changed stance with new tagged evidence in `decide` Round 2. |

---

## 3. Single-Agent Self-Planning (1 Agent + Moderator)

When `plan` mode runs with 1 AI agent and the human moderator as counter-party:

1. **Draft Plan:** Define Phase A goals/constraints and Phase B tasks + runtime verification steps.
2. **Mandatory Red Team (`post-note` or plan artifact):** Write the strongest possible case against your own plan:
   - List all unverified factual assumptions (`[ASSUMED]`).
   - Identify the **2 most likely failure modes** and their early warning signals.
   - Present **>= 1 serious alternative** and why it was rejected.
   - List explicit decisions or runtime checks owned by the moderator.
3. **Respond & Propose:** Address Red Team findings, then run `post-proposal <topic> <Agent> P1 "<Title>"`.
   - `collab.mjs` sets `P1` to `awaiting_moderator` (`missing_votes: ["moderator"]`) until the moderator approves:
     ```bash
     node .agents/skills/collaborate/collab.mjs post-vote <topic> moderator P1 AGREE --reason "Plan approved"
     ```
   - Only then can `resolve-board ... --outcome CONSENSUS` succeed.
