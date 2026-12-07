/** Keep the newest hover sample for the next paint; ending a gesture invalidates any queued sample. */
export function latestFrame<T>(
  schedule: (paint: () => void) => number,
  cancel: (handle: number) => void,
  paint: (sample: T) => void,
) {
  let sample: { value: T } | null = null;
  let handle: number | null = null;
  let generation = 0;
  return {
    move(value: T): void {
      sample = { value };
      if (handle !== null) return;
      const scheduled = generation;
      handle = schedule(() => {
        if (scheduled !== generation) return;
        handle = null;
        const next = sample;
        sample = null;
        if (next) paint(next.value);
      });
    },
    reset(): void {
      generation++;
      if (handle !== null) cancel(handle);
      handle = null;
      sample = null;
    },
  };
}
