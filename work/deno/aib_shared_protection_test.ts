/**
 * Guards against what emptied aib-shared on 2026-12-02 (an agent linked its own worktree to aib-shared with `mklink /J`, then ran
 * `git worktree remove --force`; git followed the junction):
 *   1. scheduled backups (worktrees/local_backup.ts): the timer fires, the last 3 zips are kept, nothing is written when nothing changed,
 *      the budget holds, a restore is byte-identical, and AIB backs up right before it removes a worktree;
 *   2. the shell guard (allow/shell_guard.ts, keeper/hookkill.go): links to aib-shared and `git worktree remove` are denied, normal git
 *      commands pass; through the TS matcher, the real forwarder program (Claude, Codex, Gemini) and the allow layer;
 *   3. an AIB removal path on a worktree with an aib-shared junction leaves the main folder's files intact;
 *   4. static: every `git worktree remove` / rmtree of a worktree in app/ has an unlink of the aib-shared link before it.
 * Temp folders only (never the real aib-shared); fake agents; headless.
 */
import { assert, assertEquals } from './_assert.ts';
import { inflateRawSync } from 'node:zlib';
import { exists, read, runGit, Sandbox, write } from './_worktree_fixtures.ts';
import { events, Lab, until, updateTexts } from './_connection.ts';
import { keeperBinary } from '../../app/server/keeper/client.ts';
import * as backup from '../../app/server/worktrees/local_backup.ts';
import * as wt from '../../app/server/worktrees/worktrees.ts';
import { ensureDefault } from '../../app/server/worktrees/local_only.ts';
import { repoHash } from '../../app/server/worktrees/worktrees.ts';
import { removeSubagentWorktree } from '../../app/server/subagents/service.ts';
import { permissionSharedGuard, SHARED_GUARD_REASON, sharedGuard } from '../../app/server/allow/shell_guard.ts';
import { join } from '../../app/server/platform/ospath.ts';

const T = { sanitizeResources: false, sanitizeOps: false };
const HOUR = 3600 * 1000;
const T0 = Date.UTC(2026, 11, 5, 9, 0, 0);

/** Every file of a zip as name -> bytes (an independent reader: central directory, deflate or stored). */
function unzip(path: string): Record<string, Uint8Array> {
  const data = Deno.readFileSync(path);
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  let end = data.length - 22;
  while (end >= 0 && view.getUint32(end, true) !== 0x06054b50) end--;
  const count = view.getUint16(end + 10, true);
  let at = view.getUint32(end + 16, true);
  const out: Record<string, Uint8Array> = {};
  for (let i = 0; i < count; i++) {
    const method = view.getUint16(at + 10, true), packed = view.getUint32(at + 20, true);
    const nameLength = view.getUint16(at + 28, true), extra = view.getUint16(at + 30, true), comment = view.getUint16(at + 32, true);
    const local = view.getUint32(at + 42, true);
    const name = new TextDecoder().decode(data.subarray(at + 46, at + 46 + nameLength));
    const bodyAt = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
    const body = data.subarray(bodyAt, bodyAt + packed);
    out[name] = method === 0 ? body.slice() : new Uint8Array(inflateRawSync(body));
    at += 46 + nameLength + extra + comment;
  }
  return out;
}
const text = (b: Uint8Array) => new TextDecoder().decode(b);

async function project(box: Sandbox): Promise<void> {
  runGit(box.project, 'config', 'core.autocrlf', 'false');
  await ensureDefault(box.project);
}
const zips = (box: Sandbox) =>
  [...Deno.readDirSync(join(box.state, backup.FOLDER))].map((e) => e.name).filter((n) => n.endsWith('.zip')).sort();

// ---- 1. backups -----------------------------------------------------------------------------------------------------------
Deno.test('backup: the timer fires by itself; a change makes a new zip only after 3 hours; the last 3 are kept and restore byte-identical', async () => {
  using box = new Sandbox();
  await project(box);
  const blob = new Uint8Array(70_000).map((_, i) => (i * 31) % 251);
  write(box.project, 'aib-shared/TASKS.md', 'v1\n');
  write(box.project, 'aib-shared/data.bin', blob);
  // the schedule itself: a short first delay, no test clock
  const before = backup.settings.FIRST_MS;
  backup.settings.FIRST_MS = 20;
  const runner = backup.startLocalBackups({ stateDir: box.state, projects: () => [box.project] });
  try {
    await until(() => exists(join(box.state, backup.FOLDER, repoHash(box.project) + '.zip')), 'the timer made the first backup', 20);
    await runner.runOnce(); // the timer's own run may still be going: this waits for it
  } finally {
    backup.settings.FIRST_MS = before;
    runner.stop();
  }
  const hash = repoHash(box.project);
  const first = join(box.state, backup.FOLDER, hash + '.zip');
  assertEquals(text(unzip(first)['aib-shared/TASKS.md']), 'v1\n');
  const meta = JSON.parse(Deno.readTextFileSync(first.replace(/\.zip$/, '.json')));

  // nothing changed: nothing is written, however late
  assertEquals((await backup.backupProject(box.state, box.project, meta.time + 9 * HOUR)).status, 'unchanged');
  assertEquals(zips(box), [hash + '.zip']);
  // changed, but under 3 hours: waits; after 3 hours: a new zip, the old one moves to .1
  write(box.project, 'aib-shared/TASKS.md', 'v2\n');
  assertEquals((await backup.backupProject(box.state, box.project, meta.time + 1 * HOUR)).status, 'recent');
  assertEquals((await backup.backupProject(box.state, box.project, meta.time + 3 * HOUR)).status, 'made');
  write(box.project, 'aib-shared/TASKS.md', 'v3\n');
  assertEquals((await backup.backupProject(box.state, box.project, meta.time + 7 * HOUR)).status, 'made');
  write(box.project, 'aib-shared/TASKS.md', 'v4\n');
  assertEquals((await backup.backupProject(box.state, box.project, meta.time + 11 * HOUR)).status, 'made');
  assertEquals(zips(box), [hash + '.1.zip', hash + '.2.zip', hash + '.zip'], 'the last 3, the oldest dropped');
  const at = (n: string) => join(box.state, backup.FOLDER, hash + n);
  assertEquals(text(unzip(at('.zip'))['aib-shared/TASKS.md']), 'v4\n');
  assertEquals(text(unzip(at('.1.zip'))['aib-shared/TASKS.md']), 'v3\n');
  assertEquals(text(unzip(at('.2.zip'))['aib-shared/TASKS.md']), 'v2\n');

  // restore: wipe the real folder, put the newest zip back, compare byte for byte
  Deno.removeSync(join(box.project, 'aib-shared'), { recursive: true });
  for (const [name, bytes] of Object.entries(unzip(at('.zip')))) write(box.project, name, bytes);
  assertEquals(read(box.project, 'aib-shared/TASKS.md'), 'v4\n');
  assertEquals(Deno.readFileSync(join(box.project, 'aib-shared', 'data.bin')), blob);
});

Deno.test('backup: over the size budget nothing is written (and the old zips stay)', async () => {
  using box = new Sandbox();
  await project(box);
  write(box.project, 'aib-shared/a.txt', 'small\n');
  assertEquals((await backup.backupProject(box.state, box.project, T0)).status, 'made');
  const was = backup.settings.BUDGET_BYTES;
  backup.settings.BUDGET_BYTES = 10;
  try {
    write(box.project, 'aib-shared/big.txt', 'x'.repeat(100));
    assertEquals((await backup.backupProject(box.state, box.project, T0 + 5 * HOUR)).status, 'toobig');
    assertEquals(zips(box), [repoHash(box.project) + '.zip']);
  } finally {
    backup.settings.BUDGET_BYTES = was;
  }
});

// ---- 2. the shell guard ---------------------------------------------------------------------------------------------------
const DENIED = [
  // Windows cmd
  'cmd /c mklink /J "C:\\Temp\\wt\\aib-shared" "C:\\proj\\aib-shared"',
  'mklink /D aib-shared C:\\proj\\aib-shared',
  'mklink /J C:\\Temp\\wt\\aib-shared C:\\proj\\aib-shared',
  // PowerShell
  'New-Item -ItemType Junction -Path "$wt\\aib-shared" -Target "C:\\proj\\aib-shared"',
  'New-Item -Path "$wt\\aib-shared" -Value C:\\proj\\aib-shared -ItemType SymbolicLink',
  'ni -Type Junction "$wt\\aib-shared" "C:\\proj\\aib-shared"',
  'cd C:\\proj; $wt="$env:TEMP\\wt"; git worktree add --detach $wt HEAD; cmd /c mklink /J "$wt\\aib-shared" "C:\\proj\\aib-shared"',
  `powershell -Command "cmd /c mklink /J wt\\aib-shared C:\\proj\\aib-shared"`,
  // bash
  'ln -s /proj/aib-shared /tmp/wt/aib-shared',
  'ln -sfn /proj/aib-shared ../wt/aib-shared',
  'cd /tmp && ln --symbolic /proj/aib-shared wt/aib-shared',
  `bash -c 'ln -s /proj/aib-shared wt/aib-shared'`,
  // git worktree remove (any path, any shell)
  'git worktree remove --force C:\\Temp\\wt',
  'git worktree remove ../wt',
  'git -C C:\\proj worktree remove --force "$env:TEMP\\opencode\\wt_probe"',
  'if (Test-Path $wt) { git worktree remove --force $wt 2>&1 | Out-Null }',
  'cd proj && git worktree remove -f ../wt && git worktree prune',
  `bash -c "git worktree remove --force /tmp/wt"`,
];
const ALLOWED = [
  'git worktree list',
  'git worktree add --detach ../wt HEAD',
  'git worktree prune',
  'git status',
  'git branch -D studio/x',
  'git commit -m "docs: never mklink /J aib-shared, never git worktree remove"',
  "git commit -F - <<'EOF'\nfix: ln -s aib-shared is refused\n\ngit worktree remove is refused\nEOF",
  'mklink /J C:\\a\\node_modules C:\\b\\node_modules',
  'ln -s /usr/bin/python3 /usr/local/bin/python',
  'New-Item -ItemType Directory -Path C:\\tmp\\x',
  'New-Item -ItemType Junction -Path C:\\tmp\\x -Target C:\\tmp\\y',
  'cat aib-shared/TASKS.md',
  'echo "see aib-shared" > notes.txt',
  'deno task test',
];

Deno.test('shell guard: the TS matcher denies links to aib-shared (cmd, PowerShell, bash) and git worktree remove; normal commands pass', () => {
  for (const c of DENIED) assertEquals(sharedGuard(c), SHARED_GUARD_REASON, `should deny: ${c}`);
  for (const c of ALLOWED) assertEquals(sharedGuard(c), '', `should pass: ${c}`);
  assert(!SHARED_GUARD_REASON.includes('\n') && SHARED_GUARD_REASON.includes('helper and subagent tools'));
  assertEquals(permissionSharedGuard({ toolCall: { kind: 'execute', rawInput: { command: DENIED[0] } } }), SHARED_GUARD_REASON);
  assertEquals(permissionSharedGuard({ toolCall: { kind: 'execute', rawInput: { command: ['bash', '-lc', 'git worktree remove x'] } } }), SHARED_GUARD_REASON);
  assertEquals(permissionSharedGuard({ toolCall: { kind: 'edit', rawInput: { command: DENIED[0] } } }), '', 'not a shell request');
});

const asClaude = (command: string, agent: boolean) => ({
  hook_event_name: 'PreToolUse',
  tool_name: 'Bash',
  tool_use_id: 'toolu_01abc',
  ...(agent ? { agent_id: 'a1b2c3', agent_type: 'general-purpose' } : {}),
  tool_input: { command },
});
const asCodex = (command: string) => ({ hook_event_name: 'PreToolUse', tool_name: 'exec_command', tool_input: { cmd: command } });
const asGemini = (command: string) => ({ hook_event_name: 'BeforeTool', tool_name: 'run_shell_command', tool_input: { command } });

async function forward(binary: string, event: string, payload: unknown, dir: string): Promise<{ code: number; out: string }> {
  const child = new Deno.Command(binary, {
    args: ['hook', event, dir + (Deno.build.os === 'windows' ? '\\' : '/') + 'no-address.json'], // AIB is not running: only a local decision answers
    env: { AIB_HOOK_KEY: 'k', AIB_HOOK_CHAT: 'c0ffee00aa11bb22cc33dd44ee55ff66' },
    stdin: 'piped',
    stdout: 'piped',
    stderr: 'piped',
  }).spawn();
  const writer = child.stdin.getWriter();
  await writer.write(new TextEncoder().encode(JSON.stringify(payload)));
  await writer.close();
  const out = await child.output();
  return { code: out.code, out: new TextDecoder().decode(out.stdout) };
}
const denies = (out: string) => {
  if (!out.trim()) return false;
  const a = JSON.parse(out);
  return String(a.reason ?? a.hookSpecificOutput?.permissionDecisionReason ?? '').includes(SHARED_GUARD_REASON);
};

Deno.test({
  name: 'shell guard: the forwarder (Claude, Codex, Gemini hooks; also what runs in bypass mode) denies the same table',
  ...T,
  async fn() {
    const binary = await keeperBinary();
    const dir = Deno.makeTempDirSync({ prefix: 'aib-sharedguard-' });
    try {
      for (const [list, want] of [[DENIED, true], [ALLOWED, false]] as const) {
        const jobs: Promise<void>[] = [];
        for (const c of list) {
          const check = (label: string, event: string, payload: unknown) =>
            jobs.push(forward(binary, event, payload, dir).then((r) => {
              assertEquals(r.code, 0, label);
              assertEquals(denies(r.out), want, `${label}: ${r.out}`);
            }));
          check(`claude main: ${c}`, 'pre-shell', asClaude(c, false));
          check(`claude sub: ${c}`, 'pre-shell', asClaude(c, true));
          check(`codex: ${c}`, 'codex-pre-tool', asCodex(c));
          check(`gemini: ${c}`, 'gemini-before-tool', asGemini(c));
        }
        await Promise.all(jobs);
      }
    } finally {
      Deno.removeSync(dir, { recursive: true });
    }
  },
});

Deno.test({
  name: 'shell guard: the allow layer rejects such a command without a card (Claude, Codex and Gemini request shapes); git status still asks',
  ...T,
  async fn() {
    await using lab = new Lab();
    const raw = (c: string) =>
      'allowraw:' + JSON.stringify({
        toolCall: { toolCallId: 'run_shell_command__run_shell_command_1_0', kind: 'execute', title: c, status: 'pending' },
        options: [
          { optionId: 'proceed_once', name: 'Allow once', kind: 'allow_once' },
          { optionId: 'cancel', name: 'Reject', kind: 'reject_once' },
        ],
      });
    const cases: { provider: string; prompt: (c: string) => string }[] = [
      { provider: 'claude', prompt: (c) => `allow:${c}` },
      { provider: 'codex', prompt: (c) => `allowcodex:${c}` },
      { provider: 'gemini', prompt: raw },
    ];
    for (const { provider, prompt } of cases) {
      const c = await lab.open([], { provider });
      await c.prompt(prompt('git worktree remove --force C:\\Temp\\wt'), 'm1');
      await until(() => updateTexts(c).join('').includes('allow outcome=') && !c.busy, `${provider}: the refusal reached the agent`, 10);
      assertEquals(c.permissions.size, 0, `${provider}: no card`);
      assert(/allow outcome=(no|cancel);/.test(updateTexts(c).join('')), `${provider}: ${updateTexts(c).join('')}`);
      assert(
        events(c, 'studio_note').some((e) => String((e.data as { message?: string }).message).includes('aib-shared')),
        `${provider}: a note in the chat`,
      );
      await c.prompt(prompt('git status'), 'm2');
      await until(() => c.permissions.size === 1, `${provider}: an ordinary command asks as before`, 10);
      c.permission([...c.permissions.keys()][0], null);
      await until(() => !c.busy, `${provider}: turn end`, 10);
    }
  },
});

// ---- 3. AIB's own removals with a junction -------------------------------------------------------------------------------
async function made(box: Sandbox, key = 'a'.repeat(32)) {
  const manager = new wt.Manager(box.state);
  const plan = (await manager.plan(box.project, key))!;
  await manager.create(plan);
  return { manager, plan, path: plan.path };
}
const mainFiles = (box: Sandbox) =>
  [...Deno.readDirSync(join(box.project, 'aib-shared'))].map((e) => e.name).sort();

Deno.test('removal: AIB removes a worktree holding an aib-shared junction; the main folder keeps every file and a backup was made first', async () => {
  using box = new Sandbox();
  await project(box);
  write(box.project, 'aib-shared/TASKS.md', 'tasks\n');
  write(box.project, 'aib-shared/designs/a.md', 'design\n');
  const one = await made(box);
  assert(Deno.lstatSync(join(one.path, 'aib-shared')).isSymlink, 'the worktree has the link');
  write(one.path, 'work.txt', 'unmerged\n');
  assertEquals(await one.manager.remove(one.plan.key, true), 'removed'); // git worktree remove --force + rmtree
  assert(!exists(one.path));
  assertEquals(mainFiles(box), ['TASKS.md', 'designs']);
  assertEquals(read(box.project, 'aib-shared/designs/a.md'), 'design\n');
  // the backup was made right before the removal, and holds the files
  const hash = repoHash(box.project);
  const names = Object.keys(unzip(join(box.state, backup.FOLDER, hash + '.zip'))).sort();
  assertEquals(names, ['aib-shared/TASKS.md', 'aib-shared/designs/a.md']);

  // the subagent removal path
  write(box.project, 'aib-shared/later.md', 'later\n');
  const two = await made(box, 'b'.repeat(32));
  await removeSubagentWorktree(two.path, box.project);
  assert(!exists(two.path));
  assertEquals(mainFiles(box), ['TASKS.md', 'designs', 'later.md']);
  assertEquals(text(unzip(join(box.state, backup.FOLDER, hash + '.zip'))['aib-shared/later.md']), 'later\n', 'backed up before the second removal');
  assert(zips(box).length >= 2, 'the previous zip moved to .1');
});

// ---- 4. static: nothing in app/ removes a worktree without unlinking aib-shared first -----------------------------------------
Deno.test('static guard: every `git worktree remove` and rmtree of a worktree in app/ has an aib-shared unlink before it in the same function', () => {
  const UNLINK = /\b(unlinkShared|unlinkSharedFor|dropSharedLink|unlinkLinks|removeSubagentWorktree)\b/;
  const START = /^(export\s+)?(async\s+)?function\b|^ {2}(?!if\b|for\b|while\b|switch\b|catch\b|try\b|else\b|return\b|await\b)(public\s+|private\s+|static\s+|async\s+|get\s+|set\s+)*[#\w$]+\s*\(.*\)[^;]*\{\s*$/;
  const TARGET = /'worktree',\s*'remove'|"worktree",\s*"remove"|(?<![\w.])(wt\.)?rmtree\(/;
  const root = new URL('../../app/server/', import.meta.url);
  const rootPath = decodeURIComponent(root.pathname.replace(/^\/([A-Za-z]:)/, '$1'));
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const e of Deno.readDirSync(dir)) {
      const p = dir.replace(/[\\/]$/, '') + '/' + e.name;
      if (e.isDirectory) walk(p);
      else if (e.name.endsWith('.ts')) files.push(p);
    }
  };
  walk(rootPath);
  const bad: string[] = [];
  let seen = 0;
  for (const file of files) {
    if (/artifacts[\\/]artifacts\.ts$/.test(file)) continue; // its own rmtree of artifact folders, no worktrees
    const lines = Deno.readTextFileSync(file).split(/\r?\n/);
    lines.forEach((line, i) => {
      if (/^\s*(\/\/|\*|\/\*)/.test(line) || !TARGET.test(line)) return;
      let start = i;
      while (start > 0 && !START.test(lines[start])) start--;
      if (/function rmtree\b/.test(lines[start])) return; // rmtree's own recursion
      if (/^(export\s+)?(async\s+)?function rmtree\b/.test(lines[start])) return;
      seen++;
      if (!UNLINK.test(lines.slice(start, i).join('\n'))) bad.push(`${file}:${i + 1}: ${line.trim()}`);
    });
  }
  assert(seen >= 6, `the scan looks at the removal sites (saw ${seen})`);
  assertEquals(bad, [], 'a worktree removal without an aib-shared unlink before it in the same function');
});
