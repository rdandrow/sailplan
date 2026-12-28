import { atLooks, type Pair } from "./compare.ts";
import { recommend, type Cell, type Policy } from "./recommend.ts";
import { seeded } from "./stats.ts";

export type SimInput = { tasks: number; cheapPass: number; strongPass: number; cheapCost: number; strongCost: number; trials: number; seed: number };
export type SimResult = { supportedCheap: number; supportedStrong: number; leaning: number; none: number };

// What would the recommender say, if the true pass rates were these? Used to decide
// how many tasks a comparison needs before paying for it. Invented data, never stored.
export function simulate(input: SimInput, policy: Policy): SimResult {
  const random = seeded(input.seed);
  const out: SimResult = { supportedCheap: 0, supportedStrong: 0, leaning: 0, none: 0 };
  const traits = { type: "bugfix", size: "M", layer: "backend", repo: "sim" } as const;
  for (let t = 0; t < input.trials; t++) {
    const cells: Cell[] = [];
    for (let i = 0; i < input.tasks; i++) {
      // One draw per task for both setups: a hard task is hard for everyone.
      const difficulty = random();
      const own = () => (random() < 0.5 ? difficulty : random());
      cells.push({ ...traits, task: `t${i}`, setup: "cheap", passed: own() < input.cheapPass, visible: false, costUsd: input.cheapCost });
      cells.push({ ...traits, task: `t${i}`, setup: "strong", passed: own() < input.strongPass, visible: false, costUsd: input.strongCost });
    }
    const r = recommend(cells, traits, policy);
    if (r.verdict === "supported") r.setup === "cheap" ? out.supportedCheap++ : out.supportedStrong++;
    else if (r.verdict === "leaning") out.leaning++;
    else out.none++;
  }
  for (const k of Object.keys(out) as (keyof SimResult)[]) out[k] /= input.trials;
  return out;
}

export type LooksResult = { helps: number; hurts: number; same: number; none: number; tasks: number };

// What would compare say of the strong setup against the cheap one with these looks, if a
// setup's runs stopped at its first clear answer, and how many tasks would have been run by
// then? Used to choose the looks before paying for runs. Invented data, never stored.
export function simulateLooks(input: Pick<SimInput, "cheapPass" | "strongPass" | "trials" | "seed">, policy: Policy, lookAt: readonly number[]): LooksResult {
  const random = seeded(input.seed);
  const out: LooksResult = { helps: 0, hurts: 0, same: 0, none: 0, tasks: 0 };
  const key = { helps: "helps", hurts: "hurts", "no real difference": "same", "can't tell yet": "none" } as const;
  for (let t = 0; t < input.trials; t++) {
    const results: Pair[] = [];
    let verdict: keyof typeof key = "can't tell yet";
    for (const n of lookAt) {
      while (results.length < n) {
        const difficulty = random();
        const own = () => (random() < 0.5 ? difficulty : random());
        const cheap = own() < input.cheapPass; // drawn first, as in simulate
        results.push([own() < input.strongPass, cheap]);
      }
      verdict = atLooks(results, lookAt, 1, policy.marginPoints / 100).verdict;
      if (verdict !== "can't tell yet") break;
    }
    out[key[verdict]]++;
    out.tasks += results.length;
  }
  for (const k of Object.keys(out) as (keyof LooksResult)[]) out[k] /= input.trials;
  return out;
}
