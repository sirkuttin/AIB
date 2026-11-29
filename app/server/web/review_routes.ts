/**
 * The Review store and the aib-shared budget, the web side (review/service.ts does the work; design: aib-shared/designs/work-together,
 * section 5). Only a project the owner added to AIB is ever named (files_routes.ts rootFor, root=project).
 *
 *   GET  /api/live/review?project=<folder>[&plan=1]
 *        {dir, bytes, files, truncated, budgetMb, over, checkedAt, moves}: aib-shared's size against its budget (a cached bounded
 *        walk, rechecked at most every 10 minutes) and the moves that can still be put back. `plan=1` adds `plan`: what Move to
 *        Review would move and what stays (the preview; nothing changes).
 *   POST /api/live/review {project, op: 'move'}                  the owner approved the preview: media moves into the Review store
 *   POST /api/live/review {project, op: 'undo', id}              puts a move back (offered for 30 days)
 *   POST /api/live/review {project, op: 'budget', mb: number|null}  the project's budget in MB (null: the default, 500)
 *
 * Nothing is ever deleted, and nothing moves without the owner's POST. A computer (remote PC) never moves or changes anything here.
 */
import { isDict } from '../core/py.ts';
import { forgetState, reviewMove, reviewPlan, reviewState, reviewUndo, setBudgetMb } from '../review/service.ts';
import { pageAllowed, type Principal, REMOTE_PC } from './security.ts';
import { rootFor } from './files_routes.ts';
import type { WebContext } from './server.ts';

type Reply = [number, unknown];
type Handler = (ctx: WebContext, url: URL, body: unknown, request: Request, principal?: Principal) => Promise<Reply>;

const text = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function reviewRoutes(): Map<string, Handler> {
  const routes = new Map<string, Handler>();
  routes.set('GET /api/live/review', async (ctx, url, _body, request, principal) => {
    if (!pageAllowed(principal, request.headers, ctx.token)) return [403, { error: 'Invalid local session token' }];
    const project = await rootFor(ctx, { root: ['project'], project: [url.searchParams.get('project') ?? ''] });
    if (typeof project !== 'string') return project;
    try {
      const state = await reviewState(String(ctx.stateDir), project);
      if (url.searchParams.get('plan') !== '1') return [200, state];
      return [200, { ...state, ...await reviewPlan(project) }];
    } catch (error) {
      return [409, { error: text(error), code: 'unavailable' }];
    }
  });
  routes.set('POST /api/live/review', async (ctx, _url, body, request, principal) => {
    if (!pageAllowed(principal, request.headers, ctx.token)) return [403, { error: 'Invalid local session token' }];
    if (principal && principal.kind === REMOTE_PC) return [403, { error: 'Review is changed on the PC itself', code: 'pc_only' }];
    if (!isDict(body)) return [400, { error: 'Invalid request' }];
    const project = await rootFor(ctx, { root: ['project'], project: [typeof body.project === 'string' ? body.project : ''] });
    if (typeof project !== 'string') return project;
    const stateDir = String(ctx.stateDir);
    try {
      if (body.op === 'move') {
        const r = await reviewMove(stateDir, project);
        return [200, { ...r, state: await reviewState(stateDir, project, true) }];
      }
      if (body.op === 'undo') {
        if (typeof body.id !== 'string') return [400, { error: 'Choose a move' }];
        const r = await reviewUndo(stateDir, project, body.id);
        return [200, { ...r, state: await reviewState(stateDir, project, true) }];
      }
      if (body.op === 'budget') {
        const mb = body.mb === null ? null : typeof body.mb === 'number' ? body.mb : NaN;
        if (mb !== null && !Number.isFinite(mb)) return [400, { error: 'The budget is a number of MB' }];
        setBudgetMb(stateDir, project, mb);
        forgetState(project);
        return [200, await reviewState(stateDir, project)];
      }
      return [400, { error: 'Unknown operation' }];
    } catch (error) {
      return [409, { error: text(error), code: 'failed' }];
    }
  });
  return routes;
}
