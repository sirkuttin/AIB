/**
 * The lifecycle invariant checker for the scenario tests (agent-work-lifecycle design 5, slice S0): call `assertInvariants(stateDir)` at
 * the end of a scenario (subagent landing, helper, lead). It throws, listing every broken invariant of an enforced slice
 * (app/server/lifecycle/invariants.ts LEDGER); invariants of slices that have not shipped are only printed.
 * It also runs the two grep invariants (I14, I15) when `source` is true.
 */
import { checkInvariants, checkSource, describeReport, type LiveList } from '../../app/server/lifecycle/invariants.ts';

export const SERVER_ROOT = decodeURIComponent(new URL('../../app/server', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));

export function assertInvariants(stateDir: string, live: LiveList | null = null, source = false): void {
  const report = checkInvariants(stateDir, live);
  const broken = report.violations.map((v) => ({ ...v }));
  if (source) broken.push(...checkSource(SERVER_ROOT));
  if (report.pending.length) {
    console.log(
      `lifecycle invariants (pending, not enforced yet): ${report.pending.map((v) => `${v.id} ${v.item ?? ''} ${v.message}`).join(' | ')}`,
    );
  }
  if (broken.length) {
    throw new Error(`lifecycle invariants broken:\n${describeReport({ ...report, violations: broken })}`);
  }
}
