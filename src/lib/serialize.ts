/**
 * Runs async jobs one at a time, in the order they were queued. A job that
 * fails rejects its own promise but never stops the ones after it.
 *
 * Used for read-merge-write on settings.json: two writes queued in the same
 * tick would otherwise both read the same snapshot, and the second would undo the first.
 */
export function serialize(): <T>(job: () => Promise<T>) => Promise<T> {
  let tail: Promise<unknown> = Promise.resolve();
  return <T>(job: () => Promise<T>): Promise<T> => {
    const run = tail.then(job);
    tail = run.catch(() => {});
    return run;
  };
}
