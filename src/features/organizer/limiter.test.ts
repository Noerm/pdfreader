import { describe, expect, it } from 'vitest';

import { createLimiter } from './limiter';

const tick = () => new Promise<void>((r) => setTimeout(r, 0));

describe('createLimiter', () => {
  it('never runs more than max tasks, even when a task arrives as another finishes', async () => {
    // The race: a task submitted between a finishing task's `finally` and the waiter resuming.
    // Try several microtask offsets so the submission lands inside that window.
    for (let offset = 0; offset < 6; offset++) {
      const limited = createLimiter(1);
      let running = 0;
      let peak = 0;
      const releases: (() => void)[] = [];
      const task = () =>
        limited(async () => {
          running++;
          peak = Math.max(peak, running);
          await new Promise<void>((r) => releases.push(r));
          running--;
        });

      const all = [task(), task()];
      await tick();
      releases.shift()!();
      for (let i = 0; i < offset; i++) await Promise.resolve();
      all.push(task());
      await tick();
      while (releases.length) {
        releases.shift()!();
        await tick();
      }
      await Promise.all(all);
      expect(peak, `offset ${offset}`).toBe(1);
      expect(running).toBe(0);
    }
  });

  it('runs waiting tasks in FIFO order and frees the slot after a failure', async () => {
    const limited = createLimiter(1);
    const order: number[] = [];
    const failing = limited(async () => {
      order.push(0);
      throw new Error('boom');
    });
    const rest = [1, 2, 3].map((n) => limited(async () => void order.push(n)));
    await expect(failing).rejects.toThrow('boom');
    await Promise.all(rest);
    expect(order).toEqual([0, 1, 2, 3]);
  });
});
