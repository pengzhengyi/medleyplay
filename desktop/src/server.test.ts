import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";

import { describe, expect, it } from "vitest";

import {
  type Child,
  FOLDER_IN_USE,
  PORT_BUSY,
  readyLine,
  runningServer,
  ServerProcess,
} from "./server.js";

/** A child process the test controls: what it prints, and when and how it exits. */
class FakeChild extends EventEmitter implements Child {
  readonly stdin = new PassThrough();
  readonly stdout = new PassThrough();
  readonly pid = 4242;
  exitCode: number | null = null;
  signalCode: NodeJS.Signals | null = null;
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

  /** End as a signal ends it, with no exit code. */
  die(signal: NodeJS.Signals): void {
    this.signalCode = signal;
    this.emit("exit", null, signal);
  }

  /** Fail to start, as a program missing or not executable does: an error, and no exit. */
  failToSpawn(): void {
    this.emit("error", Object.assign(new Error("spawn python3 ENOENT"), { code: "ENOENT" }));
  }

  kill(): boolean {
    this.killed = true;
    this.exit(137);
    return true;
  }
}

const READY_FIELDS = {
  ready: true,
  port: 8000,
  pid: 4242,
  data_dir: "/Users/a/Music/medleyplay",
  version: "0.0.0",
};
const READY = JSON.stringify(READY_FIELDS);

describe("the ready line", () => {
  it("is the server's JSON line saying it is ready", () => {
    expect(readyLine(READY)).toEqual({
      port: 8000,
      pid: 4242,
      dataDir: "/Users/a/Music/medleyplay",
      version: "0.0.0",
    });
  });

  it("names the server's log file when it captures one", () => {
    const line = JSON.stringify({ ...READY_FIELDS, log: "/tmp/medleyplay-501-ab/server.log" });

    expect(readyLine(line)?.log).toBe("/tmp/medleyplay-501-ab/server.log");
  });

  it("names no log file for a server that captures none", () => {
    expect(readyLine(JSON.stringify({ ...READY_FIELDS, log: null }))).not.toHaveProperty("log");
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

  it("that can't be started refuses as spawn-failed instead of waiting forever", async () => {
    const child = new FakeChild();
    const server = new ServerProcess(() => child);

    const ready = server.start();
    child.failToSpawn();

    await expect(ready).rejects.toMatchObject({ reason: "spawn-failed", exitCode: null });
    await expect(server.whenExited()).resolves.toBeNull();
  });

  it("keeps reading what it prints after its ready line, so its output never fills up", async () => {
    const child = new FakeChild();
    const server = new ServerProcess(() => child);
    const ready = server.start();
    child.print(READY);
    await ready;

    child.stdout.write("x".repeat(256 * 1024));
    await new Promise((resolve) => setImmediate(resolve));

    expect(child.stdout.readableLength).toBe(0);
  });

  it("that a signal ended is stopped without writing to its closed input", async () => {
    const child = new FakeChild();
    const server = new ServerProcess(() => child);
    const ready = server.start();
    child.print(READY);
    await ready;
    child.die("SIGKILL");

    const stopped = await server.stop(15_000);

    expect(stopped).toBeNull();
    expect(child.stdin.writableEnded).toBe(false);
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

/** What `server info --json` prints for a server started from a terminal. */
const INFO = `{"schema": 1, "data_dir": "/Users/a/Music/medleyplay", "name": "official", "id": 50,
  "pid": 43181, "version": "0.9.0", "host": "127.0.0.1", "port": 8000, "background": true,
  "account_api": true, "captured": true, "state": "ready", "launch": "detached"}`;

describe("the server already running on the data folder", () => {
  it("is read from what server info prints", () => {
    expect(runningServer(INFO)).toEqual({
      port: 8000,
      pid: 43181,
      dataDir: "/Users/a/Music/medleyplay",
      version: "0.9.0",
    });
  });

  it.each([
    ["a server that is stopping", INFO.replace('"ready"', '"stopping"')],
    ["a server with no port", INFO.replace('"port": 8000', '"port": null')],
    ["a message rather than JSON", "No verifiable server answered for this folder."],
  ])("is unknown for %s", (_, text) => {
    expect(runningServer(text)).toBeUndefined();
  });
});
