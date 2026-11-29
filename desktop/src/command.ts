/**
 * @file The command line that starts the server, packaged or during development.
 */

import { delimiter, join } from "node:path";

/** Where the server comes from: the app's own resources, or a checkout run through uv. */
export type Runtime = { packaged: string } | { development: string; scratch: string };

export interface CommandOptions {
  runtime: Runtime;
  port: number;
  /** Whether the server listens on the network, not only on this computer. */
  shared: boolean;
  /** A data folder the person chose; otherwise the server's own default. */
  dataDir?: string;
  environment: Record<string, string | undefined>;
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

/** Return how to start the server. */
export function serverCommand(options: CommandOptions): Command {
  const { runtime, port, shared, environment } = options;
  const listen = ["--host", shared ? "0.0.0.0" : "127.0.0.1", "--port", String(port)];
  // Bytecode is compiled into the app when it is built; nothing writes into the app later.
  const quiet = { PYTHONDONTWRITEBYTECODE: "1", PYTHONNOUSERSITE: "1" };
  if ("packaged" in runtime) {
    const folder = options.dataDir === undefined ? [] : ["--data-dir", options.dataDir];
    const path = [join(runtime.packaged, "ffmpeg"), environment.PATH]
      .filter((part) => part !== undefined && part !== "")
      .join(delimiter);
    return {
      file: join(runtime.packaged, "python", "bin", "python3"),
      args: [...RUN, ...listen, ...folder],
      env: { ...environment, PATH: path, ...quiet },
    };
  }
  // During development the server never touches real data.
  return {
    file: "uv",
    args: [
      "run",
      "--project",
      runtime.development,
      "python",
      ...RUN,
      ...listen,
      "--data-dir",
      options.dataDir ?? runtime.scratch,
    ],
    env: { ...environment, ...quiet },
  };
}
