/**
 * An owner-shaped copy of AIB's agent-work state, for the work store tests (design agent-work-lifecycle S5). The shape and the sizes
 * are taken from the owner's real folder on 2026-12-09 (read-only copies, looked at once): swarm-helpers.json 1.1 MB with 602
 * entries (577 subagents of which 541 landed, 25 helpers of which 12 listed leads), swarm-handoffs.json 41, landed-memo.json 87,
 * and what the later slices add: leads with jobs[] and Undo facts, a landing journal, held messages, chat-picks.json.
 * Only temp folders are written; nothing here reads the real state folder.
 */
import { pathOf } from '../../app/server/state/paths.ts';

type Json = Record<string, any>;

export interface Counts {
  total: number;
  subagents: number;
  helpers: number;
  leads: number;
  withJobs: number;
  jobsInList: number;
  withUndo: number;
  landings: number;
  heldMessages: number;
  handoffs: number;
  picks: number;
  memo: number;
  /** Entries whose copy is still on disk (never move to the history). */
  copiesOnDisk: number;
}

const DAY = 86400;
const sha = (n: number) => (n.toString(16).padStart(8, '0') + 'abcdef0123456789abcdef0123456789abcdef01').slice(0, 40);
const text = (n: number, seed: string) => (seed + ' ').repeat(Math.ceil(n / (seed.length + 1))).slice(0, n);

export function makeOwnerShapedState(dir: string, now = Date.now() / 1000): { counts: Counts; ids: { leads: string[]; moved: string; undone: string; journal: string; held: string } } {
  Deno.mkdirSync(dir, { recursive: true });
  const folder = pathOf(dir, 'project');
  const copies = pathOf(dir, 'copies');
  Deno.mkdirSync(copies, { recursive: true });
  const helpers: Record<string, Json> = {};
  const counts: Counts = { total: 0, subagents: 0, helpers: 0, leads: 0, withJobs: 0, jobsInList: 0, withUndo: 0, landings: 0, heldMessages: 0, handoffs: 0, picks: 0, memo: 0, copiesOnDisk: 0 };
  const picks: Record<string, Json> = {};
  const recovery: Json[] = [];
  const pool: Record<string, Json> = {};
  const brief = (goal: string): Json => ({ goal, owns: ['a/**'], avoid: [], done_when: 'done', reply_with: 'one line', test_cmd: 'none', read_only: false, context_files: [] });
  const add = (h: Json) => {
    helpers[h.id] = h;
    counts.total++;
    if (h.kind === 'subagent') counts.subagents++;
    else counts.helpers++;
    if (h.listed) counts.leads++;
    if (h.jobs?.length) { counts.withJobs++; counts.jobsInList += h.jobs.length; }
    if (h.merge?.undo || h.jobs?.some((j: Json) => j.merge?.undo)) counts.withUndo++;
    if (h.landing) counts.landings++;
    counts.heldMessages += h.waitingMessages?.length ?? 0;
  };
  const merge = (n: number, undo: boolean, at: number): Json => ({
    tipBefore: sha(n), landed: sha(n + 1), commits: 2, at, branchTip: sha(n + 2),
    undo: undo ? { revert: sha(n + 3), at: at + 60 } : null, again: null,
  });
  const helper = (i: number, extra: Json): Json => ({
    id: `h_${i.toString(16).padStart(8, '0')}`,
    title: `Helper ${i}`,
    project: folder,
    parent: { live: 'c533d888fad641608dbfdb228368a8eb', lasting: 'claude:a16e40ca-fbee-46c2-9e61-388e4b23cb4e' },
    chat: { live: `live${i}`, lasting: `claude:5f0e${i.toString(16).padStart(4, '0')}-0000-4000-8000-000000000000`, provider: 'claude', model: '', mode: 'acceptEdits' },
    brief: brief(text(9000 + i * 300, `Lead ${i} brief: research, design, build the thing carefully.`)),
    picked_by: 'main agent', rule: '', why: '',
    worktree: { path: pathOf(copies, `helper-${i}`), branch: `studio/helper-${i}`, base: 'main', start: sha(i), landOn: 'main' },
    landing: null, state: 'merged', reason: '', createdAt: now - 20 * DAY + i, turnEndedAt: '', cursor: 3,
    reports: [{ n: 1, at: now - 19 * DAY, text: text(900, 'First job done, files a b c.'), delivered: true, how: 'steer' }],
    merge: null, notes: [{ at: now - 19 * DAY, kind: 'report', text: text(300, 'note'), actions: [], delivered: true }],
    ...extra,
  });
  // 12 listed leads: 2-3 jobs each with Undo facts, one with a landing in the journal, one with held messages
  const leads: string[] = [];
  let landingLead = '', heldLead = '', undoLead = '';
  for (let i = 1; i <= 12; i++) {
    const jobs = i <= 6 ? Array.from({ length: i % 3 + 1 }, (_, j) => ({ n: j + 1, merge: merge(i * 100 + j * 4, j === 0, now - (20 - j) * DAY), start: sha(i * 100 + j) })) : undefined;
    const lead = helper(i, {
      listed: true, byUser: true, listedAt: now - 20 * DAY + i,
      state: i === 7 ? 'working' : 'done', merge: i === 7 ? null : merge(i * 100 + 50, i === 1, now - 18 * DAY),
      ...(jobs ? { jobs } : {}),
    });
    if (i === 8) { lead.landing = { what: 'merge', by: 'tool', queuedAt: now - 60, tries: 1, lastRefusal: '', waitsFor: '', stage: 'moved', lockId: 'l1', stashSha: '', stashName: '', stashFolder: '', landed: sha(8000), tipBefore: sha(7999), toldTries: false, toldWait: false, job: 2 }; landingLead = lead.id; }
    if (i === 9) { lead.waitingMessages = [{ text: 'next job: do the thing', at: now - 30 }, { text: 'and the other thing', at: now - 20 }]; heldLead = lead.id; }
    if (i === 1) undoLead = lead.id;
    add(lead);
    leads.push(lead.id);
    picks[`claude:${lead.chat.lasting.slice(7)}`] = { model: i % 2 ? 'opus' : 'sonnet', mode: 'plan', effort: 'high', at: now - i * 100 };
    counts.picks++;
    recovery.push({ provider: 'claude', sessionId: lead.chat.lasting.slice(7), cwd: lead.worktree.path, projectRoot: folder, title: lead.title, openedAt: now - 20 * DAY, lastSeen: now - 100 });
  }
  // 13 more helpers: finished and cleaned, discarded, failed, waiting with an undelivered note
  for (let i = 13; i <= 25; i++) {
    const kind = i <= 17 ? 'cleaned' : i <= 20 ? 'discarded' : i <= 23 ? 'failed' : i === 24 ? 'waiting' : 'done';
    add(helper(i, {
      state: kind === 'cleaned' ? 'merged' : kind, ...(kind === 'cleaned' ? { cleanedAt: now - 10 * DAY, merge: merge(i * 100, false, now - 12 * DAY) } : {}),
      ...(kind === 'waiting' ? { notes: [{ at: now - 5, kind: 'needs-you', text: 'Which database?', actions: ['a', 'b'], delivered: false }] } : {}),
      brief: brief(text(4000, 'A short helper job.')),
    }));
  }
  // 577 subagents: 541 landed (6 with a copy still on disk, 5 with Undo facts, 60 days of history), 40 discarded... (36 + 4 in the
  // owner's data are helpers), 17 failed, 1 stopped, 2 done
  let moved = '', undone = '', kept = 0;
  const sub = (i: number, state: string, extra: Json = {}): Json => {
    const id = `sa_${(0x35374f000 + i).toString(16)}`;
    const path = pathOf(copies, `sub-${i}`);
    const live = extra.onDisk;
    if (live) { Deno.mkdirSync(path, { recursive: true }); counts.copiesOnDisk++; }
    delete extra.onDisk;
    if (state !== 'merged' && state !== 'discarded') pool[id] = { id, state: state === 'done' ? 'done' : 'stopped', path };
    return {
      id, kind: 'subagent',
      sub: { record: id, agentType: 'general-purpose', folder, userHook: false, turn: '2026-11-17T03:19:07Z', agentId: `a${i.toString(16).padStart(16, '0')}`, files: i % 7, ...(i % 5 === 0 ? { empty: true } : {}) },
      title: `Subagent ${i}: ${text(60, 'small fix')}`, project: folder,
      parent: { live: 'c533d888fad641608dbfdb228368a8eb', lasting: 'claude:a16e40ca-fbee-46c2-9e61-388e4b23cb4e' },
      chat: { live: '', lasting: '', provider: 'claude', model: '', mode: '' },
      brief: brief(''), picked_by: 'main agent', rule: '', why: '',
      worktree: { path, branch: `studio/sub-${i}`, base: 'main', start: sha(i), landOn: 'main' },
      landing: null, state, reason: '', createdAt: now - (60 - i / 10) * DAY, turnEndedAt: '', cursor: 0, reports: [],
      merge: state === 'merged' ? merge(i * 10, false, now - (59 - i / 10) * DAY) : null,
      notes: [{ at: now - 3 * DAY, kind: 'swarm-merge', text: text(380, 'Still waiting for this chat to pause to land it.'), actions: [], delivered: true }],
      ...extra,
    };
  };
  for (let i = 1; i <= 577; i++) {
    let state = 'merged', extra: Json = {};
    if (i > 541 && i <= 577 - 20) state = 'discarded';
    else if (i > 557) state = i <= 574 ? 'failed' : i === 575 ? 'stopped' : 'done';
    if (state === 'merged' && i <= 6) extra = { onDisk: true };
    if (state === 'merged' && i >= 100 && i < 105) extra = { merge: merge(i * 10, true, now - 20 * DAY) }; // landed 20 days ago, Undo possible
    const h = sub(i, state, extra);
    if (i === 20) moved = h.id;
    if (i === 100) undone = h.id;
    if (state === 'failed' && i % 4 === 0) { h.sub.kept = Array.from({ length: 80 }, (_, k) => `notes/scratch-${k}.md`); kept++; }
    if (i === 574) h.sub.kept = Array.from({ length: 500 }, (_, k) => `page/f${k}.html`);
    add(h);
  }
  // hand-offs: 41, memo: 87, picks of chats that are not leads
  const handoffs: Record<string, Json> = {};
  const ids = Object.keys(helpers);
  for (let i = 0; i < 41; i++) {
    handoffs[ids[200 + i]] = { id: ids[200 + i], kind: 'subagent', title: `Handed over ${i}`, to: { live: 'c533d888fad641608dbfdb228368a8eb', lasting: 'claude:a16e40ca-fbee-46c2-9e61-388e4b23cb4e', name: 'Main' }, why: 'kept', files: i, at: now - i * 3600 };
    counts.handoffs++;
  }
  const memo: Record<string, Json> = {};
  for (let i = 0; i < 87; i++) {
    memo[`${folder}|studio/sub-${i}|main|x|${sha(i)}`] = { tip: sha(i), main: sha(i + 1000), verdict: { landed: i % 2 === 0, why: 'rewritten', own: 0, files: [] } };
    counts.memo++;
  }
  const w = (name: string, value: unknown) => Deno.writeTextFileSync(pathOf(dir, name), JSON.stringify(value));
  w('swarm-helpers.json', { version: 1, helpers });
  w('swarm-handoffs.json', { version: 1, items: handoffs });
  w('landed-memo.json', { v: 1, items: memo });
  w('chat-picks.json', { version: 1, chats: picks });
  w('subagent-worktrees.json', { version: 1, subagents: pool });
  w('studio-recovery-host.json', { version: 1, savedAt: now, conversations: recovery });
  return { counts, ids: { leads, moved, undone, journal: landingLead, held: heldLead } };
}
