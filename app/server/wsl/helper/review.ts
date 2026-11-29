/**
 * The Review store and the aib-shared budget of WSL projects (wsl/contract.ts `review.*`; review/store.ts does the work natively,
 * with Linux paths, so a move never crosses the Windows boundary). The store is `~/.local/share/aib/review/<id>` in the distro
 * (ext4: fast for agents). Nothing is written outside it and the project's own aib-shared/.
 *   review.root   the project's Review folder (made)
 *   review.state  aib-shared's size (bounded walk) and the moves that can be put back
 *   review.plan   what Move to Review would move (nothing changes)
 *   review.move   the move (journal first; continues an unfinished one)
 *   review.undo   puts a move back
 */
import * as osp from '../../platform/ospath.ts';
import * as store from '../../review/store.ts';
import { reviewId } from '../../review/ids.ts';
import { BAD_PARAMS, type Handlers, RpcError, str } from './rpc.ts';

export interface ReviewHelperOptions {
  /** The distro's home folder. */
  home(): Promise<string>;
  /** Tests on Windows: the Linux path as this machine's path (a temp folder standing in for the distro). Default: as it is. */
  resolve?: (linuxPath: string) => string;
}

function projectPath(params: Record<string, unknown>): string {
  const value = str(params, 'project');
  if (!value.startsWith('/') || value.length > 4096 || /[\0\r\n\\]/.test(value)) throw new RpcError('project must be an absolute Linux path', BAD_PARAMS);
  const parts = value.split('/').filter(Boolean);
  if (!parts.length || parts.some((p) => p === '.' || p === '..')) throw new RpcError('project must not have . or .. parts', BAD_PARAMS);
  return '/' + parts.join('/');
}

export const summary = (j: store.Journal) => ({ id: j.id, folder: j.folder, at: j.at, files: j.files, bytes: j.bytes });

export function reviewMethods(opts: ReviewHelperOptions): Handlers {
  const resolve = opts.resolve ?? ((p: string) => p);
  const where = async (params: Record<string, unknown>) => {
    const project = projectPath(params);
    const dir = `${(await opts.home()).replace(/\/+$/, '')}/.local/share/aib/review/${reviewId(project)}`;
    return { dir, review: resolve(dir), shared: osp.join(resolve(project), 'aib-shared') };
  };
  return {
    'review.root': async (p) => {
      const w = await where(p);
      Deno.mkdirSync(w.review, { recursive: true });
      return { dir: w.dir };
    },
    'review.state': async (p) => {
      const w = await where(p);
      return { dir: w.dir, measure: await store.measure(w.shared), moves: store.undoable(w.review).map(summary) };
    },
    'review.plan': async (p) => {
      const w = await where(p);
      return { dir: w.dir, plan: (await store.entries(w.shared)).plan };
    },
    'review.move': async (p) => {
      const w = await where(p);
      Deno.mkdirSync(w.review, { recursive: true });
      return { dir: w.dir, ...await store.move(w.shared, w.review) };
    },
    'review.undo': async (p) => {
      const w = await where(p);
      const id = str(p, 'id');
      if (!/^[0-9a-f-]{4,40}$/.test(id)) throw new RpcError('id must be a move id', BAD_PARAMS);
      try {
        return await store.undo(w.shared, w.review, id);
      } catch (error) {
        throw new RpcError(error instanceof Error ? error.message : String(error), undefined, { code: 'gone' });
      }
    },
  };
}
