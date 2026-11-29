import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";

import { describe, expect, it } from "vitest";

import { type Child, FOLDER_IN_USE, PORT_BUSY, readyLine, ServerProcess } from "./server.js";

/** A child process the test controls: what it prints, and when and how it exits. */
class FakeChild extends EventEmitter implements Child {
  readonly stdin = new PassThrough();
  readonly stdout = new PassThrough();
  readonly pid = 4242;
  exitCode: number | null = null;
  inputClosed = false;
  killed = false;

  constructor() {
    super();
    this.stdin.on("finish", () => {
      this.inputClosed = true;
    });
  }

  print(line: string): void {
    this.stdout.write(`${line}\n`);
  }

  exit(code: number): void {
    this.exitCode = code;
    this.emit("exit", code, null);
  }

  kill(): boolean {
    this.killed = true;
    this.exit(137);
    return true;
  }
}

const READY = `{"ready": true, "port": 8000, "pid": 4242, "data_dir": "/Users/a/Music/medleyplay", "version": "0.0.0"}`;

describe("the ready line", () => {
  it("is the server's JSON line saying it is ready", () => {
    expect(readyLine(READY)).toEqual({
      port: 8000,
      pid: 4242,
      dataDir: "/Users/a/Music/medleyplay",
      version: "0.0.0",
    });
  });

  it.each([
    ["any other output", "INFO:     Started server process [4242]"],
    ["JSON that isn't the ready line", `{"ready": false}`],
    ["a ready line missing its port", `{"ready": true, "pid": 1, "data_dir": "/", "version": "1"}`],
  ])("is not %s", (_, line) => {
    expect(readyLine(line)).toBeUndefined();
  });
});

describe("a server the app starts", () => {
  it("is ready once it prints its ready line", async () => {
    const child = new FakeChild();
    const server = new ServerProcess(() => child);

    const ready = server.start();
    child.print("Using /Users/a/Music/medleyplay.");
    child.print(READY);

    await expect(ready).resolves.toMatchObject({ port: 8000, pid: 4242 });
  });

  it.each([
    [FOLDER_IN_USE, "folder-in-use"],
    [PORT_BUSY, "port-busy"],
    [1, "failed"],
  ] as const)("that exits with %i before it is ready, refuses as %s", async (code, reason) => {
    const child = new FakeChild();
    const server = new ServerProcess(() => child);

    const ready = server.start();
    child.exit(code);

    await expect(ready).rejects.toMatchObject({ reason, exitCode: code });
  });

  it("stops by closing its input, then waits for it to exit", async () => {
    const child = new FakeChild();
    const server = new ServerProcess(() => child);
    const ready = server.start();
    child.print(READY);
    await ready;

    const stopped = server.stop(15_000);
    await new Promise((resolve) => setImmediate(resolve));
    expect(child.inputClosed).toBe(true);
    child.exit(0);

    await expect(stopped).resolves.toBe(0);
    expect(child.killed).toBe(false);
  });

  it("is killed when it doesn't exit in time after its input closes", async () => {
    const child = new FakeChild();
    const server = new ServerProcess(() => child);
    const ready = server.start();
    child.print(READY);
    await ready;

    const stopped = await server.stop(10);

    expect(child.killed).toBe(true);
    expect(stopped).toBe(137);
  });
});
