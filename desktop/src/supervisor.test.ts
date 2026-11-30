import { describe, expect, it } from "vitest";

import type { Ready } from "./server.js";
import { ServerRefused } from "./server.js";
import { type Run, type State, Supervisor } from "./supervisor.js";

const READY: Ready = { port: 8000, pid: 4242, dataDir: "/Users/a/Music/medleyplay", version: "1.0.0" };

/** One start of the server: it becomes ready, or refuses; later it may exit. */
class FakeRun implements Run {
  private exit: (code: number | null) => void = () => undefined;
  readonly exited = new Promise<number | null>((resolve) => {
    this.exit = resolve;
  });
  stopped = false;

  constructor(readonly ready: Promise<Ready>) {}

  crash(): void {
    this.exit(1);
  }

  stop(): Promise<void> {
    this.stopped = true;
    this.exit(0);
    return Promise.resolve();
  }
}

/** Starts the server as the test says: each call takes the next outcome. */
function starts(...outcomes: (Ready | ServerRefused)[]): {
  start: () => FakeRun;
  runs: FakeRun[];
} {
  const runs: FakeRun[] = [];
  return {
    runs,
    start: () => {
      const outcome = outcomes.shift() ?? READY;
      const run = new FakeRun(
        outcome instanceof ServerRefused ? Promise.reject(outcome) : Promise.resolve(outcome),
      );
      runs.push(run);
      return run;
    },
  };
}

/**
 * A clock the test moves: waits are recorded and finish at once, or, once `hold` is
 * set, only when the test calls `pass`.
 */
class FakeClock {
  time = 0;
  hold = false;
  readonly waits: number[] = [];
  private held: (() => void)[] = [];

  now(): number {
    return this.time;
  }

  wait(ms: number): Promise<void> {
    this.waits.push(ms);
    if (!this.hold) {
      this.time += ms;
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      this.held.push(() => {
        this.time += ms;
        resolve();
      });
    });
  }

  /** Let the waits held so far finish. */
  pass(): void {
    const held = this.held;
    this.held = [];
    for (const finish of held) finish();
  }
}

/** Let the supervisor's promises settle. */
async function settle(): Promise<void> {
  for (let i = 0; i < 20; i += 1) await new Promise((resolve) => setImmediate(resolve));
}

function supervisor(
  server: ReturnType<typeof starts>,
  options: { clock?: FakeClock; running?: Ready | (() => Ready | undefined) } = {},
): { supervisor: Supervisor; states: State[]; clock: FakeClock } {
  const clock = options.clock ?? new FakeClock();
  const states: State[] = [];
  const created = new Supervisor({
    start: server.start,
    findRunning: () =>
      Promise.resolve(typeof options.running === "function" ? options.running() : options.running),
    clock,
    onChange: (state) => states.push(state),
  });
  return { supervisor: created, states, clock };
}

describe("the supervisor", () => {
  it("runs the server it started", async () => {
    const { supervisor: watched, states } = supervisor(starts(READY));

    await watched.start();

    expect(states.map((state) => state.kind)).toEqual(["starting", "running"]);
    expect(watched.state).toEqual({ kind: "running", ready: READY });
  });

  it("starts a crashed server again after 2, 5, then 30 seconds", async () => {
    const server = starts(READY, READY, READY, READY);
    const { supervisor: watched, clock } = supervisor(server);
    await watched.start();

    for (let crash = 0; crash < 3; crash += 1) {
      server.runs.at(-1)?.crash();
      await settle();
      clock.time += 60_000;
    }

    expect(clock.waits).toEqual([2_000, 5_000, 30_000]);
    expect(watched.state.kind).toBe("running");
  });

  it("gives up after a fourth crash within ten minutes", async () => {
    const server = starts(READY, READY, READY, READY);
    const { supervisor: watched } = supervisor(server);
    await watched.start();

    for (let crash = 0; crash < 4; crash += 1) {
      server.runs.at(-1)?.crash();
      await settle();
    }

    expect(watched.state).toEqual({ kind: "failed", reason: "crashed" });
    expect(server.runs).toHaveLength(4);
  });

  it("forgets crashes older than ten minutes", async () => {
    const server = starts(READY, READY, READY, READY, READY);
    const { supervisor: watched, clock } = supervisor(server);
    await watched.start();

    for (let crash = 0; crash < 4; crash += 1) {
      server.runs.at(-1)?.crash();
      await settle();
      clock.time += 11 * 60_000;
    }

    expect(watched.state.kind).toBe("running");
  });

  it("attaches to the server already running on the data folder", async () => {
    const theirs: Ready = { ...READY, pid: 7, version: "0.9.0" };
    const clock = new FakeClock();
    clock.hold = true;
    const server = starts(new ServerRefused("folder-in-use", 10));
    const { supervisor: watched } = supervisor(server, { clock, running: theirs });

    await watched.start();

    expect(watched.state).toEqual({ kind: "attached", ready: theirs });
  });

  it("starts its own server once the one it attached to has stopped", async () => {
    const theirs: Ready = { ...READY, pid: 7, version: "0.9.0" };
    let running: Ready | undefined = theirs;
    const clock = new FakeClock();
    clock.hold = true;
    const server = starts(new ServerRefused("folder-in-use", 10), READY);
    const { supervisor: watched } = supervisor(server, { clock, running: () => running });
    await watched.start();

    running = undefined;
    clock.pass();
    await settle();

    expect(clock.waits).toEqual([30_000]);
    expect(watched.state).toEqual({ kind: "running", ready: READY });
  });

  it("stays attached while the other server still runs", async () => {
    const theirs: Ready = { ...READY, pid: 7, version: "0.9.0" };
    const clock = new FakeClock();
    clock.hold = true;
    const server = starts(new ServerRefused("folder-in-use", 10));
    const { supervisor: watched } = supervisor(server, { clock, running: theirs });
    await watched.start();

    clock.pass();
    await settle();

    expect(clock.waits).toEqual([30_000, 30_000]);
    expect(watched.state).toEqual({ kind: "attached", ready: theirs });
    expect(server.runs).toHaveLength(1);
  });

  it.each([
    ["port-busy", 11],
    ["spawn-failed", null],
  ] as const)("doesn't start a server again that refused as %s", async (reason, code) => {
    const server = starts(new ServerRefused(reason, code));
    const { supervisor: watched, clock } = supervisor(server);

    await watched.start();
    await settle();

    expect(watched.state).toEqual({ kind: "failed", reason });
    expect(server.runs).toHaveLength(1);
    expect(clock.waits).toEqual([]);
  });

  it("doesn't start the server again after being stopped", async () => {
    const server = starts(READY);
    const { supervisor: watched } = supervisor(server);
    await watched.start();

    await watched.stop();
    await settle();

    expect(watched.state).toEqual({ kind: "stopped" });
    expect(server.runs).toHaveLength(1);
    expect(server.runs[0]?.stopped).toBe(true);
  });

  it("ignores how a start it stopped while starting ends", async () => {
    let refuse: (refusal: ServerRefused) => void = () => undefined;
    const first = new FakeRun(
      new Promise<Ready>((_, reject) => {
        refuse = reject;
      }),
    );
    const later = starts(READY);
    let calls = 0;
    const watched = new Supervisor({
      start: () => (calls++ === 0 ? first : later.start()),
      findRunning: () => Promise.resolve(undefined),
      clock: new FakeClock(),
      onChange: () => undefined,
    });
    const starting = watched.start();

    await watched.restart();
    refuse(new ServerRefused("port-busy", 11));
    await starting;
    await settle();

    expect(watched.state).toEqual({ kind: "running", ready: READY });
  });

  it("leaves one server running after two restarts at once", async () => {
    const server = starts(READY, READY, READY);
    const { supervisor: watched } = supervisor(server);
    await watched.start();

    await Promise.all([watched.restart(), watched.restart()]);
    await settle();

    expect(watched.state.kind).toBe("running");
    expect(server.runs.map((run) => run.stopped)).toEqual([true, true, false]);
  });

  it("says it is stopping while the server finishes its Jobs", async () => {
    const server = starts(READY);
    const { supervisor: watched, states } = supervisor(server);
    await watched.start();

    await watched.stop();

    expect(states.map((state) => state.kind)).toEqual(["starting", "running", "stopping", "stopped"]);
  });

  it("says it is starting again as soon as the server crashes", async () => {
    const clock = new FakeClock();
    clock.hold = true;
    const server = starts(READY, READY);
    const { supervisor: watched } = supervisor(server, { clock });
    await watched.start();

    server.runs[0]?.crash();
    await settle();

    expect(clock.waits).toEqual([2_000]);
    expect(watched.state).toEqual({ kind: "starting" });
  });

  it("tries again later when a folder in use has no server to attach to", async () => {
    const server = starts(new ServerRefused("folder-in-use", 10), READY);
    const { supervisor: watched, clock } = supervisor(server);

    await watched.start();
    await settle();

    expect(clock.waits).toEqual([2_000]);
    expect(watched.state).toEqual({ kind: "running", ready: READY });
  });

  it("says another program holds the folder once it stays held through the retries", async () => {
    const held = new ServerRefused("folder-in-use", 10);
    const server = starts(held, held, held, held);
    const { supervisor: watched } = supervisor(server);

    await watched.start();
    await settle();

    expect(watched.state).toEqual({ kind: "failed", reason: "folder-held" });
  });

  it("follows the server attached to when it starts again elsewhere", async () => {
    const theirs: Ready = { ...READY, pid: 7, version: "0.9.0" };
    let running: Ready = theirs;
    const clock = new FakeClock();
    clock.hold = true;
    const server = starts(new ServerRefused("folder-in-use", 10));
    const { supervisor: watched } = supervisor(server, { clock, running: () => running });
    await watched.start();

    running = { ...theirs, pid: 8, port: 8001, version: "1.0.0" };
    clock.pass();
    await settle();

    expect(watched.state).toEqual({ kind: "attached", ready: running });
  });

  it("fails when starting the server again throws rather than refusing", async () => {
    const server = starts(READY);
    let calls = 0;
    const watched = new Supervisor({
      start: () => {
        calls += 1;
        if (calls > 1) throw new Error("spawn EACCES");
        return server.start();
      },
      findRunning: () => Promise.resolve(undefined),
      clock: new FakeClock(),
      onChange: () => undefined,
    });
    await watched.start();

    server.runs[0]?.crash();
    await settle();

    expect(watched.state).toEqual({ kind: "failed", reason: "spawn-failed" });
  });

  it("starts again from failed when asked to restart", async () => {
    const server = starts(new ServerRefused("port-busy", 11), READY);
    const { supervisor: watched } = supervisor(server);
    await watched.start();

    await watched.restart();

    expect(watched.state).toEqual({ kind: "running", ready: READY });
  });
});
