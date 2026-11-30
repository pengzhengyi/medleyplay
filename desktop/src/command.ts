/**
 * @file The command line that starts the server, packaged or during development.
 */

import { delimiter, join } from "node:path";

/** Where the server comes from: the app's own resources, or a checkout run through uv. */
export type Runtime = { packaged: string } | { development: string; scratch: string };

interface PythonOptions {
  runtime: Runtime;
  /** A data folder the person chose; otherwise the server's own default. */
  dataDir?: string;
  environment: Record<string, string | undefined>;
}

export interface CommandOptions extends PythonOptions {
  port: number;
  /** Whether the server listens on the network, not only on this computer. */
  shared: boolean;
}

export interface Command {
  file: string;
  args: string[];
  env: Record<string, string | undefined>;
}

const RUN = [
  "-m",
  "medleyplay",
  "server",
  "run",
  "--stop-on-stdin-close",
  "--announce-ready",
  "--capture-log",
];
const INFO = ["-m", "medleyplay", "server", "info", "--json"];

/**
 * Return how to run the app's Python with `args`, then the data folder.
 *
 * Packaged, it is the app's own Python with the app's FFmpeg first on the path.
 * During development it is the checkout's, through uv, on a scratch data folder, so
 * a developer's run never touches real data.
 */
export function pythonCommand(options: PythonOptions, args: readonly string[]): Command {
  const { runtime, environment } = options;
  // Bytecode is compiled into the app when it is built; nothing writes into the app later.
  const quiet = { PYTHONDONTWRITEBYTECODE: "1", PYTHONNOUSERSITE: "1" };
  if ("packaged" in runtime) {
    const folder = options.dataDir === undefined ? [] : ["--data-dir", options.dataDir];
    const path = [join(runtime.packaged, "ffmpeg"), environment.PATH]
      .filter((part) => part !== undefined && part !== "")
      .join(delimiter);
    return {
      file: join(runtime.packaged, "python", "bin", "python3"),
      args: [...args, ...folder],
      env: { ...environment, PATH: path, ...quiet },
    };
  }
  return {
    file: "uv",
    args: [
      "run",
      "--project",
      runtime.development,
      "python",
      ...args,
      "--data-dir",
      options.dataDir ?? runtime.scratch,
    ],
    env: { ...environment, ...quiet },
  };
}

/** Return how to start the server. */
export function serverCommand(options: CommandOptions): Command {
  const listen = ["--host", options.shared ? "0.0.0.0" : "127.0.0.1", "--port", String(options.port)];
  return pythonCommand(options, [...RUN, ...listen]);
}

/** Return how to ask about the server already running on the data folder. */
export function infoCommand(options: PythonOptions): Command {
  return pythonCommand(options, INFO);
}
