/**
 * What changes when a worktree's work does: where HEAD points, the index's mtime, the folder's mtime. One cheap read of three small
 * files, no git run. Shared by the Changes listing (project_changes.ts) and the unlanded-work status (subagent_work.ts), which both
 * keep an answer for as long as this stays. '' when it cannot be read.
 */
import * as osp from '../platform/ospath.ts';

export function worktreeSignature(path: string): string {
  try {
    const dotgit = osp.join(path, '.git');
    let gitdir = dotgit;
    if (Deno.statSync(dotgit).isFile) {
      const m = /^gitdir:\s*(.+)$/m.exec(Deno.readTextFileSync(dotgit));
      if (!m) return '';
      gitdir = osp.isabs(m[1].trim()) ? m[1].trim() : osp.join(path, m[1].trim());
    }
    const time = (p: string) => {
      try {
        return String(Deno.statSync(p).mtime?.getTime() ?? 0);
      } catch {
        return '0';
      }
    };
    let head = '';
    try {
      head = Deno.readTextFileSync(osp.join(gitdir, 'HEAD')).trim();
      const ref = /^ref:\s*(.+)$/.exec(head);
      if (ref) head += '=' + Deno.readTextFileSync(osp.join(gitdir, ref[1].trim())).trim();
    } catch { /* a ref in packed-refs: the HEAD text alone then */ }
    return [head, time(osp.join(gitdir, 'index')), time(path)].join('|');
  } catch {
    return '';
  }
}

/** Same as worktreeSignature, read with async calls (they overlap on the OS's own threads: 90 cold worktree folders cost ~15 ms each one by one). */
export async function worktreeSignatureAsync(path: string): Promise<string> {
  try {
    const dotgit = osp.join(path, '.git');
    let gitdir = dotgit;
    if ((await Deno.stat(dotgit)).isFile) {
      const m = /^gitdir:\s*(.+)$/m.exec(await Deno.readTextFile(dotgit));
      if (!m) return '';
      gitdir = osp.isabs(m[1].trim()) ? m[1].trim() : osp.join(path, m[1].trim());
    }
    const time = async (p: string) => {
      try {
        return String((await Deno.stat(p)).mtime?.getTime() ?? 0);
      } catch {
        return '0';
      }
    };
    let head = '';
    try {
      head = (await Deno.readTextFile(osp.join(gitdir, 'HEAD'))).trim();
      const ref = /^ref:\s*(.+)$/.exec(head);
      if (ref) head += '=' + (await Deno.readTextFile(osp.join(gitdir, ref[1].trim()))).trim();
    } catch { /* a ref in packed-refs: the HEAD text alone then */ }
    return [head, await time(osp.join(gitdir, 'index')), await time(path)].join('|');
  } catch {
    return '';
  }
}
