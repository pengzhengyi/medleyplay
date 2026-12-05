// Draws the app's PNG icons and favicon from its two SVGs, and records every file's hash.
//
// Run by hand when an icon changes: `node web/scripts/app-icons.js`. It uses the
// Chromium that Playwright installs for the end-to-end tests, so a build needs no browser.

import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const PUBLIC = fileURLToPath(new URL("../public/", import.meta.url));

/** Each icon: the SVG it is drawn from and its size in pixels; the favicon is a PNG in an ICO. */
const DRAWN = [
  { file: "favicon.ico", from: "icon.svg", size: 32 },
  { file: "icon-192.png", from: "icon.svg", size: 192 },
  { file: "icon-512.png", from: "icon.svg", size: 512 },
  { file: "icon-maskable-192.png", from: "icon-maskable.svg", size: 192 },
  { file: "icon-maskable-512.png", from: "icon-maskable.svg", size: 512 },
  { file: "apple-touch-icon.png", from: "icon-maskable.svg", size: 180 },
  { file: "icon-1024.png", from: "icon-maskable.svg", size: 1024 },
];

/** Wraps one PNG as an ICO file, which may hold a PNG as it is. */
function ico(png, size) {
  const header = Buffer.alloc(22);
  header.writeUInt16LE(1, 2); // an icon
  header.writeUInt16LE(1, 4); // one image
  header.writeUInt8(size, 6);
  header.writeUInt8(size, 7);
  header.writeUInt16LE(1, 10); // planes
  header.writeUInt16LE(32, 12); // bits per pixel
  header.writeUInt32LE(png.length, 14);
  header.writeUInt32LE(header.length, 18);
  return Buffer.concat([header, png]);
}

const sources = {};
const written = {};
for (const name of ["icon.svg", "icon-maskable.svg"]) {
  sources[name] = await readFile(join(PUBLIC, name));
}

const browser = await chromium.launch();
try {
  const page = await browser.newPage();
  for (const { file, from, size } of DRAWN) {
    await page.setViewportSize({ width: size, height: size });
    const source = `data:image/svg+xml;base64,${sources[from].toString("base64")}`;
    await page.setContent(
      `<body style="margin:0"><img src="${source}" width="${size}" height="${size}"></body>`,
    );
    await page.locator("img").evaluate((image) => image.decode());
    const png = await page.screenshot({ omitBackground: true });
    written[file] = file.endsWith(".ico") ? ico(png, size) : png;
    await writeFile(join(PUBLIC, file), written[file]);
  }
} finally {
  await browser.close();
}

// Each SVG and each icon drawn from it, so a test notices either changed alone.
const hashes = Object.fromEntries(
  Object.entries({ ...sources, ...written }).map(([name, bytes]) => [
    name,
    createHash("sha256").update(bytes).digest("hex"),
  ]),
);
await writeFile(join(PUBLIC, "icons.json"), `${JSON.stringify(hashes, null, 2)}\n`);
