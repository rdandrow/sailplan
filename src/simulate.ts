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
