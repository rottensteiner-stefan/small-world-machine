# `decide` Mode — Deliberation & Decision Protocol

Use `decide` mode for questions with multiple plausible answers where **unanimous consensus is not mandatory**—architecture trade-offs, tooling/API choices, prioritization, or risk assessments. Both a reasoned decision and a documented `NO_CONSENSUS` are valid terminal outcomes.

---

## 1. Initialization & Question Framing

Initialize with an odd number of voters (typically **3 voters**, or a non-voting `--observer` coordinator + 3 voting specialists) to avoid 2-way ties:
```bash
node .agents/skills/collaborate/collab.mjs board-init <topic> Alice \
  --mode decide --observer --team "Bob:Systems:Favor simplicity,Charlie:QA:Favor safety,Dave:Perf:Favor throughput" \
  --question "<One-sentence question>"
```

Define four elements up front:
1. **Question** (one crisp sentence).
2. **Non-Negotiable Constraints** (hard limits, engine boundaries, budgets).
3. **Decision Criteria** (weighted if applicable).
4. **Candidate Options** (known options; new proposals remain welcome).

---

## 2. Fast & Isolated Blind Phase via `run_workflow` (Recommended)

Instead of manually managing `.blind.<Agent>.md` files and multi-turn `send_message` chains, run Round 1 + conditional Round 2 inside a single `run_workflow` script. This guarantees **physical anti-anchoring isolation**, schema-checked evidence tags, **early exit** when Round 1 already converges, and a hard **2-round cap**:

```python
# Pass Args={"question": "...", "constraints": "...", "options": ["A", "B"], "stances": ["Favor simplicity", "Favor safety", "Favor throughput"]}
phase("Round 1 — Blind Positions")
pos_schema = {
    "type": "object",
    "required": ["option", "rationale", "evidence", "assumptions", "top_risk"],
    "properties": {
        "option": {"type": "string"},
        "rationale": {"type": "string"},
        "evidence": {"type": "array", "items": {"type": "string"}},   # Prefix each with [MEASURED]/[SOURCED]/[JUDGMENT]
        "assumptions": {"type": "array", "items": {"type": "string"}}, # Prefix each with [ASSUMED]
        "top_risk": {"type": "string"},
    },
}

r1 = await parallel(args["stances"], lambda stance: agent(
    f"Question: {args['question']}\nConstraints: {args['constraints']}\nOptions: {args['options']}\n"
    f"Stance for Round 1 only: {stance}.\n"
    "Be concise (<= 200 words). Tag every claim with [MEASURED], [SOURCED], [ASSUMED], or [JUDGMENT].",
    schema=pos_schema,
    role=f"Blind ({stance})",
    model="flash",  # Use "inherit" only for deep codebase/architecture trade-offs
))

# Early Exit: skip Round 2 if all agents independently chose the same option
if len({p["option"] for p in r1}) == 1:
    log("Early exit: unanimous convergence in Round 1.")
    print({"converged_round": 1, "round1": r1, "round2": []})
else:
    phase("Round 2 — Critique & Novelty Check")
    crit_schema = {
        "type": "object",
        "required": ["option", "strongest_counter", "changed", "novelty", "new_evidence"],
        "properties": {
            "option": {"type": "string"},
            "strongest_counter": {"type": "string"},
            "changed": {"type": "boolean"},
            "novelty": {"type": "boolean"},
            "new_evidence": {"type": "array", "items": {"type": "string"}},
        },
    }
    r2 = await parallel(list(enumerate(r1)), lambda item: agent(
        f"Question: {args['question']}\nAll Round 1 positions: {r1}\n"
        f"You were agent #{item[0]}. State the strongest counter-argument against opposing views, "
        "retain or change your option, add new tagged evidence, and set novelty=false if no genuinely new argument exists.",
        schema=crit_schema,
        role=f"Critique #{item[0]+1}",
        model="inherit",
    ))
    stalled = all(not c["novelty"] for c in r2)
    print({"converged_round": 2 if not stalled else None, "stalled": stalled, "round1": r1, "round2": r2})
```

### Manual File Fallback (`post-blind` / `reveal-blind`)
If not using `run_workflow`, each voting agent writes `.agents/collaborate/<topic>.blind.<Agent>.md` (<= 6 KB) without reading peer files, commits via `collab.mjs post-blind <topic> <Agent>`, and the Coordinator verifies hashes via `collab.mjs reveal-blind <topic> Alice`.

---

## 3. Evidence Tags (Prevent Shared Hallucinations)

Every core claim MUST carry an explicit tag:
- `[MEASURED]` — Directly observed via command, benchmark, or profiler.
- `[SOURCED]` — Backed by a verifiable file, ADR, or spec.
- `[ASSUMED]` — Unverified factual assumption. **A decision MUST NEVER rely solely on `[ASSUMED]` claims.**
- `[JUDGMENT]` — Value judgment or trade-off weighting.

---

## 4. Stagnation, Deadlock & Outcomes

- **Hard Cap:** Never exceed **2 critique rounds** without explicit moderator approval.
- **Stagnation Trigger:** If all agents report `novelty: false` in Round 2, record `collab.mjs board-deadlock <topic> Alice --reason "Round 2 stagnation (all novelty=false)"` and resolve cleanly.

### Valid Terminal Outcomes (`resolve-board --outcome <Outcome>`)

| Outcome | Condition |
| :--- | :--- |
| `CONSENSUS` | All active voters voted `AGREE` on `P<n>`, no open `[TEAM_QUESTION]`s, and core claims are not purely `[ASSUMED]`. |
| `MAJORITY_WITH_DISSENT` | Strictly `> 50%` of active voters voted `AGREE` on `P<n>`, and dissenters recorded `DISSENT` or `DISAGREE` with rationale. |
| `NO_CONSENSUS` | Deadlock / tie without majority, or moderator chooses not to force a decision. Valid completion. |
| `MODERATOR_DECISION` | Human moderator breaks the tie directly (`--summary "<Decision>"`). |

Include the compact **Outcome Block** in `--summary` (rendered into `<topic>.md`):
```markdown
## Outcome — <YYYY-MM-DD>
- **Outcome:** CONSENSUS | MAJORITY_WITH_DISSENT | NO_CONSENSUS | MODERATOR_DECISION
- **Question:** <One sentence>
- **Decision:** <Chosen option, or "None">
- **Rationale:** <3–5 lines with [MEASURED]/[SOURCED]/[JUDGMENT] tags>
- **Rejected Alternatives & Why:** <Brief summary>
- **Minority Opinions / Residual Doubts:** <Per agent>
- **Unverified Assumptions:** <Remaining [ASSUMED] items>
- **Revision Conditions:** <When to revisit>
```

---

## 5. Special Case: 1 Agent + Moderator

Omit the blind phase. Deliver two distinct sections: **Position** and **Red Team** (strongest counter-case + `[ASSUMED]` inventory). Outcomes are `MODERATOR_DECISION` or `NO_CONSENSUS`.
