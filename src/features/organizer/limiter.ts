/**
 * Runs at most `max` tasks at once; the rest wait in FIFO order. A finishing task hands its
 * slot straight to the next waiter, so a task arriving at that moment can't jump the queue
 * and push the count over `max`.
 */
export function createLimiter(max: number) {
  let active = 0;
  const waiting: (() => void)[] = [];
  return async function limited<T>(task: () => Promise<T>): Promise<T> {
    if (active < max) active++;
    // The slot is handed over by the finishing task; `active` stays counted for us.
    else await new Promise<void>((resolve) => waiting.push(resolve));
    try {
      return await task();
    } finally {
      const next = waiting.shift();
      if (next) next();
      else active--;
    }
  };
}
