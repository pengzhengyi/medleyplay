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

/** A clock the test moves: waits finish at once and are recorded. */
class FakeClock {
  time = 0;
  readonly waits: number[] = [];

  now(): number {
    return this.time;
  }

  wait(ms: number): Promise<void> {
    this.waits.push(ms);
    this.time += ms;
    return Promise.resolve();
  }
}

/** Let the supervisor's promises settle. */
async function settle(): Promise<void> {
  for (let i = 0; i < 20; i += 1) await new Promise((resolve) => setImmediate(resolve));
}

function supervisor(
  server: ReturnType<typeof starts>,
  options: { clock?: FakeClock; running?: Ready } = {},
): { supervisor: Supervisor; states: State[]; clock: FakeClock } {
  const clock = options.clock ?? new FakeClock();
  const states: State[] = [];
  const created = new Supervisor({
    start: server.start,
    findRunning: () => Promise.resolve(options.running),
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
    const server = starts(new ServerRefused("folder-in-use", 10));
    const { supervisor: watched } = supervisor(server, { running: theirs });

    await watched.start();

    expect(watched.state).toEqual({ kind: "attached", ready: theirs });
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

  it("starts again from failed when asked to restart", async () => {
    const server = starts(new ServerRefused("port-busy", 11), READY);
    const { supervisor: watched } = supervisor(server);
    await watched.start();

    await watched.restart();

    expect(watched.state).toEqual({ kind: "running", ready: READY });
  });
});
