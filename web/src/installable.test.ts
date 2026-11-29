import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

// Tests run from `web/`; the build copies `public/` to the root the server serves.
const PUBLIC = join(process.cwd(), "public");

interface ManifestIcon {
  src: string;
  sizes: string;
  type: string;
  purpose: string;
}

interface Manifest {
  id: string;
  start_url: string;
  scope: string;
  display: string;
  icons: ManifestIcon[];
}

function publicFile(url: string): Buffer {
  return readFileSync(join(PUBLIC, url.replace(/^\//, "")));
}

function manifest(): Manifest {
  return JSON.parse(publicFile("/manifest.webmanifest").toString("utf8")) as Manifest;
}

/** What a PNG's header says: its size, and whether any pixel may be see-through. */
function pngHeader(png: Buffer): { width: number; height: number; opaque: boolean } {
  expect(png.subarray(1, 4).toString("latin1")).toBe("PNG");
  // The first chunk is IHDR: width, height, bit depth, then color type.
  const colorType = png.readUInt8(25);
  return {
    width: png.readUInt32BE(16),
    height: png.readUInt32BE(20),
    // Gray or RGB with no transparency chunk; types 4 and 6 carry alpha, and a tRNS
    // chunk anywhere after IHDR makes one color of a gray or RGB image see-through.
    opaque: (colorType === 0 || colorType === 2) && !png.includes("tRNS", 0, "latin1"),
  };
}

/** `index.html`'s `<link>` targets, by `rel`. */
function pageLinks(): Map<string, string> {
  const html = readFileSync(join(process.cwd(), "index.html"), "utf8");
  const page = new DOMParser().parseFromString(html, "text/html");
  return new Map(
    [...page.querySelectorAll("link")].map((link) => [link.rel, link.getAttribute("href") ?? ""]),
  );
}

describe("the installable app", () => {
  it("opens the whole client from its root", () => {
    const { id, start_url, scope, display } = manifest();

    expect({ id, start_url, scope, display }).toEqual({
      id: "/",
      start_url: "/",
      scope: "/",
      display: "standalone",
    });
  });

  it("names only icons that exist, each PNG the size it claims", () => {
    for (const icon of manifest().icons) {
      const file = publicFile(icon.src);
      if (icon.type === "image/png") {
        const { width, height } = pngHeader(file);
        expect(`${String(width)}x${String(height)}`, icon.src).toBe(icon.sizes);
      }
    }
  });

  it("offers an icon of its own and a full-bleed one, at 192 and 512 pixels", () => {
    const offered = manifest()
      .icons.filter((icon) => icon.type === "image/png")
      .map((icon) => `${icon.purpose} ${icon.sizes}`);

    expect(offered).toEqual(
      expect.arrayContaining([
        "any 192x192",
        "any 512x512",
        "maskable 192x192",
        "maskable 512x512",
      ]),
    );
  });

  it("has no see-through pixel in an icon a system crops or fills", () => {
    const cropped = manifest()
      .icons.filter((icon) => icon.purpose === "maskable")
      .map((icon) => icon.src);

    for (const src of [...cropped, "/apple-touch-icon.png", "/icon-1024.png"]) {
      expect(pngHeader(publicFile(src)).opaque, src).toBe(true);
    }
  });

  it("links the manifest and the icons from the page", () => {
    const links = pageLinks();

    expect(links.get("manifest")).toBe("/manifest.webmanifest");
    expect(links.get("icon")).toBe("/icon.svg");
    expect(links.get("apple-touch-icon")).toBe("/apple-touch-icon.png");
    for (const href of links.values()) {
      expect(existsSync(join(PUBLIC, href)), href).toBe(true);
    }
  });

  it("keeps a favicon.ico holding one 32-pixel PNG", () => {
    const ico = publicFile("/favicon.ico");

    expect([ico.readUInt16LE(2), ico.readUInt16LE(4)]).toEqual([1, 1]);
    expect([ico.readUInt8(6), ico.readUInt8(7)]).toEqual([32, 32]);
    const png = ico.subarray(ico.readUInt32LE(18));
    expect(pngHeader(png)).toMatchObject({ width: 32, height: 32 });
  });

  it("keeps each icon as drawn from the SVGs as they are now", () => {
    const recorded = JSON.parse(publicFile("/icons.json").toString("utf8")) as Record<
      string,
      string
    >;

    for (const [name, hash] of Object.entries(recorded)) {
      const now = createHash("sha256").update(publicFile(name)).digest("hex");
      expect(now, `${name} changed; run node web/scripts/app-icons.js`).toBe(hash);
    }
    expect(Object.keys(recorded).sort()).toEqual([
      "apple-touch-icon.png",
      "favicon.ico",
      "icon-1024.png",
      "icon-192.png",
      "icon-512.png",
      "icon-maskable-192.png",
      "icon-maskable-512.png",
      "icon-maskable.svg",
      "icon.svg",
    ]);
  });
});
