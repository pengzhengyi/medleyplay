/** @file Serve the built player and synthetic media without a Python host or API proxy. */

import { writeFile } from "node:fs/promises";
import { resolve } from "node:path";

import { defineConfig } from "vite";

import { COMPATIBILITY_AUDIO, COMPATIBILITY_CLIENT } from "./fixtures";

export default defineConfig({
  build: { outDir: COMPATIBILITY_CLIENT },
  plugins: [
    {
      name: "compatibility-audio",
      async configurePreviewServer({ config }) {
        await writeFile(
          resolve(config.root, config.build.outDir, COMPATIBILITY_AUDIO.name),
          silence(),
        );
      },
    },
  ],
});

function silence(): Buffer {
  const rate = 8000;
  const size = rate * COMPATIBILITY_AUDIO.seconds;
  const audio = Buffer.alloc(44 + size);
  audio.write("RIFF", 0);
  audio.writeUInt32LE(audio.length - 8, 4);
  audio.write("WAVE", 8);
  audio.write("fmt ", 12);
  audio.writeUInt32LE(16, 16);
  audio.writeUInt16LE(1, 20);
  audio.writeUInt16LE(1, 22);
  audio.writeUInt32LE(rate, 24);
  audio.writeUInt32LE(rate, 28);
  audio.writeUInt16LE(1, 32);
  audio.writeUInt16LE(8, 34);
  audio.write("data", 36);
  audio.writeUInt32LE(size, 40);
  audio.fill(128, 44);
  return audio;
}
