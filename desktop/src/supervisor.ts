/**
 * @file Keeps the server running: starts it, starts it again after a crash, and knows its state.
 *
 * A crash starts the server again after 2, 5, then 30 seconds; a fourth crash within ten
 * minutes leaves it failed until someone restarts it. A refusal (folder in use, port
 * busy, a server that can't be started) is told, not retried; a data folder another
 * server already uses means attaching to that server instead, and starting the app's own
 * once that server has gone.
 */

import { type Ready, type Refusal, ServerRefused } from "./server.js";

/** One start of the server. */
export interface Run {
  /** Resolves once the server is ready; rejects with `ServerRefused` if it never is. */
  readonly ready: Promise<Ready>;
  /** Resolves once the server exits. */
  readonly exited: Promise<number | null>;
  stop(): Promise<void>;
}

/** What the server is doing, as the menu shows it. */
export type State =
  | { kind: "starting" }
  | { kind: "running"; ready: Ready }
  | { kind: "attached"; ready: Ready }
  | { kind: "failed"; reason: Exclude<Refusal, "folder-in-use"> | "crashed" | "folder-held" }
  | { kind: "stopping" }
  | { kind: "stopped" };

export interface Clock {
  now(): number;
  wait(ms: number): Promise<void>;
}

export interface SupervisorDeps {
  start(): Run;
  /** The server another program started on the same data folder, if any. */
  findRunning(): Promise<Ready | undefined>;
  clock: Clock;
  onChange(state: State): void;
}

const BACKOFF_MS = [2_000, 5_000, 30_000];
const CRASH_WINDOW_MS = 10 * 60_000;
const CRASH_LIMIT = 4;
/** How often to check that the server attached to still runs. */
const ATTACHED_CHECK_MS = 30_000;

export class Supervisor {
  state: State = { kind: "stopped" };
  private run: Run | undefined;
  private crashes: number[] = [];
  private wanted = false;
  /** Counts attachments, so a check of an earlier one stops once another begins. */
  private attachment = 0;
  /** Stops and starts, one at a time, so two restarts never leave a server running unseen. */
  private queue: Promise<void> = Promise.resolve();
  /** The latest start, until the server is running or refused. */
  private launched: Promise<void> = Promise.resolve();

  constructor(private readonly deps: SupervisorDeps) {}

  /** Start the server, or attach to the one already on the data folder; resolve once it has. */
  async start(): Promise<void> {
    await this.inTurn(() => {
      this.begin();
      return Promise.resolve();
    });
    await this.launched;
  }

  /** Stop a server the app started, and don't start it again. */
  async stop(): Promise<void> {
    await this.inTurn(() => this.end());
  }

  /** Stop the server, then start it again; resolve once it is running, or refused. */
  async restart(): Promise<void> {
    await this.inTurn(async () => {
      await this.end();
      this.begin();
    });
    await this.launched;
  }

  private inTurn(operation: () => Promise<void>): Promise<void> {
    const turn = this.queue.then(operation);
    this.queue = turn.catch(() => undefined);
    return turn;
  }

  private begin(): void {
    this.wanted = true;
    this.crashes = [];
    this.launched = this.launch();
  }

  private async end(): Promise<void> {
    this.wanted = false;
    const run = this.run;
    this.run = undefined;
    if (run !== undefined) {
      this.set({ kind: "stopping" });
      await run.stop();
    }
    this.set({ kind: "stopped" });
  }

  /** Run `work` without waiting; a start that throws rather than refusing leaves the server failed. */
  private inBackground(work: Promise<void>): void {
    work.catch(() => {
      this.set({ kind: "failed", reason: "spawn-failed" });
    });
  }

  private set(state: State): void {
    this.state = state;
    this.deps.onChange(state);
  }

  private async launch(): Promise<void> {
    this.set({ kind: "starting" });
    const run = this.deps.start();
    this.run = run;
    let ready: Ready;
    try {
      ready = await run.ready;
    } catch (error) {
      if (!(error instanceof ServerRefused)) throw error;
      await this.refused(run, error.reason);
      return;
    }
    if (run !== this.run) return;
    this.set({ kind: "running", ready });
    this.inBackground(run.exited.then(() => this.crashed(run)));
  }

  private async refused(run: Run, reason: Refusal): Promise<void> {
    // A start stopped or replaced while starting no longer says what the server does.
    if (run !== this.run) return;
    if (reason === "folder-in-use") {
      const theirs = await this.deps.findRunning();
      if (run !== this.run) return;
      if (theirs !== undefined) {
        this.run = undefined;
        this.set({ kind: "attached", ready: theirs });
        this.inBackground(this.watchAttached());
        return;
      }
    }
    // A server that stopped while starting crashed; a folder held by no server to
    // attach to, as a command holds it for a moment, is tried again the same way.
    // Anything else is told, not retried.
    if (reason === "failed" || reason === "folder-in-use") {
      await this.crashed(run, reason === "folder-in-use" ? "folder-held" : "crashed");
      return;
    }
    this.set({ kind: "failed", reason });
  }

  /** Follow the server attached to, and start the app's own once it has gone. */
  private async watchAttached(): Promise<void> {
    this.attachment += 1;
    const attachment = this.attachment;
    const still = () => this.wanted && this.state.kind === "attached" && attachment === this.attachment;
    while (still()) {
      await this.deps.clock.wait(ATTACHED_CHECK_MS);
      if (!still()) return;
      const theirs = await this.deps.findRunning();
      if (!still()) return;
      if (theirs === undefined) {
        await this.launch();
        return;
      }
      if (this.state.kind === "attached" && !same(this.state.ready, theirs)) {
        this.set({ kind: "attached", ready: theirs });
      }
    }
  }

  /** Start the server again after a wait, or, past the crash limit, fail for `reason`. */
  private async crashed(run: Run, reason: "crashed" | "folder-held" = "crashed"): Promise<void> {
    if (!this.wanted || run !== this.run) return;
    const now = this.deps.clock.now();
    this.crashes = [...this.crashes.filter((at) => now - at < CRASH_WINDOW_MS), now];
    if (this.crashes.length >= CRASH_LIMIT) {
      this.set({ kind: "failed", reason });
      return;
    }
    // Starting again already: the player shows the offline page through the wait.
    this.set({ kind: "starting" });
    await this.deps.clock.wait(BACKOFF_MS[this.crashes.length - 1] ?? BACKOFF_MS.at(-1) ?? 0);
    if (!this.wanted || run !== this.run) return;
    await this.launch();
  }
}

function same(one: Ready, other: Ready): boolean {
  return (
    one.port === other.port &&
    one.pid === other.pid &&
    one.version === other.version &&
    one.dataDir === other.dataDir
  );
}
