import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const COLLAB_PATH = path.resolve(import.meta.dirname, 'collab.mjs');

function runCollab(dir, args) {
  const stdout = execFileSync(process.execPath, [COLLAB_PATH, ...args], {
    env: { ...process.env, COLLAB_DIR: dir },
    encoding: 'utf8',
  });
  return stdout.trim();
}

function runCollabFail(dir, args) {
  assert.throws(() => {
    execFileSync(process.execPath, [COLLAB_PATH, ...args], {
      env: { ...process.env, COLLAB_DIR: dir },
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  });
}

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'collab-v2-test-'));
}

test('one-shot --team init and Single-Writer batch full plan lifecycle', () => {
  const dir = makeTempDir();
  try {
    const init = JSON.parse(
      runCollab(dir, [
        'board-init',
        'perf',
        'Alice',
        '--mode',
        'plan',
        '--team',
        'Bob:Implementation,Charlie:QA',
        '--max-agents',
        '3',
        '--question',
        'Zero-GC hot path',
      ]),
    );
    assert.deepEqual(init.roster.sort(), ['Alice', 'Bob', 'Charlie']);

    // Max agents enforced
    runCollabFail(dir, ['board-join', 'perf', 'Dave', '--role', 'Extra']);

    const ops = [
      { cmd: 'post-task', args: ['Alice', 'Fix Matrix4 | multiply'], opt: { assign: 'Bob', overlap: 'Matrix4 <-> Vector3' } },
      { cmd: 'claim-task', args: ['Bob', 'T1'] },
      { cmd: 'complete-task', args: ['Bob', 'T1'], opt: { result: 'Zero allocations' } },
      { cmd: 'post-finding', args: ['Bob'], opt: { task: 'T1', severity: 'info', evidence: 'MEASURED', title: 'Heap flat' } },
      { cmd: 'post-verification', args: ['Charlie', 'PASSED'], opt: { task: 'T1', tool: 'vitest', summary: 'All green' } },
      { cmd: 'post-proposal', args: ['Alice', 'P1', 'Accept refactor'] },
      { cmd: 'post-vote', args: ['Bob', 'P1', 'AGREE'], opt: { reason: 'Clean' } },
      { cmd: 'post-vote', args: ['Charlie', 'P1', 'AGREE'], opt: { reason: 'Verified' } },
      { cmd: 'post-verification', args: ['Charlie', 'SIGN_OFF'], opt: { summary: 'Ready for closure' } },
      { cmd: 'resolve-board', args: ['Alice'], opt: { outcome: 'CONSENSUS', summary: 'Done' } },
      { cmd: 'render', args: [] },
    ];
    const batch = JSON.parse(runCollab(dir, ['batch', 'perf', '--ops', JSON.stringify(ops)]));
    assert.equal(batch.executed, ops.length);

    // Further mutations blocked after resolution
    runCollabFail(dir, ['post-note', 'perf', 'Alice', 'Late note']);

    const md = fs.readFileSync(path.join(dir, 'perf.md'), 'utf8');
    assert.match(md, /Fix Matrix4 \\\| multiply/);
    assert.match(md, /SIGN_OFF/);
    assert.match(md, /Final Resolution/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('observer coordinator does not block reveal-blind or CONSENSUS', () => {
  const dir = makeTempDir();
  try {
    runCollab(dir, [
      'board-init',
      'obs',
      'Alice',
      '--mode',
      'decide',
      '--observer',
      '--team',
      'Bob:Systems:Simple,Charlie:Perf:Fast,Dave:QA:Safe',
    ]);

    fs.writeFileSync(path.join(dir, 'obs.blind.Bob.md'), 'Option A [SOURCED]');
    fs.writeFileSync(path.join(dir, 'obs.blind.Charlie.md'), 'Option A [MEASURED]');
    fs.writeFileSync(path.join(dir, 'obs.blind.Dave.md'), 'Option A [JUDGMENT]');

    runCollab(dir, ['post-blind', 'obs', 'Bob']);
    runCollab(dir, ['post-blind', 'obs', 'Charlie']);
    runCollab(dir, ['post-blind', 'obs', 'Dave']);

    // Alice (observer) did NOT submit blind file, yet reveal succeeds!
    const revealed = JSON.parse(runCollab(dir, ['reveal-blind', 'obs', 'Alice']));
    assert.equal(revealed.revealed, 3);

    // Alice (observer) posts proposal; does not self-vote; 3 voters reach accepted consensus
    const p1 = JSON.parse(runCollab(dir, ['post-proposal', 'obs', 'Alice', 'P1', 'Adopt Option A']));
    assert.deepEqual(p1.missing_votes.sort(), ['Bob', 'Charlie', 'Dave']);

    runCollab(dir, ['post-vote', 'obs', 'Bob', 'P1', 'AGREE']);
    runCollab(dir, ['post-vote', 'obs', 'Charlie', 'P1', 'AGREE']);
    const last = JSON.parse(runCollab(dir, ['post-vote', 'obs', 'Dave', 'P1', 'AGREE']));
    assert.equal(last.proposalStatus, 'accepted');
    assert.deepEqual(last.missing_votes, []);

    const res = JSON.parse(runCollab(dir, ['resolve-board', 'obs', 'Alice', '--outcome', 'CONSENSUS']));
    assert.equal(res.status, 'resolved');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('verification gate blocks CONSENSUS on unresolved FAILED and max-cycles triggers deadlock', () => {
  const dir = makeTempDir();
  try {
    runCollab(dir, ['board-init', 'qa', 'Alice', '--mode', 'plan', '--team', 'Bob:Dev,Charlie:QA', '--max-cycles', '2']);
    runCollab(dir, ['post-task', 'qa', 'Alice', 'Shader fix', '--assign', 'Bob']);
    runCollab(dir, ['post-proposal', 'qa', 'Alice', 'P1', 'Ship shader fix']);
    runCollab(dir, ['post-vote', 'qa', 'Bob', 'P1', 'AGREE']);
    runCollab(dir, ['post-vote', 'qa', 'Charlie', 'P1', 'AGREE']);

    // First FAILED blocks CONSENSUS even though proposal is accepted
    const f1 = JSON.parse(runCollab(dir, ['post-verification', 'qa', 'Charlie', 'FAILED', '--task', 'T1', '--tool', 'browser', '--summary', 'Shader error']));
    assert.equal(f1.circuit_breaker_triggered, undefined);
    runCollabFail(dir, ['resolve-board', 'qa', 'Alice', '--outcome', 'CONSENSUS']);

    // Second FAILED hits max-cycles (2/2) -> automatic deadlock!
    const f2 = JSON.parse(runCollab(dir, ['post-verification', 'qa', 'Charlie', 'FAILED', '--task', 'T1', '--tool', 'browser', '--summary', 'Still broken']));
    assert.equal(f2.circuit_breaker_triggered, true);
    assert.equal(f2.board_status, 'deadlock');

    // Worker writes blocked while in deadlock
    runCollabFail(dir, ['post-task', 'qa', 'Alice', 'More work']);

    // Moderator resumes with extended cycles, QA verifies PASSED, now CONSENSUS succeeds
    const resumed = JSON.parse(runCollab(dir, ['board-resume', 'qa', 'moderator', '--extend-cycles', '1']));
    assert.equal(resumed.status, 'active');
    assert.equal(resumed.max_cycles, 3);

    runCollab(dir, ['post-verification', 'qa', 'Charlie', 'PASSED', '--task', 'T1', '--tool', 'browser', '--summary', 'Clean 60fps']);
    const resolved = JSON.parse(runCollab(dir, ['resolve-board', 'qa', 'Alice', '--outcome', 'CONSENSUS']));
    assert.equal(resolved.status, 'resolved');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('event budget circuit breaker blocks runaway boards until extended or resolved', () => {
  const dir = makeTempDir();
  try {
    runCollab(dir, ['board-init', 'cap-ev', 'Alice', '--max-events', '3']);
    runCollab(dir, ['post-note', 'cap-ev', 'Alice', 'Event 2']);
    runCollab(dir, ['post-note', 'cap-ev', 'Alice', 'Event 3']);

    // Event 4 blocked by budget
    runCollabFail(dir, ['post-note', 'cap-ev', 'Alice', 'Event 4 runaway']);

    // Moderator extends event budget -> allowed again
    runCollab(dir, ['board-resume', 'cap-ev', 'moderator', '--extend-events', '5']);
    const n4 = JSON.parse(runCollab(dir, ['post-note', 'cap-ev', 'Alice', 'Event after extension']));
    assert.equal(n4.author, 'Alice');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('task assignment registers worker in roster and prevents premature 1-vote consensus', () => {
  const dir = makeTempDir();
  try {
    runCollab(dir, ['board-init', 'implicit', 'Alice', '--mode', 'plan', '--max-agents', '2']);
    runCollab(dir, ['post-task', 'implicit', 'Alice', 'Task for Bob', '--assign', 'Bob']);
    runCollabFail(dir, ['post-task', 'implicit', 'Alice', 'Task for Charlie', '--assign', 'Charlie']);

    runCollab(dir, ['post-proposal', 'implicit', 'Alice', 'P1', 'Ship it']);
    const summary = JSON.parse(runCollab(dir, ['board', 'implicit']));
    assert.deepEqual(summary.roster.sort(), ['Alice', 'Bob']);
    assert.equal(summary.proposals[0].status, 'open');
    assert.deepEqual(summary.proposals[0].missing_votes, ['Bob']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('evicted agent votes are ignored and incomplete tasks are reopened', () => {
  const dir = makeTempDir();
  try {
    runCollab(dir, ['board-init', 'evict', 'Alice', '--mode', 'plan', '--team', 'Bob,Charlie']);
    runCollab(dir, ['post-task', 'evict', 'Alice', 'Work', '--assign', 'Charlie']);
    runCollab(dir, ['post-proposal', 'evict', 'Alice', 'P1', 'Plan']);
    runCollab(dir, ['post-vote', 'evict', 'Charlie', 'P1', 'DISAGREE', '--reason', 'Blocked']);

    const kick = JSON.parse(runCollab(dir, ['board-kick', 'evict', 'Charlie']));
    assert.deepEqual(kick.reopened_tasks, ['T1']);

    const vote = JSON.parse(runCollab(dir, ['post-vote', 'evict', 'Bob', 'P1', 'AGREE']));
    assert.equal(vote.proposalStatus, 'accepted');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('pause/resume blocks worker mutations while preserving moderator resume', () => {
  const dir = makeTempDir();
  try {
    runCollab(dir, ['board-init', 'pause', 'Alice', '--team', 'Bob']);
    runCollab(dir, ['board-pause', 'pause', 'moderator', '--reason', 'Reviewing scope']);

    runCollabFail(dir, ['post-task', 'pause', 'Alice', 'Should fail while paused']);
    runCollab(dir, ['board-resume', 'pause', 'moderator']);
    const t1 = JSON.parse(runCollab(dir, ['post-task', 'pause', 'Alice', 'Resumed task']));
    assert.equal(t1.taskId, 'T1');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('decide mode tamper detection, majority-with-dissent, and 2-voter tie rejection', () => {
  const dir = makeTempDir();
  try {
    runCollab(dir, ['board-init', 'arch', 'Alice', '--mode', 'decide', '--team', 'Bob:Dev:RPC,Charlie:QA:REST', '--question', 'REST vs RPC?']);

    fs.writeFileSync(path.join(dir, 'arch.blind.Alice.md'), 'Position: RPC [MEASURED]');
    fs.writeFileSync(path.join(dir, 'arch.blind.Bob.md'), 'Position: RPC [SOURCED]');
    fs.writeFileSync(path.join(dir, 'arch.blind.Charlie.md'), 'Position: REST [JUDGMENT]');

    runCollab(dir, ['post-blind', 'arch', 'Alice']);
    runCollab(dir, ['post-blind', 'arch', 'Bob']);
    runCollab(dir, ['post-blind', 'arch', 'Charlie']);

    // Tamper check
    fs.writeFileSync(path.join(dir, 'arch.blind.Bob.md'), 'Edited after commit!');
    runCollabFail(dir, ['reveal-blind', 'arch', 'Alice']);

    // Restore and reveal
    fs.writeFileSync(path.join(dir, 'arch.blind.Bob.md'), 'Position: RPC [SOURCED]');
    const revealed = JSON.parse(runCollab(dir, ['reveal-blind', 'arch', 'Alice']));
    assert.equal(revealed.revealed, 3);

    runCollab(dir, ['post-proposal', 'arch', 'Alice', 'P1', 'Adopt typed RPC']);
    runCollab(dir, ['post-vote', 'arch', 'Bob', 'P1', 'AGREE', '--reason', 'Low overhead']);
    runCollab(dir, ['post-vote', 'arch', 'Charlie', 'P1', 'DISSENT', '--reason', 'Prefers HTTP caching']);

    // CONSENSUS fails, MAJORITY_WITH_DISSENT succeeds (2/3)
    runCollabFail(dir, ['resolve-board', 'arch', 'Alice', '--outcome', 'CONSENSUS']);
    const res = JSON.parse(runCollab(dir, ['resolve-board', 'arch', 'moderator', '--outcome', 'MAJORITY_WITH_DISSENT', '--summary', 'Adopted typed RPC']));
    assert.equal(res.outcome, 'MAJORITY_WITH_DISSENT');

    // 2-voter 1:1 tie rejects MAJORITY_WITH_DISSENT
    runCollab(dir, ['board-init', 'tie', 'Alice', '--mode', 'decide', '--team', 'Bob']);
    runCollab(dir, ['post-proposal', 'tie', 'Alice', 'P1', 'Option A']);
    runCollab(dir, ['post-vote', 'tie', 'Bob', 'P1', 'DISSENT', '--reason', 'Prefer B']);
    runCollabFail(dir, ['resolve-board', 'tie', 'moderator', '--outcome', 'MAJORITY_WITH_DISSENT']);
    const noCon = JSON.parse(runCollab(dir, ['resolve-board', 'tie', 'moderator', '--outcome', 'NO_CONSENSUS']));
    assert.equal(noCon.outcome, 'NO_CONSENSUS');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('solo plan mode requires moderator AGREE before CONSENSUS', () => {
  const dir = makeTempDir();
  try {
    runCollab(dir, ['board-init', 'solo', 'Alice', '--mode', 'plan']);
    const prop = JSON.parse(runCollab(dir, ['post-proposal', 'solo', 'Alice', 'P1', 'Solo plan']));
    assert.equal(prop.status, 'awaiting_moderator');
    assert.deepEqual(prop.missing_votes, ['moderator']);
    runCollabFail(dir, ['resolve-board', 'solo', 'Alice', '--outcome', 'CONSENSUS']);

    const modVote = JSON.parse(runCollab(dir, ['post-vote', 'solo', 'moderator', 'P1', 'AGREE']));
    assert.equal(modVote.proposalStatus, 'accepted');
    const resolved = JSON.parse(runCollab(dir, ['resolve-board', 'solo', 'Alice', '--outcome', 'CONSENSUS']));
    assert.equal(resolved.status, 'resolved');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('enforces 4096-byte POSIX atomic event cap', () => {
  const dir = makeTempDir();
  try {
    runCollab(dir, ['board-init', 'cap', 'Alice']);
    runCollabFail(dir, ['post-note', 'cap', 'Alice', 'x'.repeat(4200)]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
