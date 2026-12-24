import { matchesAny } from "./classify.ts";
import type { Result } from "./exec.ts";
import { QUALITY_TOOLS, type Issue, type Measured, type Measurements, type Quality, type QualityTool, type RepoConfig } from "./types.ts";

export type { Measured } from "./types.ts";

// Reading the quality tools' output, and what a change added. Running them is in grade.ts.
//
// A tool that crashed can look like one that found nothing: Pint prints an empty file list
// when it can't parse a file, and PHPStan a short one. So each reader accepts only output it
// fully understands, with the exit code that goes with it. Anything else isn't measured.

const plain = (path: string) => path.replace(/^\/work\//, "");

const TYPE_ERROR = /^(.+?)\(\d+,\d+\): error (TS\d+: .*)$/;

// What went wrong, in one line: the first that isn't a note or an ordinary type error.
function crash(r: Result): { why: string } {
  if (r.timedOut) return { why: "timed out" };
  const line = `${r.stderr}\n${r.stdout.toString()}`.split("\n").map((l) => l.trim()).find((l) => /[a-z]/i.test(l) && !l.startsWith("Note: Using configuration") && !TYPE_ERROR.test(l));
  return { why: `exit ${r.code}${line ? `: ${line.slice(0, 200)}` : ""}` };
}

function json(r: Result): unknown {
  try { return JSON.parse(r.stdout.toString()); } catch { return undefined; }
}

const readers: Record<QualityTool, (r: Result) => Issue[] | null> = {
  // --test --format=json: exit 1 with the files it would change.
  pint(r) {
    const files = (json(r) as { files?: { name: string }[] } | undefined)?.files;
    if (!Array.isArray(files) || r.stderr.trim() !== "" || r.code !== (files.length ? 1 : 0)) return null;
    return files.map((f) => ({ file: plain(f.name), what: "not formatted" }));
  },
  // --list-different: exit 1 with one file on each line, exit 2 when a file or its config can't be read.
  prettier(r) {
    const files = r.stdout.toString().split("\n").filter(Boolean);
    if (r.stderr.trim() !== "" || r.code !== (files.length ? 1 : 0)) return null;
    return files.map((file) => ({ file: plain(file), what: "not formatted" }));
  },
  // --format json: exit 1 with errors, 2 when it crashed. Warnings alone leave it at 0.
  eslint(r) {
    const files = json(r) as { filePath: string; messages: { ruleId: string | null; message: string }[] }[] | undefined;
    if (!Array.isArray(files) || (r.code !== 0 && r.code !== 1)) return null;
    const found = files.flatMap((f) => f.messages.map((m) => ({ file: plain(f.filePath), what: `${m.ruleId ?? "error"}: ${m.message}` })));
    return r.code === 1 && found.length === 0 ? null : found;
  },
  // tsc --pretty false: one line for each error, and indented lines that explain it. An error
  // with no file is about the settings, so nothing was checked. See also PLANTED.
  types(r) {
    const found: Issue[] = [];
    for (const line of r.stdout.toString().split("\n")) {
      if (line.trim() === "" || /^\s/.test(line)) continue;
      const m = TYPE_ERROR.exec(line);
      if (!m) return null;
      found.push({ file: plain(m[1]!), what: m[2]! });
    }
    return r.stderr.trim() === "" && (found.length ? r.code === 1 || r.code === 2 : r.code === 0) ? found : null;
  },
  // --error-format=json: exit 1 with issues. It prints notes on stderr, one of which says
  // the list is incomplete.
  phpstan(r) {
    const d = json(r) as { files?: Record<string, { messages: { message: string; line?: number; identifier?: string }[] }>; errors?: string[] } | undefined;
    if (!d?.files || /incomplete/i.test(r.stderr)) return null;
    // An issue in a trait is listed once for each class that uses it, as "T.php (in context
    // of class X)". It's one mistake, and another class using the trait doesn't add one.
    const inTraits = new Set<string>();
    const found = Object.entries(d.files).flatMap(([key, f]) => {
      const [, file = key, user] = /^(.*) \(in context of (.*)\)$/.exec(key) ?? [];
      return f.messages.flatMap((m) => {
        if (user === undefined) return [{ file: plain(file), what: `${m.identifier ?? "error"}: ${m.message}` }];
        const what = `${m.identifier ?? "error"}: ${m.message.replaceAll(user.replace(/^class /, ""), "(the class using it)")}`;
        const id = `${file}\0${m.line}\0${what}`;
        if (inTraits.has(id)) return [];
        inTraits.add(id);
        return [{ file: plain(file), what }];
      });
    });
    return r.code === (found.length ? 1 : 0) ? found : null;
  },
};

// The command for the type check adds a file with this name and one type error. tsc stops
// before it looks at types when any file doesn't parse, and says nothing about it. So the
// planted error is the proof that types were checked.
export const PLANTED = "sailplan-planted.ts";

export function read(tool: QualityTool, r: Result): Measured {
  if (r.timedOut) return crash(r);
  if (tool === "eslint" && r.code === 0 && r.stdout.toString().trim() === "[]") return { why: "it checked no files" };
  if (tool === "phpstan") {
    // Problems that belong to no file, such as an internal error: it stopped early.
    const errors = (json(r) as { errors?: string[] } | undefined)?.errors;
    if (Array.isArray(errors) && errors.length) return { why: String(errors[0]).slice(0, 200) };
  }
  const issues = readers[tool](r);
  if (tool === "types" && issues) {
    const own = issues.filter((i) => !i.file.endsWith(`/${PLANTED}`));
    if (own.length < issues.length) return { issues: own };
    return { why: `it stopped before it checked types${own.length ? `: ${own[0]!.file}: ${own[0]!.what}` : ""}`.slice(0, 250) };
  }
  return issues ? { issues } : crash(r);
}

// Leaves out issues in the tests, which an agent's patch never includes.
export const outsideTests = (issues: readonly Issue[], overlay: readonly string[]) => issues.filter((i) => !overlay.some((o) => i.file === o || i.file.startsWith(`${o}/`)));

// Issues in "after" beyond the ones in "before". Line numbers aren't compared, because an
// edit above an old issue moves it. One in a file the change renamed counts as new.
export function newIssues(before: readonly Issue[], after: readonly Issue[]): Issue[] {
  const key = (i: Issue) => `${i.file}\0${i.what}`;
  const left = new Map<string, number>();
  for (const i of before) left.set(key(i), (left.get(key(i)) ?? 0) + 1);
  return after.filter((i) => {
    const n = left.get(key(i)) ?? 0;
    if (n > 0) left.set(key(i), n - 1);
    return n === 0;
  });
}

const SILENCERS = /eslint-disable|\/\*\s*eslint\s+[^*]*:|@ts-(ignore|expect-error|nocheck)|@vue-(ignore|expect-error|nocheck|skip)|prettier-ignore|@phpstan-ignore|php-cs-fixer-ignore/;

// git writes a path with unusual characters in quotes, with each of their bytes as \nnn.
const unquote = (path: string) => (path.startsWith('"') ? Buffer.from(path.slice(1, -1).replace(/\\(\d{3})/g, (_, n: string) => String.fromCharCode(parseInt(n, 8))), "latin1").toString() : path);

export type Change = Pick<Quality, "lines" | "silenced" | "settings">;

// What a git patch says about itself. Hunks are read by their line counts, because a
// changed line can look like a header.
export function changeOf(patch: Buffer, repo: RepoConfig): Change {
  let file = "", lines = 0, silenced = 0, removed = 0, added = 0;
  const files = new Set<string>();
  for (const line of patch.toString().split("\n")) {
    if (removed > 0 || added > 0) {
      if (line.startsWith("\\")) continue;
      const sign = line[0];
      if (sign !== "+") removed--;
      if (sign !== "-") added--;
      if (sign !== "+" && sign !== "-") continue;
      if (matchesAny(file, repo.sourceMatch)) lines++;
      if (!file.endsWith(".md") && SILENCERS.test(line)) silenced += sign === "+" ? 1 : -1;
      continue;
    }
    const start = /^diff --git ("a\/.*"|a\/.*) ("b\/.*"|b\/.*)$/.exec(line);
    if (start) {
      file = unquote(start[2]!).slice(2);
      files.add(unquote(start[1]!).slice(2)).add(file);
    }
    const hunk = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/.exec(line);
    if (hunk) [removed, added] = [Number(hunk[1] ?? 1), Number(hunk[2] ?? 1)];
  }
  return { lines, silenced: Math.max(0, silenced), settings: repo.quality.settings.filter((s) => files.has(s)) };
}

export function combine(inputs: string, before: Measurements, after: Measurements, change: Change, realLines: number): Quality {
  const checks: Quality["checks"] = {};
  for (const tool of QUALITY_TOOLS) {
    const [b, a] = [before[tool], after[tool]];
    if (!b) continue;
    checks[tool] =
      "why" in b ? { added: null, why: `the starting code couldn't be measured: ${b.why}` }
      : !a ? { added: null, why: "it didn't run" }
      : "why" in a ? { added: null, why: a.why }
      : { added: newIssues(b.issues, a.issues).length, why: "" };
  }
  return { inputs, checks, ...change, realLines };
}

// The checks that apply to a task but gave no measurement on its starting code or real change.
export function unmeasured(q: { before: Measurements; real: Quality }): string[] {
  return QUALITY_TOOLS.filter((t) => { const [b, r] = [q.before[t], q.real.checks[t]]; return b && ("why" in b || !r || r.added === null); });
}

export type QualitySummary = {
  runs: number;
  checks: Partial<Record<QualityTool, { added: number; measured: number; notMeasured: number }>>;
  silenced: number;
  settingsChanged: number;
  // The middle run's size, as a multiple of the real change's.
  size: number | null;
};

// Describes a setup's runs. Not a comparison: nothing here is tested for chance.
export function summarizeQuality(all: readonly Quality[]): QualitySummary {
  const checks: QualitySummary["checks"] = {};
  for (const q of all)
    for (const tool of QUALITY_TOOLS) {
      const c = q.checks[tool];
      if (!c) continue;
      const s = (checks[tool] ??= { added: 0, measured: 0, notMeasured: 0 });
      if (c.added === null) s.notMeasured++;
      else { s.measured++; s.added += c.added; }
    }
  const sizes = all.filter((q) => q.realLines > 0).map((q) => q.lines / q.realLines).sort((a, b) => a - b);
  const mid = sizes.length / 2;
  return {
    runs: all.length, checks,
    silenced: all.reduce((n, q) => n + q.silenced, 0),
    settingsChanged: all.filter((q) => q.settings.length > 0).length,
    size: sizes.length === 0 ? null : sizes.length % 2 ? sizes[Math.floor(mid)]! : (sizes[mid - 1]! + sizes[mid]!) / 2,
  };
}
