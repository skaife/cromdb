// IDs for the recovery properties' normal run. Which replica or document ID
// sorts first can change a run's outcome, so with random IDs a fixed seed
// alone doesn't fix the run. These test files replace node:crypto's
// randomUUID (the engine's and the model's) with uuid() below, restarted at
// the beginning of every run, so the seed decides everything. With
// CROMDB_EXPLORE=1 they keep random IDs (see recoveryRuns in programs.ts).

let state = 1;

/** Restarts the IDs, at the beginning of a run. */
export function restartIds(): void {
  state = 1;
}

/** The next 32 bits of a small fixed generator (mulberry32). */
function next(): number {
  state = (state + 0x6d2b79f5) | 0;
  let t = state;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return (t ^ (t >>> 14)) >>> 0;
}

/** A version 4 UUID from the generator: random looking, the same every run. */
export function uuid(): `${string}-${string}-${string}-${string}-${string}` {
  const hex = [next(), next(), next(), next()].map((n) => n.toString(16).padStart(8, "0")).join("");
  const variant = ((parseInt(hex[16] as string, 16) & 0x3) | 0x8).toString(16);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}
