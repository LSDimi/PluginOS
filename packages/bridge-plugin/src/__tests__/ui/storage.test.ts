// @vitest-environment happy-dom
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { getPreferredAgent, setPreferredAgent, getLastPort, setLastPort } from "../../ui/storage";

// Node 25 ships its own global localStorage (Web Storage on by default), which
// shadows happy-dom's and throws without --localstorage-file. Give each test a
// plain in-memory Storage so the wrapper is tested the same on every Node version.
class MemoryStorage implements Storage {
  private items = new Map<string, string>();
  get length(): number {
    return this.items.size;
  }
  clear(): void {
    this.items.clear();
  }
  getItem(key: string): string | null {
    return this.items.has(key) ? (this.items.get(key) as string) : null;
  }
  key(index: number): string | null {
    return Array.from(this.items.keys())[index] ?? null;
  }
  removeItem(key: string): void {
    this.items.delete(key);
  }
  setItem(key: string, value: string): void {
    this.items.set(key, String(value));
  }
}

describe("storage wrapper", () => {
  beforeEach(() => {
    vi.stubGlobal("localStorage", new MemoryStorage());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("returns null when no preferred agent set", () => {
    expect(getPreferredAgent()).toBeNull();
  });

  it("persists preferred agent", () => {
    setPreferredAgent("claude-code");
    expect(getPreferredAgent()).toBe("claude-code");
  });

  it("rejects invalid agent values", () => {
    window.localStorage.setItem("pluginos.preferredAgent", "garbage");
    expect(getPreferredAgent()).toBeNull();
  });

  it("persists last port", () => {
    setLastPort(9503);
    expect(getLastPort()).toBe(9503);
  });

  it("returns null when last port is non-numeric", () => {
    window.localStorage.setItem("pluginos.lastConnectedPort", "abc");
    expect(getLastPort()).toBeNull();
  });
});
