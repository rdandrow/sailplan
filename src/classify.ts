import { matchesGlob } from "node:path";
import type { Layer, RepoConfig, Size, TaskType, Traits } from "./types.ts";

export const matchesAny = (file: string, globs: readonly string[]) => globs.some((g) => matchesGlob(file, g));

// By lines the real change added and removed, outside its tests.
export const sizeOf = (lines: number): Size => (lines <= 100 ? "S" : lines <= 400 ? "M" : "L");

const TYPE_WORDS: [TaskType, RegExp][] = [
  ["refactor", /\b(refactor|split|extract|rename|reorgani[sz]e|clean ?up|simplify|prune|remove (unused|dead))\b/i],
  ["bugfix", /\b(fix(es|ed)?|bugs?|broken|crash(es)?|regression|wrong|incorrect|fails?|error)\b/i],
  ["chore", /\b(chore|upgrade|bump|dependenc(y|ies)|lint|ci|docs?|config)\b/i],
  ["feature", /\b(add|build|create|implement|support|new|feature|allow|let)\b/i],
];

export function typeOf(text: string, branch = ""): { type: TaskType; because: string } {
  const prefix = /(?:^|\/)(fix|feat|feature|refactor)\//.exec(branch)?.[1];
  if (prefix) return { type: prefix === "fix" ? "bugfix" : prefix === "refactor" ? "refactor" : "feature", because: `the branch starts with "${prefix}/"` };
  for (const [type, words] of TYPE_WORDS) {
    const hit = words.exec(text);
    if (hit) return { type, because: `it says "${hit[0]}"` };
  }
  return { type: "feature", because: "nothing says otherwise" };
}

export function layerOf(files: readonly string[], repo: RepoConfig): Layer {
  const back = files.some((f) => matchesAny(f, repo.backendMatch));
  const front = files.some((f) => matchesAny(f, repo.frontendMatch));
  return back && front ? "fullstack" : front ? "frontend" : "backend";
}

const BACK = /\b(api|endpoints?|databases?|migrations?|quer(y|ies)|server|backend|polic(y|ies)|auth\w*|queues?|jobs?|caches?|models?)\b/i;
const FRONT = /\b(pages?|buttons?|components?|css|styles?|layouts?|forms?|ui|frontend|modals?|dark mode|screens?|sidebar)\b/i;
const BIG = /\b(redesign|rewrite|whole|entire|system|overhaul|from scratch|end.to.end)\b/i;
const SMALL = /\b(typo|copy|label|rename|one.line|small|tiny|tweak|color)\b/i;

// A first guess from a sentence. Each part says why, and a flag overrides it.
export function guessTraits(text: string): { traits: Traits; because: string[] } {
  const { type, because } = typeOf(text);
  const back = BACK.exec(text);
  const front = FRONT.exec(text);
  const layer: Layer = back && front ? "fullstack" : front ? "frontend" : "backend";
  const big = BIG.exec(text);
  const small = SMALL.exec(text);
  const size: Size = big ? "L" : small ? "S" : "M";
  const hits = [back?.[0], front?.[0]].filter((x) => x !== undefined);
  return {
    traits: { type, size, layer },
    because: [
      `type ${type}: ${because}`,
      `size ${size}: ${big || small ? `it says "${(big ?? small)![0]}"` : "no size words, so medium"}`,
      `layer ${layer}: ${hits.length ? `it mentions ${hits.map((h) => `"${h}"`).join(" and ")}` : "no layer words, so backend"}`,
    ],
  };
}
