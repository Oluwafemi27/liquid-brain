export interface DependentStep {
  id: string;
  dependsOn: string[];
}

/** Return topological execution waves while rejecting malformed or cyclic plans. */
export function planExecutionLayers<T extends DependentStep>(steps: T[]): T[][] {
  const byId = new Map(steps.map((step) => [step.id, step]));
  if (byId.size !== steps.length) throw new Error("Plan contains duplicate step ids.");

  for (const step of steps) {
    for (const dependency of step.dependsOn) {
      if (dependency === step.id || !byId.has(dependency)) {
        throw new Error(`Step "${step.id}" has an invalid dependency "${dependency}".`);
      }
    }
  }

  const pending = new Set(steps.map((step) => step.id));
  const completed = new Set<string>();
  const layers: T[][] = [];
  while (pending.size) {
    const ready = steps.filter(
      (step) =>
        pending.has(step.id) && step.dependsOn.every((dependency) => completed.has(dependency)),
    );
    if (!ready.length) throw new Error("Plan contains a dependency cycle.");
    layers.push(ready);
    for (const step of ready) {
      pending.delete(step.id);
      completed.add(step.id);
    }
  }
  return layers;
}
