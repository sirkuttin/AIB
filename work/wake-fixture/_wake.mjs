// The launchers of work/deno/wake_on_open_e2e_test.ts: fake_acp.mjs with the flags and the received-line log the test asks for in
// <workspace>/../wake-agent.json ({flags: [...]}). No model calls.
import fs from 'node:fs';
import path from 'node:path';
import { launchFake } from '../fakes/_launch.mjs';

export function launchWake(provider) {
  const root = path.dirname(process.cwd());
  let flags = [];
  try {
    const asked = JSON.parse(fs.readFileSync(path.join(root, 'wake-agent.json'), 'utf8'));
    flags = asked.flags || [];
    if (asked.loadDelayMs) process.env.AIB_FAKE_LOAD_DELAY_MS = String(asked.loadDelayMs);
  } catch { /* none asked for */ }
  process.env.FAKE_ACP_LOG = path.join(root, `agent-${provider}.log`);
  process.env.AIB_FAKE_OWN_SESSION = '1';
  process.env.AIB_FAKE_UNIQUE_SESSION = '1';
  launchFake(['--models', '--images', '--replay-history', ...(provider === 'claude' ? ['--claude-modes'] : ['--codex-modes', 'v2.6']), ...flags], { strict: false });
}
