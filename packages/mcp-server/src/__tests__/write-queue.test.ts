import { describe, it, expect } from "vitest";
import { WriteQueue } from "../write-queue.js";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("WriteQueue", () => {
  it("runs two writes to one file strictly in order", async () => {
    const q = new WriteQueue();
    const log: string[] = [];
    const a = q.run("A", "S1", async () => {
      log.push("a-start");
      await sleep(50);
      log.push("a-end");
    });
    const b = q.run("A", "S2", async () => {
      log.push("b-start");
    });
    await Promise.all([a, b]);
    expect(log).toEqual(["a-start", "a-end", "b-start"]);
  });

  it("does not make a read wait (reads bypass the queue)", async () => {
    const q = new WriteQueue();
    const log: string[] = [];
    const w = q.run("A", "S1", async () => {
      await sleep(50);
      log.push("write");
    });
    const read = (async () => {
      await sleep(5);
      log.push("read"); // a read never goes through run()
    })();
    await Promise.all([w, read]);
    expect(log).toEqual(["read", "write"]);
  });

  it("runs writes to different files concurrently", async () => {
    const q = new WriteQueue();
    const log: string[] = [];
    const a = q.run("A", "S1", async () => {
      log.push("a-start");
      await sleep(40);
      log.push("a-end");
    });
    const b = q.run("B", "S1", async () => {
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
    const a = q.run("A", "S1", async () => {
      throw new Error("boom");
    });
    const b = q.run("A", "S2", async () => 7);
    await expect(a).rejects.toThrow("boom");
    expect((await b).value).toBe(7);
  });

  it("notes another session that wrote in the last 5 min, not after", async () => {
    let t = 1_000_000;
    const q = new WriteQueue(() => t);
    const first = await q.run("A", "S1", async () => 1);
    expect(first.note).toBeUndefined();
    t += 60_000;
    const second = await q.run("A", "S2", async () => 2);
    expect(second.note).toBe("Also edited by S1 in the last 5 min.");
    expect(q.recentWriters("A", "S2", 1_000_000 + 300_000)).toEqual(["S1"]);
    expect(q.recentWriters("A", "S2", 1_000_000 + 300_001)).toEqual([]);
    expect(q.recentWriters("B", "S2")).toEqual([]);
  });

  it("busy() is true while a write is queued or running", async () => {
    const q = new WriteQueue();
    expect(q.busy()).toBe(false);
    const a = q.run("A", "S1", () => sleep(30));
    const b = q.run("A", "S2", async () => {});
    expect(q.busy()).toBe(true);
    await a;
    expect(q.busy()).toBe(true);
    await b;
    expect(q.busy()).toBe(false);
  });
});
