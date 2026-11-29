import { describe, expect, it } from "vitest";

import { serverCommand } from "./command.js";

const RUN = [
  "-m",
  "medleyplay",
  "server",
  "run",
  "--stop-on-stdin-close",
  "--announce-ready",
  "--capture-log",
];

describe("the command that starts the server", () => {
  it("runs the app's own Python, with its FFmpeg first on the path", () => {
    const command = serverCommand({
      runtime: { packaged: "/Applications/medleyplay.app/Contents/Resources" },
      port: 8000,
      shared: false,
      environment: { PATH: "/usr/bin:/bin", HOME: "/Users/a" },
    });

    expect(command).toEqual({
      file: "/Applications/medleyplay.app/Contents/Resources/python/bin/python3",
      args: [...RUN, "--host", "127.0.0.1", "--port", "8000"],
      env: {
        PATH: "/Applications/medleyplay.app/Contents/Resources/ffmpeg:/usr/bin:/bin",
        HOME: "/Users/a",
        PYTHONDONTWRITEBYTECODE: "1",
        PYTHONNOUSERSITE: "1",
      },
    });
  });

  it("runs the checkout's server through uv during development, on a scratch data folder", () => {
    const command = serverCommand({
      runtime: { development: "/src/medleyplay", scratch: "/tmp/medleyplay-desktop" },
      port: 8123,
      shared: false,
      environment: { PATH: "/usr/bin" },
    });

    expect(command).toEqual({
      file: "uv",
      args: [
        "run",
        "--project",
        "/src/medleyplay",
        "python",
        ...RUN,
        "--host",
        "127.0.0.1",
        "--port",
        "8123",
        "--data-dir",
        "/tmp/medleyplay-desktop",
      ],
      env: { PATH: "/usr/bin", PYTHONDONTWRITEBYTECODE: "1", PYTHONNOUSERSITE: "1" },
    });
  });

  it("listens on every interface once sharing on the network is on", () => {
    const { args } = serverCommand({
      runtime: { packaged: "/r" },
      port: 8000,
      shared: true,
      environment: {},
    });

    expect(args).toEqual([...RUN, "--host", "0.0.0.0", "--port", "8000"]);
  });

  it("passes a data folder only when one was chosen", () => {
    const { args } = serverCommand({
      runtime: { packaged: "/r" },
      port: 8000,
      shared: false,
      dataDir: "/Volumes/Music/medleyplay",
      environment: {},
    });

    expect(args.slice(-2)).toEqual(["--data-dir", "/Volumes/Music/medleyplay"]);
  });
});
