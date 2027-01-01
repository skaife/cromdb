import * as fc from "fast-check";

/**
 * Whether a search finds a program that breaks the property: for the planted
 * faults, which must be found. fc.assert throws when one is found; this says
 * so instead. Only a program that fails counts, not a search that ended
 * another way.
 */
export async function findsFailure<Ts>(property: fc.Property<Ts>, parameters: fc.Parameters<Ts>): Promise<boolean> {
  let found: boolean | undefined;
  await fc.assert(property, {
    ...parameters,
    // Without the default one, which throws for a failure.
    noDefaultPlugins: true,
    plugins: [
      () => ({
        onAllRunsComplete: (details) => {
          found = details.failed && details.counterexample !== null;
        },
      }),
    ],
  });
  if (found === undefined) {
    throw new Error("The search didn't say how it ended");
  }
  return found;
}
