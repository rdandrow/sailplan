// Reads the JUnit XML that test runners write. Returns each test's result by
// "file::name". Two tests with one key count as passed only if both did.
const CASE = /<testcase((?:\s+[\w:.-]+\s*=\s*"[^"]*")*)\s*(?:\/>|>([\s\S]*?)<\/testcase>)/g;
const ATTR = /([\w:.-]+)\s*=\s*"([^"]*)"/g;
const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

// A number that isn't a character is left as written: String.fromCodePoint would throw, and
// a report must never be able to break the reading of it.
const point = (n: number, all: string) => (n <= 0x10ffff ? String.fromCodePoint(n) : all);
const decode = (s: string) =>
  s.replace(/&(?:#x([0-9a-f]+)|#(\d+)|(\w+));/gi, (all, hex, dec, name) =>
    hex ? point(parseInt(hex, 16), all) : dec ? point(Number(dec), all) : (ENTITIES[name] ?? all));

// Text a report marks as literal (CDATA), written with entities instead, as the reports of
// Vitest and Pest have it. A test can print anything, and markup in it isn't the report's.
const encode = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const plainText = (xml: string) => xml.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, (_, text: string) => encode(text));

const attrsOf = (text: string) => Object.fromEntries([...text.matchAll(ATTR)].map(([, k, v]) => [k!, decode(v!)]));

function* cases(xml: string): Generator<{ key: string; body: string }> {
  for (const [, attrText = "", body = ""] of plainText(xml).matchAll(CASE)) {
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

const WHY = /<(failure|error)\b((?:\s+[\w:.-]+\s*=\s*"[^"]*")*)\s*(?:\/>|>([\s\S]*?)<\/\1>)/g;
// A terminal color code. The escape character that starts one isn't allowed in XML, so
// Vitest's reporter takes it out and leaves the rest.
const COLOR = /\x1b?\[\d+(?:;\d+)*m/g;
// A long failure keeps its first lines and its last, where a runner says which line failed.
const FIRST = 19, LAST = 4, WIDTH = 200;

// What each test that didn't pass said, for the grading log: its message and its output,
// shortened, by the same key as parseJunit. Never used for a grade.
export function junitWhy(xml: string): Map<string, string[]> {
  const why = new Map<string, string[]>();
  for (const { key, body } of cases(xml)) {
    // A test can fail more than once: in its body and in a hook, or with expect.soft.
    const failures = [...body.matchAll(WHY)].map(([, , attrs = "", text = ""]) => whatItSaid(attrs, text));
    if (failures.length === 0 && /<skipped\b/.test(body)) failures.push(["skipped"]);
    // Two tests can share a name, so what the first said is kept.
    if (failures.length) why.set(key, [...(why.get(key) ?? []), ...failures.flat()]);
  }
  return why;
}

function whatItSaid(attrs: string, text: string): string[] {
  const split = (s: string) => s.split("\n").map((l) => l.trim()).filter(Boolean);
  const message = split(attrsOf(attrs)["message"] ?? "");
  const output = split(decode(text));
  // Vitest's output repeats the whole message, after the error's type on its first line
  // ("TypeError: ..."); pytest puts the place there. So a message line is dropped only when
  // the output has that whole line, or, for the first, has it after a colon.
  // Colors are ignored in comparing: Vitest leaves them in a spy's message only.
  const said = new Set(output);
  const repeated = (line: string, i: number) => [line, line.replace(COLOR, "").trim()].some((m) =>
    m === "" || said.has(m) || (i === 0 && output.some((o) => o.endsWith(`: ${m}`))));
  const lines = [...message.filter((m, i) => !repeated(m, i)), ...output].map((l) => l.slice(0, WIDTH));
  return lines.length > FIRST + 1 + LAST ? [...lines.slice(0, FIRST), "...", ...lines.slice(-LAST)] : lines;
}
