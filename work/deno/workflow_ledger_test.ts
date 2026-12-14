/**
 * The owner-workflow ledger (work/deno/workflow_ledger.json): the 48 workflows the owner really runs (audit 2026-12-14), each with its
 * steps and either an e2e test that proves it ("<file> :: <test name>") or a `gap` saying why none does yet. Like the chat-kind parity
 * ledger, it fails both ways: a named test that does not exist any more fails; a workflow that is both covered and a gap fails (a
 * covered one must drop its gap line); a workflow with neither fails. `partial` names tests that prove some steps of a gap workflow
 * (checked to exist too). A test name is a literal piece of the test's name as written in its file (a prefix is enough for a
 * templated name). New e2e tests that prove a workflow get registered here; the proving scenarios use the full box (_workflow_box.ts).
 *
 * Run (from app): deno test -A ../work/deno/workflow_ledger_test.ts   (AIB_LEDGER_PRINT=1 prints the covered / gap counts)
 */
import { assert, assertEquals } from "./_assert.ts";

interface Workflow {
  id: string;
  title: string;
  steps: string[];
  e2e?: string[];
  gap?: string;
  partial?: string[];
}
const DIR = new URL("./", import.meta.url);
const LEDGER: { workflows: Workflow[] } = JSON.parse(
  Deno.readTextFileSync(new URL("./workflow_ledger.json", import.meta.url)),
);
const sources = new Map<string, string | null>();
const sourceOf = (file: string): string | null => {
  if (!sources.has(file)) {
    try {
      sources.set(file, Deno.readTextFileSync(new URL(file, DIR)));
    } catch {
      sources.set(file, null);
    }
  }
  return sources.get(file)!;
};

/** Why a "<file> :: <name>" reference does not hold, or null when the file has that test name. */
export function problemWith(ref: string): string | null {
  const at = ref.indexOf(" :: ");
  if (at < 0) return `"${ref}" is not "<file> :: <test name>"`;
  const file = ref.slice(0, at), name = ref.slice(at + 4);
  if (!/^[\w.-]+_test\.ts$/.test(file)) {
    return `"${file}" is not a test file name`;
  }
  const text = sourceOf(file);
  if (text === null) return `"${file}" does not exist`;
  if (!name.trim()) return `"${ref}" names no test`;
  // the name as written in the file: quotes may be escaped there (\'), which a ledger name does not carry
  if (!text.replaceAll("\\'", "'").replaceAll('\\"', '"').includes(name)) {
    return `"${file}" has no test named "${name}"`;
  }
  return null;
}

Deno.test("workflow ledger: w1..w48 are all there, once, each with a title and steps", () => {
  assertEquals(
    LEDGER.workflows.map((w) => w.id),
    Array.from({ length: 48 }, (_, i) => `w${i + 1}`),
  );
  for (const w of LEDGER.workflows) {
    assert(
      w.title.trim() && w.steps.length >= 2 && w.steps.every((s) => s.trim()),
      `${w.id}: a title and at least two steps`,
    );
  }
});

Deno.test("workflow ledger: each workflow is covered by an e2e test that exists, or is a gap with a reason, never both", () => {
  const problems: string[] = [];
  for (const w of LEDGER.workflows) {
    const covered = !!w.e2e?.length, gap = typeof w.gap === "string";
    if (covered && gap) {
      problems.push(
        `${w.id} (${w.title}) is both covered and a gap: drop its gap line`,
      );
    }
    if (!covered && (!gap || !w.gap!.trim())) {
      problems.push(
        `${w.id} (${w.title}) has neither an e2e test nor a gap reason`,
      );
    }
    if (w.e2e && !covered) {
      problems.push(`${w.id}: e2e is empty (use a gap instead)`);
    }
    for (const ref of [...(w.e2e ?? []), ...(w.partial ?? [])]) {
      const p = problemWith(ref);
      if (p) problems.push(`${w.id}: ${p}`);
    }
    if (w.partial && covered) {
      problems.push(`${w.id}: a covered workflow has no partial tests`);
    }
  }
  assertEquals(problems, [], problems.join("\n"));
  if (Deno.env.get("AIB_LEDGER_PRINT") === "1") {
    console.log(
      `workflows: ${
        LEDGER.workflows.filter((w) => w.e2e?.length).length
      } covered, ${
        LEDGER.workflows.filter((w) => w.gap !== undefined).length
      } gaps`,
    );
  }
});

Deno.test("workflow ledger: the proving scenario of the full box is registered", () => {
  const all = LEDGER.workflows.flatMap((
    w,
  ) => [...(w.e2e ?? []), ...(w.partial ?? [])]);
  assert(
    all.some((r) => r.startsWith("workflow_head_lead_question_e2e_test.ts ::")),
    "workflow_head_lead_question_e2e_test.ts is in the ledger",
  );
});

Deno.test("workflow ledger: the reference checker catches a missing test and a missing file", () => {
  assert(problemWith("no_such_file_test.ts :: x")?.includes("does not exist"));
  assert(
    problemWith("workflow_ledger_test.ts :: not a real test name " + "abcdef")
      ?.includes("no test named"),
  );
  assertEquals(
    problemWith(
      "workflow_ledger_test.ts :: workflow ledger: w1..w48 are all there",
    ),
    null,
  );
  assert(problemWith("x") !== null);
});
