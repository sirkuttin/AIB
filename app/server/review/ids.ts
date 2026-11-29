/** Names and texts of the Review store (store.ts has the file work). */
import { createHash } from 'node:crypto';

/** The Review folder's name for a project: its folder's name and a short hash of its key ('d2roguerected-3fa1b2c4d5e6'). */
export function reviewId(projectKey: string): string {
  const slug = (projectKey.replace(/[\\/]+$/, '').split(/[\\/]/).pop() ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 32);
  return `${slug || 'project'}-${createHash('sha256').update(projectKey).digest('hex').slice(0, 12)}`;
}

/** The line every provider's AIB instructions carry: where agents save review media (AIB_REVIEW is set in their environment too). */
export function reviewPrompt(dir: string): string {
  return `Save screenshots, maps, GIFs and videos for the owner in $AIB_REVIEW (${dir}), in a folder named <date>-<topic>. Never in aib-shared.`;
}
