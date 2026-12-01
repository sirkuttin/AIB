/**
 * Phone access comes up by itself: while it is on and not listening, the server retries on its own timer (no page poll), every state
 * change is logged once, and the start runs on every startup path (main.ts).
 */
import { assert, assertEquals } from "./_assert.ts";
import { fakeTailscale, remoteAib, serveStatus, tailscaleStatus } from "./_remote_fixture.ts";
import { readRemotePort } from "../../app/server/remote/port.ts";
import { APP_ROOT } from "../../app/server/core/app.ts";

async function until(what: string, ok: () => boolean, ms = 8000): Promise<void> {
  const end = Date.now() + ms;
  while (!ok()) {
    if (Date.now() > end) throw new Error(`timed out: ${what}`);
    await new Promise((r) => setTimeout(r, 20));
  }
}

Deno.test("Tailscale 'starting' at boot, then ready: the phone port opens by itself, one log line per change", async () => {
  const ts = fakeTailscale({ status: tailscaleStatus({ BackendState: "Starting" }) });
  const logs: string[] = [];
  const s = await remoteAib({ runner: ts.runner, log: (m) => logs.push(m), retryBackoff: { firstMs: 40, maxMs: 120 }, bindRetryMs: 100 });
  try {
    s.ctx.phone.on = true;
    await s.ctx.phone.start(); // nobody polls the page after this
    assertEquals(s.ctx.phone.listening, false);
    assertEquals(s.ctx.phone.problem?.code, "tailscale");
    await new Promise((r) => setTimeout(r, 250)); // several retries while it stays 'starting'
    assertEquals(logs.filter((l) => l.includes("Tailscale is starting")).length, 1);
    ts.state.status = tailscaleStatus();
    ts.state.serve = serveStatus(readRemotePort(s.state)!);
    await until("listening", () => s.ctx.phone.listening);
    assert(logs.some((l) => l.includes("phone port listening on 127.0.0.1:")));
    const calls = ts.calls.length;
    await new Promise((r) => setTimeout(r, 300));
    assertEquals(ts.calls.length, calls); // up: the timer is gone
  } finally {
    await s.close();
  }
});

Deno.test("a busy phone port that frees up: phone access listens without a page poll", async () => {
  const logs: string[] = [];
  const ts = fakeTailscale({});
  const s = await remoteAib({ runner: ts.runner, log: (m) => logs.push(m), retryBackoff: { firstMs: 40, maxMs: 120 }, bindRetryMs: 50 });
  const port = readRemotePort(s.state)!;
  const squatter = Deno.listen({ hostname: "127.0.0.1", port });
  try {
    s.ctx.phone.on = true;
    await s.ctx.phone.start();
    assertEquals(s.ctx.phone.problem?.code, "port_busy");
    await new Promise((r) => setTimeout(r, 200));
    assertEquals(logs.filter((l) => l.includes("is busy")).length, 1);
    squatter.close();
    await until("listening", () => s.ctx.phone.listening);
    assertEquals(s.ctx.phone.server?.port, port); // the same port
  } finally {
    try {
      squatter.close();
    } catch { /* closed */ }
    await s.close();
  }
});

Deno.test("Funnel on is refused and re-checked; switching off stops the timer and logs it", async () => {
  const logs: string[] = [];
  const ts = fakeTailscale({});
  const s = await remoteAib({ runner: ts.runner, log: (m) => logs.push(m), retryBackoff: { firstMs: 40, maxMs: 80 }, bindRetryMs: 50 });
  try {
    ts.state.serve = serveStatus(readRemotePort(s.state)!, true);
    s.ctx.phone.on = true;
    await s.ctx.phone.start();
    assertEquals(s.ctx.phone.problem?.code, "funnel");
    ts.state.serve = serveStatus(readRemotePort(s.state)!);
    await until("listening after funnel off", () => s.ctx.phone.listening);
    await s.ctx.phone.setOn(false);
    assert(logs.some((l) => l.includes("switched off")));
  } finally {
    await s.close();
  }
});

Deno.test("main.ts starts phone access unconditionally on the shared startup path (fresh start, update and keeper take-over)", () => {
  const src = Deno.readTextFileSync(`${APP_ROOT}/server/main.ts`);
  const lines = src.split("\n");
  const at = lines.findIndex((l) => /^\s*void ctx\.phone\.start\(\);/.test(l));
  assert(at > 0, "ctx.phone.start() is called in main.ts");
  assert(/^ {2}void/.test(lines[at]), "at the top level of the startup function, not inside a branch");
  assertEquals(src.split("ctx.phone.start()").length, 2);
});
