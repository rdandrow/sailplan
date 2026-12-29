// Reads the JUnit XML that test runners write. Returns each test's result by
// "file::name". Two tests with one key count as passed only if both did.
const CASE = /<testcase((?:\s+[\w:.-]+\s*=\s*"[^"]*")*)\s*(?:\/>|>([\s\S]*?)<\/testcase>)/g;
const ATTR = /([\w:.-]+)\s*=\s*"([^"]*)"/g;
const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

const decode = (s: string) =>
  s.replace(/&(?:#x([0-9a-f]+)|#(\d+)|(\w+));/gi, (all, hex, dec, name) =>
    hex ? String.fromCodePoint(parseInt(hex, 16)) : dec ? String.fromCodePoint(Number(dec)) : (ENTITIES[name] ?? all));

const attrsOf = (text: string) => Object.fromEntries([...text.matchAll(ATTR)].map(([, k, v]) => [k!, decode(v!)]));

function* cases(xml: string): Generator<{ key: string; body: string }> {
  for (const [, attrText = "", body = ""] of xml.matchAll(CASE)) {
    const attrs = attrsOf(attrText);
    // Pest writes file="path::test name"; Vitest puts the path in classname.
    const file = (attrs["file"] ?? attrs["classname"] ?? "").split("::")[0]!.replace(/^\/work\//, "");
    yield { key: `${file}::${attrs["name"] ?? ""}`, body };
  }
}

export function parseJunit(xml: string): Map<string, boolean> {
  const results = new Map<string, boolean>();
  for (const { key, body } of cases(xml)) {
    // A skipped test proves nothing, so it doesn't count as passed.
    const passed = !/<(failure|error|skipped)\b/.test(body);
    results.set(key, (results.get(key) ?? true) && passed);
  }
  return results;
}

const WHY = /<(failure|error)\b((?:\s+[\w:.-]+\s*=\s*"[^"]*")*)\s*(?:\/>|>([\s\S]*?)<\/\1>)/;
const LINES = 8, WIDTH = 200;

// What each test that didn't pass said, for the grading log: its message and the first
// lines of its output, by the same key as parseJunit. Never used for a grade.
export function junitWhy(xml: string): Map<string, string[]> {
  const why = new Map<string, string[]>();
  for (const { key, body } of cases(xml)) {
    const found = WHY.exec(body);
    if (!found) { if (/<skipped\b/.test(body)) why.set(key, ["skipped"]); continue; }
    const message = attrsOf(found[2] ?? "")["message"] ?? "";
    const text = decode((found[3] ?? "").replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1"));
    const lines = [message, ...text.split("\n")].map((l) => l.trim()).filter(Boolean);
    // Vitest starts the output with the message again.
    if (lines.length > 1 && lines[1]!.endsWith(lines[0]!)) lines.shift();
    const kept = lines.slice(0, LINES).map((l) => l.slice(0, WIDTH));
    if (lines.length > LINES) kept[LINES - 1] = "...";
    why.set(key, [...(why.get(key) ?? []), ...kept]);
  }
  return why;
}
