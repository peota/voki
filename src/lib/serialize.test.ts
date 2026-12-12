import { describe, expect, it } from "vitest";
import { serialize } from "./serialize";

/** A store whose reads and writes take a turn of the event loop, like the Tauri store. */
function slowStore() {
  let data: Record<string, unknown> = {};
  const tick = () => new Promise((r) => setTimeout(r, 1));
  return {
    get: async () => {
      await tick();
      return { ...data };
    },
    set: async (next: Record<string, unknown>) => {
      await tick();
      data = next;
    },
    peek: () => data,
  };
}

describe("serialize", () => {
  it("two read-merge-writes queued in the same tick both land", async () => {
    const store = slowStore();
    const write = async (patch: Record<string, unknown>) => store.set({ ...(await store.get()), ...patch });

    // Unqueued, the second write starts from the same snapshot and drops the first
    await Promise.all([write({ a: 1 }), write({ b: 2 })]);
    expect(store.peek()).not.toEqual({ a: 1, b: 2 });

    const queued = serialize();
    const fresh = slowStore();
    const qwrite = (patch: Record<string, unknown>) => queued(async () => fresh.set({ ...(await fresh.get()), ...patch }));
    await Promise.all([qwrite({ a: 1 }), qwrite({ b: 2 })]);
    expect(fresh.peek()).toEqual({ a: 1, b: 2 });
  });

  it("a failed job rejects alone and the queue keeps going", async () => {
    const queued = serialize();
    const order: string[] = [];
    const failed = queued(async () => {
      order.push("first");
      throw new Error("boom");
    });
    const second = queued(async () => {
      order.push("second");
      return 2;
    });
    await expect(failed).rejects.toThrow("boom");
    await expect(second).resolves.toBe(2);
    expect(order).toEqual(["first", "second"]);
  });
});
