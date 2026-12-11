import { describe, it, expect } from "vitest";
import { WriteQueue } from "../write-queue.js";

const S1 = { id: "s1", label: "S1" };
const S2 = { id: "s2", label: "S2" };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("WriteQueue", () => {
  it("runs two writes to one file strictly in order", async () => {
    const q = new WriteQueue();
    const log: string[] = [];
    const a = q.run("A", S1, async () => {
      log.push("a-start");
      await sleep(50);
      log.push("a-end");
    });
    const b = q.run("A", S2, async () => {
      log.push("b-start");
    });
    await Promise.all([a, b]);
    expect(log).toEqual(["a-start", "a-end", "b-start"]);
  });

  it("runs writes to different files concurrently", async () => {
    const q = new WriteQueue();
    const log: string[] = [];
    const a = q.run("A", S1, async () => {
      log.push("a-start");
      await sleep(40);
      log.push("a-end");
    });
    const b = q.run("B", S1, async () => {
      log.push("b-start");
      await sleep(5);
      log.push("b-end");
    });
    await Promise.all([a, b]);
    expect(log.slice(0, 2)).toEqual(["a-start", "b-start"]);
    expect(log.indexOf("b-end")).toBeLessThan(log.indexOf("a-end"));
  });

  it("still runs the next write after one rejects", async () => {
    const q = new WriteQueue();
    const a = q.run("A", S1, async () => {
      throw new Error("boom");
    });
    const b = q.run("A", S2, async () => 7);
    await expect(a).rejects.toThrow("boom");
    expect((await b).value).toBe(7);
  });

  it("notes another session that wrote in the last 5 min, not after", async () => {
    let t = 1_000_000;
    const q = new WriteQueue(() => t);
    const first = await q.run("A", S1, async () => 1);
    expect(first.note).toBeUndefined();
    t += 60_000;
    const second = await q.run("A", S2, async () => 2);
    expect(second.note).toBe("Also edited by S1 in the last 5 min.");
    expect(q.recentWriters("A", "s2", 1_000_000 + 300_000)).toEqual(["S1"]);
    expect(q.recentWriters("A", "s2", 1_000_000 + 300_001)).toEqual([]);
    expect(q.recentWriters("B", "s2")).toEqual([]);
  });

  it("busy() is true while a write is queued or running", async () => {
    const q = new WriteQueue();
    expect(q.busy()).toBe(false);
    const a = q.run("A", S1, () => sleep(30));
    const b = q.run("A", S2, async () => {});
    expect(q.busy()).toBe(true);
    await a;
    expect(q.busy()).toBe(true);
    await b;
    expect(q.busy()).toBe(false);
  });

  it("keys writers by session id: two sessions with one label see each other", async () => {
    const q = new WriteQueue();
    const a = { id: "x1", label: "Claude Code" };
    const b = { id: "x2", label: "Claude Code" };
    expect((await q.run("A", a, async () => 1)).note).toBeUndefined();
    expect((await q.run("A", a, async () => 1)).note).toBeUndefined(); // same session
    expect((await q.run("A", b, async () => 1)).note).toBe(
      "Also edited by another Claude Code session in the last 5 min."
    );
  });

  it("records a writer only when the write succeeded", async () => {
    const q = new WriteQueue();
    await expect(
      q.run("A", S1, async () => {
        throw new Error("x");
      })
    ).rejects.toThrow();
    await q.run("A", S1, async () => ({ success: false }), { succeeded: (v) => v.success });
    expect((await q.run("A", S2, async () => 1)).note).toBeUndefined();
  });

  it("drops a queued write whose caller aborted, and never runs it", async () => {
    const q = new WriteQueue();
    const ran: string[] = [];
    const first = q.run("A", S1, async () => {
      await sleep(40);
      ran.push("first");
    });
    const ac = new AbortController();
    const second = q.run(
      "A",
      S2,
      async () => {
        ran.push("second");
      },
      { signal: ac.signal }
    );
    ac.abort();
    await expect(second).rejects.toThrow(/nothing ran/);
    await first;
    await sleep(10);
    expect(ran).toEqual(["first"]);
    expect(q.busy()).toBe(false);
  });

  it("rejects a write that waited past its deadline, naming the writes ahead", async () => {
    const q = new WriteQueue();
    const ran: string[] = [];
    const first = q.run("A", S1, async () => {
      await sleep(80);
    });
    const second = q.run(
      "A",
      S2,
      async () => {
        ran.push("second");
      },
      { waitMs: 20 }
    );
    await expect(second).rejects.toThrow(/Nothing was sent.*1 other write ahead/);
    await first;
    await sleep(10);
    expect(ran).toEqual([]);
    expect(q.busy()).toBe(false);
  });

  it("answers the caller at once but holds the slot until a held promise settles", async () => {
    const q = new WriteQueue();
    let finish: () => void = () => {};
    const late = new Promise<void>((r) => (finish = r));
    const a = q.run("A", S1, async (hold) => {
      hold(late);
      throw new Error("gave up");
    });
    const ran: string[] = [];
    const b = q.run("A", S2, async () => {
      ran.push("b");
    });
    await expect(a).rejects.toThrow("gave up");
    await sleep(10);
    expect(ran).toEqual([]);
    expect(q.busy()).toBe(true);
    finish();
    await b;
    expect(ran).toEqual(["b"]);
    expect(q.busy()).toBe(false);
  });
});
