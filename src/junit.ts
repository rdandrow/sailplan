// Reads the JUnit XML that test runners write. Returns each test's result by
// "file::name". Two tests with one key count as passed only if both did.
const CASE = /<testcase((?:\s+[\w:.-]+\s*=\s*"[^"]*")*)\s*(?:\/>|>([\s\S]*?)<\/testcase>)/g;
const ATTR = /([\w:.-]+)\s*=\s*"([^"]*)"/g;
const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

const decode = (s: string) =>
  s.replace(/&(?:#x([0-9a-f]+)|#(\d+)|(\w+));/gi, (all, hex, dec, name) =>
    hex ? String.fromCodePoint(parseInt(hex, 16)) : dec ? String.fromCodePoint(Number(dec)) : (ENTITIES[name] ?? all));

export function parseJunit(xml: string): Map<string, boolean> {
  const results = new Map<string, boolean>();
  for (const [, attrText = "", body = ""] of xml.matchAll(CASE)) {
    const attrs = Object.fromEntries([...attrText.matchAll(ATTR)].map(([, k, v]) => [k!, decode(v!)]));
    // Pest writes file="path::test name"; Vitest puts the path in classname.
    const file = (attrs["file"] ?? attrs["classname"] ?? "").split("::")[0]!.replace(/^\/work\//, "");
    const key = `${file}::${attrs["name"] ?? ""}`;
    // A skipped test proves nothing, so it doesn't count as passed.
    const passed = !/<(failure|error|skipped)\b/.test(body);
    results.set(key, (results.get(key) ?? true) && passed);
  }
  return results;
}
