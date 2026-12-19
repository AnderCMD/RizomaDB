import { EventEmitter } from "node:events";
import { describe, expect, it, vi } from "vitest";

// Bun (the extension host of some VS Code forks) gives a forked child an IPC channel without ref()/unref().
// This fake reproduces that shape: the worker must still start and answer.
class BunLikeChild extends EventEmitter {
  channel = {};
  unref() { /* Bun has this one */ }
  exitCode: number | null = null;
  signalCode: string | null = null;
  send(m: { id: number; op: string }) {
    const result = m.op === "connect" ? { target: 1, serverInfo: { product: "fake", version: "0" }, capabilities: {} } : undefined;
    queueMicrotask(() => this.emit("message", { id: m.id, ok: true, result }));
    return true;
  }
  kill() { this.exitCode = 0; queueMicrotask(() => this.emit("exit", 0, null)); return true; }
}

vi.mock("node:child_process", () => ({ fork: () => new BunLikeChild() }));

const plugin = { id: "fake", capabilities: { cancelQuery: true }, quoteIdent: (n: string) => n } as never;

describe("worker on a runtime whose IPC channel has no unref()", () => {
  it("connects instead of throwing", async () => {
    const { workerDriver } = await import("./workerDriver.js");
    const conn = await workerDriver(plugin, "unused.cjs").connect({ path: ":memory:" } as never, {} as never);
    expect(conn.serverInfo.product).toBe("fake");
  });
});
