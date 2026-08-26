export function createCoalescedRunner(task: () => Promise<void>): () => Promise<void> {
  let requested = false;
  let active: Promise<void> | undefined;

  return function run(): Promise<void> {
    requested = true;
    if (!active) {
      active = (async () => {
        let failed = false;
        let firstError: unknown;

        do {
          requested = false;
          try {
            await task();
          } catch (error) {
            if (!failed) firstError = error;
            failed = true;
          }
        } while (requested);

        if (failed) throw firstError;
      })().finally(() => {
        active = undefined;
      });
    }
    return active;
  };
}
