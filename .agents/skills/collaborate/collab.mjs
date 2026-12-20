#!/usr/bin/env node
// collab.mjs — Deterministic event-sourced Blackboard state machine for the collaborate skill.
// Zero external dependencies. Atomic POSIX appends (<= 4096B per JSON line), Single-Writer batching,
// deadlock/budget circuit breakers, and verification gates.
import fs from 'node:fs';
import crypto from 'node:crypto';
import path from 'node:path';

const getDefaultDir = () => process.env.COLLAB_DIR || '.agents/collaborate';
const MAX_ATOMIC_EVENT_BYTES = 4096;
const DEFAULT_MAX_CYCLES = 2;
const DEFAULT_MAX_EVENTS = 40;

const VALID_MODES = new Set(['plan', 'decide']);
const VALID_EVIDENCE = new Set(['MEASURED', 'SOURCED', 'ASSUMED', 'JUDGMENT']);
const VALID_SEVERITIES = new Set(['info', 'minor', 'major', 'critical']);
const VALID_OUTCOMES = new Set(['CONSENSUS', 'MAJORITY_WITH_DISSENT', 'NO_CONSENSUS', 'MODERATOR_DECISION']);
const VALID_VOTES = new Set(['AGREE', 'DISAGREE', 'DISSENT']);
const VALID_VERIFICATIONS = new Set(['PASSED', 'FAILED', 'SIGN_OFF']);

const now = () => new Date().toISOString().replace(/\.\d+Z$/, 'Z');
const sha = (text) => crypto.createHash('sha256').update(text).digest('hex');

class CollabError extends Error {}

function fail(msg, exitCode = 1) {
  const err = new CollabError(msg);
  err.exitCode = exitCode;
  throw err;
}

function parseArgs(argv) {
  const pos = [];
  const opt = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) {
      pos.push(a);
      continue;
    }
    const next = argv[i + 1];
    if (next === undefined || next.startsWith('--')) {
      opt[a.slice(2)] = true;
    } else {
      opt[a.slice(2)] = next;
      i++;
    }
  }
  return { pos, opt };
}

function resolveBoard(topic) {
  if (!topic) fail('Missing <topic> argument.');
  let t = topic;
  if (!t.includes('/') && !fs.existsSync(t)) t = path.join(getDefaultDir(), t);
  if (t.endsWith('.board.jsonl')) return t;
  return t.replace(/\.[^./]+$/, '') + '.board.jsonl';
}

function readBoardEvents(boardPath) {
  if (!fs.existsSync(boardPath)) fail(`${boardPath} does not exist (run "board-init" first).`);
  const content = fs.readFileSync(boardPath, 'utf8');
  const lines = content.split('\n').filter((l) => l.trim().length > 0);
  const events = [];
  for (let i = 0; i < lines.length; i++) {
    try {
      events.push(JSON.parse(lines[i]));
    } catch (e) {
      fail(`Corrupt JSON line ${i + 1} in ${boardPath}: ${e.message}`);
    }
  }
  return events;
}

function appendBoardEvent(boardPath, event) {
  event.timestamp ??= now();
  const dir = path.dirname(boardPath);
  fs.mkdirSync(dir, { recursive: true });
  const line = JSON.stringify(event) + '\n';
  const bytes = Buffer.byteLength(line, 'utf8');
  if (bytes > MAX_ATOMIC_EVENT_BYTES) {
    fail(
      `Event payload exceeds ${MAX_ATOMIC_EVENT_BYTES}B atomic POSIX append cap (${bytes}B). Write long prose to a markdown file and cite its path.`,
    );
  }
  fs.appendFileSync(boardPath, line, { flag: 'a' });
  return event;
}

function escapeTableCell(value) {
  if (value === null || value === undefined || value === '') return '—';
  return String(value).replace(/\|/g, '\\|').replace(/\r?\n+/g, '<br>');
}

function parsePositiveInt(raw, flagName) {
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1) fail(`${flagName} must be a positive integer.`);
  return n;
}

function parseTeamSpec(raw) {
  return String(raw)
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((entry) => {
      const [name, role = '', stance = null] = entry.split(':').map((s) => s.trim());
      if (!name) fail(`Invalid --team entry "${entry}". Expected "Name[:Role[:Stance]]".`);
      return { name, role, stance: stance || null };
    });
}

// ---- Pure Event-Sourcing Projection --------------------------------------------------------

function projectBoard(events) {
  const state = {
    topic: null,
    mode: 'plan',
    question: null,
    status: 'active', // 'active' | 'paused' | 'deadlock' | 'resolved'
    deadlockReason: null,
    coordinator: null,
    max_agents: null,
    max_cycles: DEFAULT_MAX_CYCLES,
    max_events: DEFAULT_MAX_EVENTS,
    created_at: null,
    resolved_at: null,
    outcome: null,
    summary: null,
    roster: {}, // name -> { name, role, stance, voting, joinedAt }
    tasks: {},
    findings: [],
    blindSubmissions: {},
    blindRevealed: false,
    proposals: {},
    verifications: [],
    taskFailCounts: {},
    notes: [],
    warnings: [],
    eventCount: events.length,
  };

  const ensureRoster = (name, timestamp, defaults = {}) => {
    if (!name || name === 'moderator' || state.roster[name]) return;
    state.roster[name] = {
      name,
      role: defaults.role ?? '',
      stance: defaults.stance ?? null,
      voting: defaults.voting ?? true,
      joinedAt: timestamp,
    };
  };

  for (const ev of events) {
    switch (ev.type) {
      case 'board_initialized':
        state.topic = ev.topic;
        state.mode = ev.mode ?? 'plan';
        state.question = ev.question ?? null;
        state.coordinator = ev.coordinator ?? null;
        state.max_agents = ev.max_agents ? Number(ev.max_agents) : null;
        state.max_cycles = ev.max_cycles ? Number(ev.max_cycles) : DEFAULT_MAX_CYCLES;
        state.max_events = ev.max_events ? Number(ev.max_events) : DEFAULT_MAX_EVENTS;
        state.created_at = ev.timestamp;
        if (ev.coordinator) {
          state.roster[ev.coordinator] = {
            name: ev.coordinator,
            role: ev.coordinatorRole ?? 'Coordinator',
            stance: ev.coordinatorStance ?? null,
            voting: ev.coordinatorVoting !== false,
            joinedAt: ev.timestamp,
          };
        }
        break;

      case 'board_limit_set':
        state.max_agents = Number(ev.limit);
        break;

      case 'board_budget_extended':
        if (ev.cycles) state.max_cycles += Number(ev.cycles);
        if (ev.events) state.max_events += Number(ev.events);
        break;

      case 'board_paused':
        state.status = 'paused';
        break;

      case 'board_deadlocked':
        state.status = 'deadlock';
        state.deadlockReason = ev.reason ?? 'Deadlock declared';
        break;

      case 'board_resumed':
        if (state.status === 'paused' || state.status === 'deadlock') {
          state.status = 'active';
          state.deadlockReason = null;
        }
        break;

      case 'agent_evicted':
        delete state.roster[ev.agent];
        for (const task of Object.values(state.tasks)) {
          if (task.assignedTo === ev.agent && task.status !== 'completed') {
            task.assignedTo = null;
            task.status = 'open';
            task.claimedAt = null;
          }
        }
        break;

      case 'agent_joined':
        state.roster[ev.agent] = {
          name: ev.agent,
          role: ev.role ?? '',
          stance: ev.stance ?? null,
          voting: ev.voting !== false,
          joinedAt: ev.timestamp,
        };
        break;

      case 'task_posted':
        if (state.tasks[ev.taskId]) {
          state.warnings.push(`Duplicate taskId "${ev.taskId}" detected in event log.`);
        }
        state.tasks[ev.taskId] = {
          id: ev.taskId,
          title: ev.title,
          assignedTo: ev.assignedTo ?? null,
          overlap: ev.overlap ?? null,
          status: ev.assignedTo ? 'claimed' : 'open',
          createdBy: ev.author,
          createdAt: ev.timestamp,
          claimedAt: ev.assignedTo ? ev.timestamp : null,
          completedAt: null,
          result: null,
        };
        ensureRoster(ev.author, ev.timestamp);
        ensureRoster(ev.assignedTo, ev.timestamp);
        break;

      case 'task_claimed':
        if (state.tasks[ev.taskId]) {
          state.tasks[ev.taskId].assignedTo = ev.agent;
          state.tasks[ev.taskId].status = 'in_progress';
          state.tasks[ev.taskId].claimedAt = ev.timestamp;
        }
        ensureRoster(ev.agent, ev.timestamp);
        break;

      case 'task_completed':
        if (state.tasks[ev.taskId]) {
          state.tasks[ev.taskId].status = 'completed';
          state.tasks[ev.taskId].completedAt = ev.timestamp;
          state.tasks[ev.taskId].result = ev.result ?? null;
          if (ev.agent) state.tasks[ev.taskId].assignedTo = ev.agent;
        }
        ensureRoster(ev.agent, ev.timestamp);
        break;

      case 'finding_posted':
        state.findings.push({
          id: ev.findingId ?? `F${state.findings.length + 1}`,
          taskId: ev.taskId ?? null,
          severity: ev.severity ?? 'info',
          evidence: ev.evidence ?? null,
          file: ev.file ?? null,
          line: ev.line ?? null,
          title: ev.title,
          description: ev.description ?? '',
          author: ev.author,
          timestamp: ev.timestamp,
        });
        ensureRoster(ev.author, ev.timestamp);
        break;

      case 'blind_submitted':
        state.blindSubmissions[ev.agent] = {
          agent: ev.agent,
          hash: ev.hash,
          file: ev.file,
          submittedAt: ev.timestamp,
        };
        ensureRoster(ev.agent, ev.timestamp);
        break;

      case 'blind_revealed':
        state.blindRevealed = true;
        break;

      case 'proposal_posted':
        state.proposals[ev.proposalId] = {
          id: ev.proposalId,
          title: ev.title,
          description: ev.description ?? '',
          retractCondition: ev.retractCondition ?? null,
          proposedBy: ev.author,
          timestamp: ev.timestamp,
          votes: {},
          status: 'open',
          missingVoters: [],
        };
        ensureRoster(ev.author, ev.timestamp);
        if (ev.author !== 'moderator' && state.roster[ev.author]?.voting !== false) {
          state.proposals[ev.proposalId].votes[ev.author] = {
            vote: 'AGREE',
            reason: 'Proposer',
            doubt: null,
            timestamp: ev.timestamp,
          };
        }
        break;

      case 'vote_posted':
        if (state.proposals[ev.proposalId]) {
          state.proposals[ev.proposalId].votes[ev.agent] = {
            vote: ev.vote,
            reason: ev.reason ?? null,
            doubt: ev.doubt ?? null,
            timestamp: ev.timestamp,
          };
        }
        ensureRoster(ev.agent, ev.timestamp);
        break;

      case 'verification_posted': {
        state.verifications.push({
          id: ev.verificationId ?? `V${state.verifications.length + 1}`,
          taskId: ev.taskId ?? null,
          reviewer: ev.reviewer,
          status: ev.status,
          tool: ev.tool ?? null,
          summary: ev.summary ?? '',
          timestamp: ev.timestamp,
        });
        if (ev.status === 'FAILED') {
          const key = ev.taskId ?? '__global__';
          state.taskFailCounts[key] = (state.taskFailCounts[key] ?? 0) + 1;
        }
        ensureRoster(ev.reviewer, ev.timestamp);
        break;
      }

      case 'board_resolved':
        state.status = 'resolved';
        state.outcome = ev.outcome;
        state.summary = ev.summary ?? null;
        state.resolved_at = ev.timestamp;
        break;

      case 'note_posted':
        state.notes.push({
          text: ev.text,
          author: ev.author,
          timestamp: ev.timestamp,
        });
        break;
    }
  }

  // Derive proposal statuses strictly from active voting roster members
  const activeVoters = Object.values(state.roster)
    .filter((r) => r.voting !== false)
    .map((r) => r.name);
  const voterSet = new Set(activeVoters);
  const isSoloPlan = state.mode === 'plan' && activeVoters.length === 1;

  for (const p of Object.values(state.proposals)) {
    const activeVotes = Object.entries(p.votes).filter(([agent]) => voterSet.has(agent));
    const agreeCount = activeVotes.filter(([, v]) => v.vote === 'AGREE').length;
    const hasDispute = activeVotes.some(([, v]) => v.vote === 'DISAGREE' || v.vote === 'DISSENT');
    p.missingVoters = activeVoters.filter((v) => !p.votes[v]);

    if (hasDispute) {
      p.status = 'disputed';
    } else if (activeVoters.length > 0 && agreeCount >= activeVoters.length) {
      if (isSoloPlan && p.votes.moderator?.vote !== 'AGREE') {
        p.status = 'awaiting_moderator';
        p.missingVoters = ['moderator'];
      } else {
        p.status = 'accepted';
      }
    } else {
      p.status = 'open';
    }
  }

  return state;
}

function getUnresolvedFailedVerifications(state) {
  const latestByScope = new Map();
  for (const v of state.verifications) {
    if (v.status === 'SIGN_OFF') continue;
    const key = v.taskId ?? '__global__';
    latestByScope.set(key, v);
  }
  const unresolved = [];
  for (const [scope, v] of latestByScope.entries()) {
    if (v.status === 'FAILED') {
      unresolved.push({ scope: scope === '__global__' ? 'board' : scope, id: v.id, summary: v.summary });
    }
  }
  return unresolved;
}

// ---- Guard Helpers -------------------------------------------------------------------------

function assertBoardMutable(state, { allowWhenPaused = false, allowWhenDeadlock = false, bypassEventCap = false } = {}) {
  if (state.status === 'resolved') {
    fail(`Board "${state.topic}" is already resolved (${state.outcome}); no further mutations allowed.`);
  }
  if (state.status === 'paused' && !allowWhenPaused) {
    fail(`Board "${state.topic}" is paused; moderator/coordinator must run "board-resume" first.`);
  }
  if (state.status === 'deadlock' && !allowWhenDeadlock) {
    fail(
      `Board "${state.topic}" is in deadlock (${state.deadlockReason ?? 'limit reached'}). Resolve via "resolve-board" or resume via "board-resume --extend-cycles <K>".`,
    );
  }
  if (!bypassEventCap && state.max_events && state.eventCount >= state.max_events) {
    fail(
      `Event budget reached (${state.eventCount}/${state.max_events}). Escalate to moderator: run "resolve-board" or "board-resume --extend-events <K>".`,
    );
  }
}

function assertCanJoinRoster(state, agent) {
  if (!agent || agent === 'moderator') return;
  if (state.roster[agent]) return;
  if (state.max_agents && Object.keys(state.roster).length >= state.max_agents) {
    fail(`Team limit (${state.max_agents} active agents) reached; cannot add "${agent}".`);
  }
}

function nextId(existingIds, prefix) {
  const re = new RegExp(`^${prefix}(\\d+)$`);
  let maxNum = 0;
  for (const id of existingIds) {
    const m = re.exec(id);
    if (m) maxNum = Math.max(maxNum, Number(m[1]));
  }
  return `${prefix}${maxNum + 1}`;
}

// ---- Markdown Renderer ---------------------------------------------------------------------

function renderBoardToMarkdown(state, topicPath) {
  const lines = [];
  const title = path.basename(topicPath).replace(/\.[^./]+$/, '');
  lines.push(`# Blackboard: ${title}\n`);
  const maxInfo = state.max_agents ? ` | **Max Agents:** ${state.max_agents}` : '';
  lines.push(
    `> **Mode:** \`${state.mode}\` | **Status:** \`${state.status}\` | **Coordinator:** ${state.coordinator ? `**${state.coordinator}**` : '—'}${maxInfo} | **Events:** ${state.eventCount}/${state.max_events} | **Max QA Cycles:** ${state.max_cycles}`,
  );
  if (state.question) lines.push(`> **Question / Goal:** ${state.question}`);
  if (state.deadlockReason) lines.push(`> **Deadlock:** ${state.deadlockReason}`);
  if (state.resolved_at) lines.push(`> **Outcome:** \`${state.outcome}\` | **Resolved At:** ${state.resolved_at}`);
  lines.push('');

  lines.push('## Roster\n');
  const rosterEntries = Object.values(state.roster);
  if (rosterEntries.length === 0) {
    lines.push('*No agents registered yet.*\n');
  } else {
    lines.push('| Agent | Role | Voting | Stance | Joined |');
    lines.push('| :--- | :--- | :--- | :--- | :--- |');
    for (const r of rosterEntries) {
      lines.push(
        `| **${escapeTableCell(r.name)}** | ${escapeTableCell(r.role)} | ${r.voting === false ? 'observer' : 'voter'} | ${escapeTableCell(r.stance)} | ${escapeTableCell(r.joinedAt)} |`,
      );
    }
    lines.push('');
  }

  lines.push('## Tasks\n');
  const taskEntries = Object.values(state.tasks);
  if (taskEntries.length === 0) {
    lines.push('*No tasks posted yet.*\n');
  } else {
    lines.push('| ID | Title | Assigned To | Overlap | Status | Result / Summary |');
    lines.push('| :--- | :--- | :--- | :--- | :--- | :--- |');
    for (const t of taskEntries) {
      lines.push(
        `| \`${t.id}\` | ${escapeTableCell(t.title)} | ${t.assignedTo ? `**${escapeTableCell(t.assignedTo)}**` : '—'} | ${escapeTableCell(t.overlap)} | \`${t.status}\` | ${escapeTableCell(t.result)} |`,
      );
    }
    lines.push('');
  }

  if (state.findings.length > 0) {
    lines.push('## Findings\n');
    lines.push('| ID | Task | Severity | Evidence | Location | Title & Description | Author |');
    lines.push('| :--- | :--- | :--- | :--- | :--- | :--- | :--- |');
    for (const f of state.findings) {
      const loc = f.file ? (f.line ? `\`${f.file}:${f.line}\`` : `\`${f.file}\``) : '—';
      const desc = f.description ? `<br>*${escapeTableCell(f.description)}*` : '';
      const evTag = f.evidence ? `\`[${f.evidence}]\`` : '—';
      lines.push(
        `| \`${f.id}\` | ${f.taskId ? `\`${f.taskId}\`` : '—'} | \`${f.severity}\` | ${evTag} | ${loc} | **${escapeTableCell(f.title)}**${desc} | **${escapeTableCell(f.author)}** |`,
      );
    }
    lines.push('');
  }

  const blindEntries = Object.values(state.blindSubmissions);
  if (blindEntries.length > 0) {
    lines.push(`## Blind Submissions (${state.blindRevealed ? 'revealed' : 'sealed'})\n`);
    lines.push('| Agent | File | SHA-256 (prefix) | Submitted |');
    lines.push('| :--- | :--- | :--- | :--- |');
    for (const b of blindEntries) {
      lines.push(`| **${escapeTableCell(b.agent)}** | \`${escapeTableCell(b.file)}\` | \`${b.hash.slice(0, 12)}\` | ${escapeTableCell(b.submittedAt)} |`);
    }
    lines.push('');
  }

  if (Object.keys(state.proposals).length > 0) {
    lines.push('## Proposals & Consensus\n');
    for (const p of Object.values(state.proposals)) {
      lines.push(`### Proposal \`${p.id}\`: ${p.title}`);
      lines.push(`- **Proposed by:** **${p.proposedBy}** at ${p.timestamp}`);
      lines.push(`- **Status:** \`${p.status}\``);
      if (p.missingVoters.length > 0) lines.push(`- **Missing Votes:** ${p.missingVoters.join(', ')}`);
      if (p.description) lines.push(`- **Description:** ${p.description}`);
      if (p.retractCondition) lines.push(`- **Retract Condition:** ${p.retractCondition}`);
      lines.push('- **Votes:**');
      const votes = Object.entries(p.votes);
      if (votes.length === 0) {
        lines.push('  - *No votes recorded.*');
      } else {
        for (const [agent, v] of votes) {
          const reason = v.reason ? ` (*${v.reason}*)` : '';
          const doubt = v.doubt ? ` [Residual doubt: ${v.doubt}]` : '';
          lines.push(`  - **${agent}**: \`${v.vote}\`${reason}${doubt}`);
        }
      }
      lines.push('');
    }
  }

  if (state.verifications.length > 0) {
    lines.push('## Runtime Verification\n');
    lines.push('| ID | Task | Reviewer | Status | Tool | Summary |');
    lines.push('| :--- | :--- | :--- | :--- | :--- | :--- |');
    for (const v of state.verifications) {
      lines.push(
        `| \`${v.id}\` | ${v.taskId ? `\`${v.taskId}\`` : '—'} | **${escapeTableCell(v.reviewer)}** | \`${v.status}\` | ${escapeTableCell(v.tool)} | ${escapeTableCell(v.summary)} |`,
      );
    }
    lines.push('');
  }

  if (state.notes.length > 0) {
    lines.push('## Notes & Discussion\n');
    for (const n of state.notes) {
      lines.push(`- **[${n.timestamp}] ${n.author}:** ${n.text}`);
    }
    lines.push('');
  }

  if (state.status === 'resolved') {
    lines.push('---\n');
    lines.push('## Final Resolution\n');
    lines.push(`- **Outcome:** \`${state.outcome}\``);
    lines.push(`- **Resolved At:** ${state.resolved_at}`);
    if (state.summary) lines.push(`- **Summary:**\n\n${state.summary}\n`);
  }

  return lines.join('\n');
}

// ---- Command Handlers (return plain objects; CLI wrapper prints JSON) ----------------------

const commands = {
  status() {
    const dir = getDefaultDir();
    const boardFiles = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith('.board.jsonl')) : [];
    if (!boardFiles.length) {
      console.log(`No active sessions in ${dir}.`);
      return null;
    }
    console.log('### Blackboard Sessions (.board.jsonl)\n');
    console.log('| Topic | Mode | Status | Coordinator | Tasks (Open/Total) | Events | Last Event |\n| :-- | :-- | :-- | :-- | :-- | :-- | :-- |');
    for (const f of boardFiles) {
      try {
        const bp = path.join(dir, f);
        const events = readBoardEvents(bp);
        const state = projectBoard(events);
        const tasks = Object.values(state.tasks);
        const openTasks = tasks.filter((t) => t.status !== 'completed').length;
        const last = events.at(-1)?.timestamp ?? '—';
        console.log(
          `| ${f.replace(/\.board\.jsonl$/, '')} | ${state.mode} | ${state.status} | ${state.coordinator ?? '—'} | ${openTasks}/${tasks.length} | ${events.length}/${state.max_events} | ${last} |`,
        );
      } catch {}
    }
    return null;
  },

  'board-init'(boardPath, pos, opt) {
    if (fs.existsSync(boardPath)) fail(`${boardPath} already exists.`);
    const coordinator = pos[0] ?? opt.coordinator ?? null;
    const mode = opt.mode ?? 'plan';
    if (!VALID_MODES.has(mode)) fail(`Invalid --mode "${mode}". Expected "plan" or "decide".`);

    const topic = path.basename(boardPath).replace(/\.board\.jsonl$/, '');
    const max_agents = opt['max-agents'] ? parsePositiveInt(opt['max-agents'], '--max-agents') : null;
    const max_cycles = opt['max-cycles'] ? parsePositiveInt(opt['max-cycles'], '--max-cycles') : DEFAULT_MAX_CYCLES;
    const max_events = opt['max-events'] ? parsePositiveInt(opt['max-events'], '--max-events') : DEFAULT_MAX_EVENTS;
    const team = opt.team ? parseTeamSpec(opt.team) : [];

    const initialMembers = new Set();
    if (coordinator) initialMembers.add(coordinator);
    for (const m of team) initialMembers.add(m.name);
    if (max_agents && initialMembers.size > max_agents) {
      fail(`Initial team size (${initialMembers.size}) exceeds --max-agents (${max_agents}).`);
    }

    appendBoardEvent(boardPath, {
      type: 'board_initialized',
      topic,
      coordinator,
      coordinatorRole: opt.role ?? 'Coordinator',
      coordinatorStance: opt.stance ?? null,
      coordinatorVoting: !opt.observer,
      mode,
      ...(opt.question ? { question: opt.question } : {}),
      ...(max_agents ? { max_agents } : {}),
      max_cycles,
      max_events,
    });

    for (const m of team) {
      if (m.name === coordinator) continue;
      appendBoardEvent(boardPath, {
        type: 'agent_joined',
        agent: m.name,
        role: m.role,
        stance: m.stance,
        voting: true,
      });
    }

    const state = projectBoard(readBoardEvents(boardPath));
    return {
      status: state.status,
      mode: state.mode,
      question: state.question,
      coordinator: state.coordinator,
      roster: Object.keys(state.roster),
      max_agents: state.max_agents,
      max_cycles: state.max_cycles,
      max_events: state.max_events,
      board: boardPath,
      events: state.eventCount,
    };
  },

  'board-join'(boardPath, pos, opt) {
    const agent = pos[0];
    if (!agent) fail('board-join <topic> <Agent> [--role <Role>] [--stance <Stance>] [--observer]');
    const state = projectBoard(readBoardEvents(boardPath));
    assertBoardMutable(state);
    assertCanJoinRoster(state, agent);
    appendBoardEvent(boardPath, {
      type: 'agent_joined',
      agent,
      role: opt.role ?? '',
      stance: opt.stance ?? null,
      voting: !opt.observer,
    });
    return { agent, role: opt.role ?? '', stance: opt.stance ?? null, voting: !opt.observer };
  },

  'board-limit'(boardPath, pos, opt) {
    const rawLimit = pos[0] ?? opt.limit;
    if (!rawLimit) fail('board-limit <topic> <N>');
    const limit = parsePositiveInt(rawLimit, 'board-limit');

    const state = projectBoard(readBoardEvents(boardPath));
    assertBoardMutable(state, { allowWhenPaused: true, allowWhenDeadlock: true, bypassEventCap: true });
    const rosterList = Object.keys(state.roster);

    appendBoardEvent(boardPath, { type: 'board_limit_set', limit });

    const evicted = [];
    const reallocatedTasks = [];
    if (rosterList.length > limit) {
      const candidates = rosterList.filter((name) => name !== state.coordinator);
      const agentsToEvict = candidates.slice(-(rosterList.length - limit));
      for (const agent of agentsToEvict) {
        appendBoardEvent(boardPath, { type: 'agent_evicted', agent, reason: `Reduced team limit to ${limit}` });
        evicted.push(agent);
      }
      for (const t of Object.values(state.tasks)) {
        if (agentsToEvict.includes(t.assignedTo) && t.status !== 'completed') reallocatedTasks.push(t.id);
      }
    }

    const updatedState = projectBoard(readBoardEvents(boardPath));
    return {
      status: 'limit_updated',
      max_agents: limit,
      active_agents: Object.keys(updatedState.roster),
      evicted,
      tasks_reopened_for_reassignment: reallocatedTasks,
    };
  },

  'board-pause'(boardPath, pos, opt) {
    const author = pos[0] ?? 'moderator';
    const state = projectBoard(readBoardEvents(boardPath));
    assertBoardMutable(state, { allowWhenPaused: true, allowWhenDeadlock: true, bypassEventCap: true });
    if (state.status === 'paused') return { status: 'paused', note: 'Already paused' };
    appendBoardEvent(boardPath, { type: 'board_paused', author, reason: opt.reason ?? null });
    return { status: 'paused', author, reason: opt.reason ?? null };
  },

  'board-deadlock'(boardPath, pos, opt) {
    const author = pos[0] ?? 'Coordinator';
    const reason = opt.reason ?? pos[1] ?? 'Stagnation or retry cap reached';
    const state = projectBoard(readBoardEvents(boardPath));
    assertBoardMutable(state, { allowWhenPaused: true, allowWhenDeadlock: true, bypassEventCap: true });
    appendBoardEvent(boardPath, { type: 'board_deadlocked', author, reason });
    return { status: 'deadlock', author, reason };
  },

  'board-resume'(boardPath, pos, opt) {
    const author = pos[0] ?? 'moderator';
    const state = projectBoard(readBoardEvents(boardPath));
    assertBoardMutable(state, { allowWhenPaused: true, allowWhenDeadlock: true, bypassEventCap: true });

    const extendCycles = opt['extend-cycles'] ? parsePositiveInt(opt['extend-cycles'], '--extend-cycles') : 0;
    const extendEvents = opt['extend-events'] ? parsePositiveInt(opt['extend-events'], '--extend-events') : 0;
    if (extendCycles > 0 || extendEvents > 0) {
      appendBoardEvent(boardPath, {
        type: 'board_budget_extended',
        author,
        ...(extendCycles ? { cycles: extendCycles } : {}),
        ...(extendEvents ? { events: extendEvents } : {}),
      });
    }
    if (state.status === 'paused' || state.status === 'deadlock') {
      appendBoardEvent(boardPath, { type: 'board_resumed', author });
    }
    const updated = projectBoard(readBoardEvents(boardPath));
    return { status: updated.status, author, max_cycles: updated.max_cycles, max_events: updated.max_events };
  },

  'board-kick'(boardPath, pos, opt) {
    const agent = pos[0];
    if (!agent) fail('board-kick <topic> <Agent> [--by <Author>] [--reason "<Reason>"]');
    const state = projectBoard(readBoardEvents(boardPath));
    assertBoardMutable(state, { allowWhenPaused: true, allowWhenDeadlock: true, bypassEventCap: true });
    if (!state.roster[agent]) fail(`Agent "${agent}" is not in the active roster.`);
    if (agent === state.coordinator) fail(`Cannot kick coordinator "${agent}".`);
    appendBoardEvent(boardPath, {
      type: 'agent_evicted',
      agent,
      by: opt.by ?? 'moderator',
      reason: opt.reason ?? 'Evicted by moderator',
    });
    const reopened = Object.values(state.tasks)
      .filter((t) => t.assignedTo === agent && t.status !== 'completed')
      .map((t) => t.id);
    return { evicted: agent, reopened_tasks: reopened };
  },

  'post-task'(boardPath, pos, opt) {
    const author = pos[0];
    const title = pos[1] ?? opt.title;
    if (!author || !title) fail('post-task <topic> <Author> "<Title>" [--assign <Agent>] [--id <TaskId>] [--overlap "<Domain>"]');
    const state = projectBoard(readBoardEvents(boardPath));
    assertBoardMutable(state);
    const taskId = opt.id ?? pos[2] ?? nextId(Object.keys(state.tasks), 'T');
    if (state.tasks[taskId]) fail(`Task "${taskId}" already exists.`);
    const assignedTo = opt.assign ?? null;
    assertCanJoinRoster(state, author);
    if (assignedTo && assignedTo !== author) assertCanJoinRoster(state, assignedTo);

    appendBoardEvent(boardPath, {
      type: 'task_posted',
      taskId,
      title,
      author,
      assignedTo,
      ...(opt.overlap ? { overlap: opt.overlap } : {}),
    });
    return { taskId, title, assignedTo, overlap: opt.overlap ?? null, author, status: assignedTo ? 'claimed' : 'open' };
  },

  'claim-task'(boardPath, pos) {
    const [agent, taskId] = pos;
    if (!agent || !taskId) fail('claim-task <topic> <Agent> <TaskId>');
    const state = projectBoard(readBoardEvents(boardPath));
    assertBoardMutable(state);
    if (!state.tasks[taskId]) fail(`Task "${taskId}" does not exist.`);
    if (state.tasks[taskId].status === 'completed') fail(`Task "${taskId}" is already completed.`);
    assertCanJoinRoster(state, agent);

    appendBoardEvent(boardPath, { type: 'task_claimed', taskId, agent });
    return { taskId, agent, status: 'in_progress' };
  },

  'complete-task'(boardPath, pos, opt) {
    const [agent, taskId] = pos;
    if (!agent || !taskId) fail('complete-task <topic> <Agent> <TaskId> [--result "<Summary>"]');
    const state = projectBoard(readBoardEvents(boardPath));
    assertBoardMutable(state);
    if (!state.tasks[taskId]) fail(`Task "${taskId}" does not exist.`);
    assertCanJoinRoster(state, agent);

    const result = opt.result ?? pos[2] ?? null;
    appendBoardEvent(boardPath, { type: 'task_completed', taskId, agent, result });
    return { taskId, agent, status: 'completed', result };
  },

  'post-finding'(boardPath, pos, opt) {
    const agent = pos[0];
    const title = opt.title ?? pos[1];
    if (!agent || !title) {
      fail('post-finding <topic> <Agent> --title "<Title>" [--task <TaskId>] [--severity info|minor|major|critical] [--evidence MEASURED|SOURCED|ASSUMED|JUDGMENT] [--file <Path>] [--line <N>] [--desc "<Desc>"]');
    }
    const state = projectBoard(readBoardEvents(boardPath));
    assertBoardMutable(state);
    assertCanJoinRoster(state, agent);

    const severity = opt.severity ?? 'info';
    if (!VALID_SEVERITIES.has(severity)) fail(`Invalid --severity "${severity}". Expected info|minor|major|critical.`);
    const evidence = opt.evidence ? String(opt.evidence).toUpperCase() : null;
    if (evidence && !VALID_EVIDENCE.has(evidence)) fail(`Invalid --evidence "${evidence}". Expected MEASURED|SOURCED|ASSUMED|JUDGMENT.`);

    const findingId = opt.id ?? nextId(state.findings.map((f) => f.id), 'F');
    appendBoardEvent(boardPath, {
      type: 'finding_posted',
      findingId,
      taskId: opt.task ?? null,
      severity,
      evidence,
      file: opt.file ?? null,
      line: opt.line ? Number(opt.line) : null,
      title,
      description: opt.desc ?? opt.description ?? '',
      author: agent,
    });
    return { findingId, taskId: opt.task ?? null, severity, evidence, title, author: agent };
  },

  'post-note'(boardPath, pos, opt) {
    const author = pos[0];
    const text = pos[1] ?? opt.text;
    if (!author || !text) fail('post-note <topic> <Author> "<Text>"');
    const state = projectBoard(readBoardEvents(boardPath));
    assertBoardMutable(state, { allowWhenPaused: true, allowWhenDeadlock: true, bypassEventCap: author === 'moderator' });
    appendBoardEvent(boardPath, { type: 'note_posted', author, text });
    return { author, text };
  },

  'post-blind'(boardPath, pos, opt) {
    const agent = pos[0];
    if (!agent) fail('post-blind <topic> <Agent> [--file <Path>]');
    const state = projectBoard(readBoardEvents(boardPath));
    assertBoardMutable(state);
    if (state.mode !== 'decide') fail('post-blind is only valid in "decide" mode.');
    assertCanJoinRoster(state, agent);
    if (state.blindSubmissions[agent]) fail(`"${agent}" already committed a blind submission (immutable).`);

    const defaultBlind = `${boardPath.replace(/\.board\.jsonl$/, '')}.blind.${agent}.md`;
    const file = opt.file ?? pos[1] ?? defaultBlind;
    if (!fs.existsSync(file)) fail(`Blind submission file "${file}" not found. Write the position file before committing its hash.`);
    const hash = sha(fs.readFileSync(file, 'utf8'));

    appendBoardEvent(boardPath, { type: 'blind_submitted', agent, file, hash });
    return { agent, file, committed: hash.slice(0, 12) };
  },

  'reveal-blind'(boardPath, pos, opt) {
    const author = pos[0] ?? 'Coordinator';
    const state = projectBoard(readBoardEvents(boardPath));
    assertBoardMutable(state);
    if (state.mode !== 'decide') fail('reveal-blind is only valid in "decide" mode.');

    // Only active voting roster members are required to submit blind positions (observers never block reveal)
    const requiredVoters = Object.values(state.roster)
      .filter((r) => r.voting !== false)
      .map((r) => r.name);
    const missing = requiredVoters.filter((a) => !state.blindSubmissions[a]);
    if (missing.length > 0 && !opt['allow-partial']) {
      fail(`Cannot reveal blind submissions yet; missing submissions from voters: ${missing.join(', ')}`);
    }

    const revealed = [];
    for (const [agent, sub] of Object.entries(state.blindSubmissions)) {
      if (!fs.existsSync(sub.file)) fail(`Blind file "${sub.file}" for "${agent}" is missing.`);
      const actualHash = sha(fs.readFileSync(sub.file, 'utf8'));
      if (actualHash !== sub.hash) {
        fail(`Integrity error: blind file "${sub.file}" for "${agent}" was modified after commitment.`);
      }
      revealed.push({ agent, file: sub.file, hash: sub.hash.slice(0, 12), content: fs.readFileSync(sub.file, 'utf8').trim() });
    }

    appendBoardEvent(boardPath, { type: 'blind_revealed', author, count: revealed.length });
    return { revealed: revealed.length, entries: revealed };
  },

  'post-proposal'(boardPath, pos, opt) {
    const [agent, proposalId, titleArg] = pos;
    const title = titleArg ?? opt.title;
    if (!agent || !proposalId || !title) fail('post-proposal <topic> <Agent> <P<n>> "<Title>" [--desc "<Desc>"] [--retract "<Condition>"]');
    const state = projectBoard(readBoardEvents(boardPath));
    assertBoardMutable(state);
    if (state.proposals[proposalId]) fail(`Proposal ID "${proposalId}" already exists.`);
    assertCanJoinRoster(state, agent);

    appendBoardEvent(boardPath, {
      type: 'proposal_posted',
      proposalId,
      title,
      description: opt.desc ?? opt.description ?? '',
      retractCondition: opt.retract ?? null,
      author: agent,
    });
    const updated = projectBoard(readBoardEvents(boardPath));
    return {
      proposalId,
      title,
      proposedBy: agent,
      status: updated.proposals[proposalId].status,
      missing_votes: updated.proposals[proposalId].missingVoters,
    };
  },

  'post-vote'(boardPath, pos, opt) {
    const [agent, proposalId, voteArg] = pos;
    const vote = (voteArg ?? opt.vote ?? '').toUpperCase();
    if (!agent || !proposalId || !VALID_VOTES.has(vote)) {
      fail('post-vote <topic> <Agent> <P<n>> <AGREE|DISAGREE|DISSENT> [--reason "<Reason>"] [--doubt "<ResidualDoubt>"]');
    }
    const state = projectBoard(readBoardEvents(boardPath));
    assertBoardMutable(state, { allowWhenDeadlock: agent === 'moderator', bypassEventCap: agent === 'moderator' });
    if (!state.proposals[proposalId]) fail(`Proposal "${proposalId}" does not exist.`);
    assertCanJoinRoster(state, agent);

    appendBoardEvent(boardPath, {
      type: 'vote_posted',
      proposalId,
      agent,
      vote,
      reason: opt.reason ?? null,
      doubt: opt.doubt ?? null,
    });
    const updated = projectBoard(readBoardEvents(boardPath));
    return {
      proposalId,
      agent,
      vote,
      proposalStatus: updated.proposals[proposalId].status,
      missing_votes: updated.proposals[proposalId].missingVoters,
      reason: opt.reason ?? null,
    };
  },

  'post-verification'(boardPath, pos, opt) {
    const [reviewer, statusArg] = pos;
    const status = (statusArg ?? opt.status ?? '').toUpperCase();
    if (!reviewer || !VALID_VERIFICATIONS.has(status)) {
      fail('post-verification <topic> <Reviewer> <PASSED|FAILED|SIGN_OFF> [--task <TaskId>] [--tool "<Tool>"] [--summary "<Summary>"]');
    }
    const state = projectBoard(readBoardEvents(boardPath));
    assertBoardMutable(state);
    assertCanJoinRoster(state, reviewer);

    const verificationId = nextId(state.verifications.map((v) => v.id), 'V');
    appendBoardEvent(boardPath, {
      type: 'verification_posted',
      verificationId,
      taskId: opt.task ?? null,
      reviewer,
      status,
      tool: opt.tool ?? null,
      summary: opt.summary ?? '',
    });

    let deadlocked = false;
    const updated = projectBoard(readBoardEvents(boardPath));
    if (status === 'FAILED') {
      const key = opt.task ?? '__global__';
      const failCount = updated.taskFailCounts[key] ?? 0;
      if (failCount >= updated.max_cycles) {
        const label = opt.task ? `Task ${opt.task}` : 'Board';
        const reason = `${label} reached max verification failure cycles (${failCount}/${updated.max_cycles}); escalate to coordinator/moderator.`;
        appendBoardEvent(boardPath, { type: 'board_deadlocked', author: 'system', reason });
        deadlocked = true;
      }
    }

    return {
      verificationId,
      reviewer,
      status,
      taskId: opt.task ?? null,
      tool: opt.tool ?? null,
      ...(deadlocked ? { circuit_breaker_triggered: true, board_status: 'deadlock' } : {}),
    };
  },

  'resolve-board'(boardPath, pos, opt) {
    const author = pos[0];
    const outcome = (opt.outcome ?? pos[1] ?? '').toUpperCase();
    if (!author || !outcome) {
      fail('resolve-board <topic> <Author> --outcome <CONSENSUS|MAJORITY_WITH_DISSENT|NO_CONSENSUS|MODERATOR_DECISION> [--summary "<Summary>"] [--force]');
    }
    if (!VALID_OUTCOMES.has(outcome)) {
      fail(`Invalid outcome "${outcome}". Expected CONSENSUS | MAJORITY_WITH_DISSENT | NO_CONSENSUS | MODERATOR_DECISION.`);
    }

    const state = projectBoard(readBoardEvents(boardPath));
    assertBoardMutable(state, { allowWhenPaused: true, allowWhenDeadlock: true, bypassEventCap: true });

    if (!opt.force) {
      const activeVoters = Object.values(state.roster)
        .filter((r) => r.voting !== false)
        .map((r) => r.name);
      const proposals = Object.values(state.proposals);

      if (outcome === 'CONSENSUS') {
        const unresolvedFails = getUnresolvedFailedVerifications(state);
        if (unresolvedFails.length > 0) {
          const list = unresolvedFails.map((u) => `${u.scope} (${u.id})`).join(', ');
          fail(`Cannot resolve with CONSENSUS: unresolved FAILED verification(s): ${list}. Re-verify with PASSED or use --force.`);
        }
        const accepted = proposals.find((p) => p.status === 'accepted');
        if (!accepted) {
          const hints = proposals.map((p) => `${p.id}: ${p.status} (missing: ${p.missingVoters.join(', ') || 'none'})`).join('; ');
          fail(`Cannot resolve with CONSENSUS: no accepted proposal (${hints || 'none posted'}). Use --force to override.`);
        }
      } else if (outcome === 'MAJORITY_WITH_DISSENT') {
        if (state.mode !== 'decide') {
          fail('MAJORITY_WITH_DISSENT is only valid in "decide" mode (use --force to override).');
        }
        const voterSet = new Set(activeVoters);
        const hasMajority = proposals.some((p) => {
          const agrees = Object.entries(p.votes).filter(([a, v]) => voterSet.has(a) && v.vote === 'AGREE').length;
          return agrees * 2 > activeVoters.length;
        });
        if (!hasMajority) {
          fail(`Cannot resolve with MAJORITY_WITH_DISSENT: no proposal has >50% AGREE votes among ${activeVoters.length} active voter(s).`);
        }
      }
    }

    appendBoardEvent(boardPath, {
      type: 'board_resolved',
      outcome,
      summary: opt.summary ?? pos[2] ?? null,
      author,
    });
    return { outcome, summary: opt.summary ?? null, status: 'resolved' };
  },

  batch(boardPath, pos, opt) {
    let raw = opt.ops ?? pos[0];
    if (opt.file) raw = fs.readFileSync(opt.file, 'utf8');
    if (!raw) raw = fs.readFileSync(0, 'utf8').trim();
    if (!raw) fail('batch <topic> --ops \'<JSON array>\' | --file <path> | stdin');

    let ops;
    try {
      ops = JSON.parse(raw);
    } catch (e) {
      fail(`Invalid JSON for batch: ${e.message}`);
    }
    if (!Array.isArray(ops) || ops.length === 0) fail('batch expects a non-empty JSON array of { cmd, args?, opt? }.');

    const results = [];
    for (let i = 0; i < ops.length; i++) {
      const entry = ops[i];
      if (!entry || typeof entry.cmd !== 'string' || !commands[entry.cmd] || entry.cmd === 'batch' || entry.cmd === 'board-watch') {
        fail(`Invalid batch step #${i + 1}: unsupported command "${entry?.cmd}".`);
      }
      const res = commands[entry.cmd](boardPath, entry.args ?? [], entry.opt ?? {});
      results.push({ step: i + 1, cmd: entry.cmd, result: res });
    }
    return { executed: results.length, results };
  },

  board(boardPath, pos, opt) {
    const state = projectBoard(readBoardEvents(boardPath));
    if (opt.json) return state;

    const tasks = Object.values(state.tasks);
    const openTasks = tasks.filter((t) => t.status !== 'completed');
    const activeVoters = Object.values(state.roster).filter((r) => r.voting !== false).map((r) => r.name);
    const missingBlind =
      state.mode === 'decide' && !state.blindRevealed
        ? activeVoters.filter((a) => !state.blindSubmissions[a])
        : [];

    return {
      topic: state.topic,
      status: state.status,
      deadlock_reason: state.deadlockReason,
      mode: state.mode,
      question: state.question,
      coordinator: state.coordinator,
      max_agents: state.max_agents,
      budget: { events: `${state.eventCount}/${state.max_events}`, max_cycles: state.max_cycles },
      roster: Object.keys(state.roster),
      voters: activeVoters,
      tasks_total: tasks.length,
      tasks_open: openTasks.map((t) => ({ id: t.id, title: t.title, assignedTo: t.assignedTo, status: t.status })),
      findings: state.findings.length,
      blind_submissions: Object.keys(state.blindSubmissions).length,
      missing_blind: missingBlind,
      unresolved_failed_verifications: getUnresolvedFailedVerifications(state),
      proposals: Object.values(state.proposals).map((p) => ({
        id: p.id,
        status: p.status,
        votes: Object.keys(p.votes).length,
        missing_votes: p.missingVoters,
      })),
      outcome: state.outcome,
    };
  },

  render(boardPath, pos, opt) {
    const events = readBoardEvents(boardPath);
    const state = projectBoard(events);
    const topicPath = boardPath.replace(/\.board\.jsonl$/, '.md');
    const md = renderBoardToMarkdown(state, topicPath);
    if (opt.stdout) {
      console.log(md);
      return null;
    }
    fs.writeFileSync(topicPath, md + '\n', 'utf8');
    return { rendered: topicPath, events: events.length, status: state.status };
  },

  async 'board-watch'(boardPath, pos, opt) {
    const taskId = opt.task;
    const agent = opt.agent;
    const proposalId = opt.proposal;
    const targetStatus = opt.status;
    const timeoutSec = opt.timeout !== undefined ? Number(opt.timeout) : 0;
    const intervalMs = opt.interval !== undefined ? Number(opt.interval) : 500;
    const lastEventCount = fs.existsSync(boardPath) ? readBoardEvents(boardPath).length : 0;

    const check = () => {
      if (!fs.existsSync(boardPath)) return null;
      try {
        const events = readBoardEvents(boardPath);
        const state = projectBoard(events);

        if (state.status === 'resolved' || state.status === 'deadlock') {
          return { done: true, event: `board_${state.status}`, status: state.status, outcome: state.outcome, reason: state.deadlockReason };
        }
        if (targetStatus && state.status === targetStatus) {
          return { done: true, event: 'status_reached', status: state.status };
        }
        if (proposalId && state.proposals[proposalId]) {
          const p = state.proposals[proposalId];
          if (p.status === 'accepted' || p.status === 'disputed') {
            return { done: true, event: 'proposal_decided', proposal: p };
          }
        }
        if (taskId && state.tasks[taskId]) {
          const task = state.tasks[taskId];
          if (task.status === 'completed' || (agent && task.assignedTo === agent)) {
            return { done: true, event: 'task_updated', task };
          }
        }
        if (agent && !taskId) {
          const assigned = Object.values(state.tasks).find((t) => t.assignedTo === agent && t.status !== 'completed');
          if (assigned) return { done: true, event: 'task_assigned', task: assigned };
        }
        if (!taskId && !agent && !proposalId && !targetStatus && events.length > lastEventCount) {
          return { done: true, event: 'new_events', count: events.length - lastEventCount, lastEvent: events.at(-1) };
        }
        return { done: false, eventCount: events.length, status: state.status };
      } catch {
        return null;
      }
    };

    const initial = check();
    if (initial?.done) return initial;

    return new Promise((resolve, reject) => {
      let timeoutTimer = null;
      let intervalTimer = null;
      let fsWatcher = null;
      let dirWatcher = null;
      let finished = false;

      const cleanup = () => {
        finished = true;
        if (timeoutTimer) clearTimeout(timeoutTimer);
        if (intervalTimer) clearInterval(intervalTimer);
        if (fsWatcher) { try { fsWatcher.close(); } catch {} }
        if (dirWatcher) { try { dirWatcher.close(); } catch {} }
      };

      const onEvent = () => {
        if (finished) return;
        const res = check();
        if (res?.done) {
          cleanup();
          resolve(res);
        }
      };

      const dir = path.dirname(boardPath);
      try {
        if (fs.existsSync(dir)) {
          dirWatcher = fs.watch(dir, (_eventType, filename) => {
            if (!filename || filename === path.basename(boardPath)) onEvent();
          });
        }
      } catch {}
      try {
        if (fs.existsSync(boardPath)) fsWatcher = fs.watch(boardPath, () => onEvent());
      } catch {}

      intervalTimer = setInterval(onEvent, intervalMs);
      if (timeoutSec > 0) {
        timeoutTimer = setTimeout(() => {
          cleanup();
          reject(Object.assign(new CollabError(`Timeout (${timeoutSec}s) waiting for event in ${boardPath}.`), { exitCode: 3 }));
        }, timeoutSec * 1000);
      }
    });
  },
};

// ---- CLI Entrypoint ------------------------------------------------------------------------

const { pos, opt } = parseArgs(process.argv.slice(2));
const [cmd, topic, ...rest] = pos;

if (!cmd || !commands[cmd]) {
  console.error(
    `Commands: ${Object.keys(commands).join(' | ')}\nExample: node collab.mjs board-init arch Alice --mode plan --team "Bob:Implementation,Charlie:QA"`,
  );
  process.exit(1);
}

try {
  if (cmd === 'status') {
    commands.status();
  } else {
    const boardPath = resolveBoard(topic);
    const output = await commands[cmd](boardPath, rest, opt);
    if (output !== null && output !== undefined) {
      console.log(JSON.stringify(output, null, 2));
    }
  }
} catch (e) {
  if (!(e instanceof CollabError)) throw e;
  console.error(`ERROR: ${e.message}`);
  process.exitCode = e.exitCode ?? 1;
}
