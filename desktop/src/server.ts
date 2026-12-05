/**
 * @file The medleyplay server as a child of the app: started, known ready, and stopped.
 *
 * The server says it is ready with one JSON line on its standard output
 * (`server run --announce-ready`), and stops on its own once its standard input
 * closes (`--stop-on-stdin-close`), so a quitting or crashing app never leaves it
 * running.
 */

import type { EventEmitter } from "node:events";
import { createInterface } from "node:readline";
import type { Readable, Writable } from "node:stream";

/** The server's exit code for a data folder another server or operation is using. */
export const FOLDER_IN_USE = 10;
/** The server's exit code for a port another program holds. */
export const PORT_BUSY = 11;

/** What the server's ready line says. */
export interface Ready {
  port: number;
  pid: number;
  dataDir: string;
  version: string;
  /** The file the server captures its messages in, when it captures them. */
  log?: string;
}

/** Why a server stopped before it was ready, or never started. */
export type Refusal = "folder-in-use" | "port-busy" | "failed" | "spawn-failed";

/** A server that exited before it was ready, and why. */
export class ServerRefused extends Error {
  constructor(
    readonly reason: Refusal,
    readonly exitCode: number | null,
  ) {
    super(`The medleyplay server stopped before it was ready (${reason}, exit ${String(exitCode)}).`);
  }
}

/** The parts of a child process the app uses. */
export interface Child extends EventEmitter {
  readonly stdin: Writable | null;
  readonly stdout: Readable | null;
  readonly pid?: number | undefined;
  readonly exitCode: number | null;
  readonly signalCode: NodeJS.Signals | null;
  kill(signal?: NodeJS.Signals): boolean;
}

/** Return the JSON object `text` holds, or `undefined` for anything else. */
function objectIn(text: string): Record<string, unknown> | undefined {
  try {
    const parsed: unknown = JSON.parse(text);
    return typeof parsed === "object" && parsed !== null ? (parsed as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

/** Return the server `fields` describe, if they name all it needs. */
function serverIn(fields: Record<string, unknown>): Ready | undefined {
  const { port, pid, data_dir: dataDir, version, log } = fields;
  if (
    typeof port !== "number" ||
    typeof pid !== "number" ||
    typeof dataDir !== "string" ||
    typeof version !== "string"
  ) {
    return undefined;
  }
  return { port, pid, dataDir, version, ...(typeof log === "string" ? { log } : {}) };
}

/** Return what a line of the server's output says if it is the ready line. */
export function readyLine(line: string): Ready | undefined {
  const fields = objectIn(line);
  return fields?.ready === true ? serverIn(fields) : undefined;
}

/**
 * Return the server `server info --json` describes, if it is ready to be used.
 *
 * A server that is stopping, or listens on no TCP port, is no server to attach to.
 */
export function runningServer(text: string): Ready | undefined {
  const fields = objectIn(text);
  return fields?.state === "ready" ? serverIn(fields) : undefined;
}

function refusalOf(code: number | null): Refusal {
  if (code === FOLDER_IN_USE) return "folder-in-use";
  if (code === PORT_BUSY) return "port-busy";
  return "failed";
}

/** One run of the server, from start to exit. */
export class ServerProcess {
  private child: Child | undefined;
  private exited: Promise<number | null> | undefined;

  constructor(private readonly spawnServer: () => Child) {}

  /** Start the server, and resolve once it says it is ready. */
  start(): Promise<Ready> {
    const child = this.spawnServer();
    this.child = child;
    // Writing to the input of a server that has just died fails; its exit says why.
    child.stdin?.on("error", () => undefined);
    let spawnFailed = false;
    this.exited = new Promise((resolve) => {
      child.once("exit", (code: number | null) => {
        resolve(code);
      });
      // A program that can't be started emits an error and may never exit.
      child.once("error", () => {
        spawnFailed = true;
        resolve(null);
      });
    });
    return new Promise<Ready>((resolve, reject) => {
      const output = child.stdout;
      if (output !== null) {
        const lines = createInterface({ input: output });
        lines.on("line", (line) => {
          const ready = readyLine(line);
          if (ready !== undefined) {
            lines.close();
            // Keep draining what it prints later, so a full pipe never blocks it.
            output.resume();
            resolve(ready);
          }
        });
      }
      void this.exited?.then((code) => {
        reject(new ServerRefused(spawnFailed ? "spawn-failed" : refusalOf(code), code));
      });
    });
  }

  /** Resolve with the exit code once the server exits, however it ends. */
  whenExited(): Promise<number | null> {
    return this.exited ?? Promise.resolve(null);
  }

  /** Close the server's input, so it stops; kill it if it hasn't exited within `graceMs`. */
  async stop(graceMs: number): Promise<number | null> {
    const child = this.child;
    if (child === undefined || this.exited === undefined) return null;
    if (child.exitCode !== null || child.signalCode !== null) return child.exitCode;
    child.stdin?.end();
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<"late">((resolve) => {
      timer = setTimeout(() => {
        resolve("late");
      }, graceMs);
    });
    const ended = await Promise.race([this.exited, late]);
    clearTimeout(timer);
    if (ended !== "late") return ended;
    child.kill("SIGKILL");
    return this.exited;
  }
}
