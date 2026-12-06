import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import os from "node:os";
import { captureImages } from "./artwork_network.mjs";

const require = createRequire(
  join(dirname(process.env.ARTWORK_NODE_MODULES), "package.json"),
);
const { chromium, request } = require("playwright");
const config = JSON.parse(await readFile(process.env.ARTWORK_CONFIG, "utf8"));
const output = process.env.ARTWORK_OUTPUT;
const smoke = process.env.ARTWORK_SMOKE === "1";
const rounds = smoke ? 1 : 7;
const profiles = [
  { name: "primary", width: 1280, density: 1, latency: 60 },
  { name: "native", width: 1280, density: 1, latency: 0 },
  { name: "retina", width: 1280, density: 2, latency: 60 },
  { name: "phone", width: 390, density: 3, latency: 60 },
  { name: "zoom", width: 1280, density: 1, latency: 60, scale: 2 },
  { name: "large-text", width: 1280, density: 1, latency: 60, font: 32 },
  { name: "backfill", width: 1280, density: 1, latency: 60, backfill: true },
  { name: "playing", width: 1280, density: 1, latency: 60, playing: true },
  {
    name: "mosaic",
    width: 1280,
    density: 2,
    latency: 60,
    galleries: ["mosaic"],
  },
].filter(
  (profile) =>
    !process.env.ARTWORK_PROFILE ||
    profile.name === process.env.ARTWORK_PROFILE,
);
await mkdir(output, { recursive: true });
const browser = await chromium.launch({
  ...(process.env.ARTWORK_CHROME_CHANNEL
    ? { channel: process.env.ARTWORK_CHROME_CHANNEL }
    : {}),
  headless: true,
  args: ["--mute-audio", "--disable-background-networking", "--disable-sync"],
});
const apis = {};
const identities = {};
const errors = [];
const external = [];
const samples = [];
const result = {
  config,
  smoke,
  rounds,
  profiles,
  browser: browser.version(),
  host: {
    platform: os.platform(),
    cpus: os.cpus().length,
    model: os.cpus()[0]?.model,
  },
  protocol: { afterReadyMs: 500, quietMs: 400, requestInterception: false },
  samples,
  errors,
  external,
};

async function persist() {
  await writeFile(
    join(output, "results.json"),
    JSON.stringify(result, null, 2),
  );
}

async function metrics(cdp) {
  return Object.fromEntries(
    (await cdp.send("Performance.getMetrics")).metrics.map((entry) => [
      entry.name,
      entry.value,
    ]),
  );
}

async function quiet(page, pending) {
  for (let attempt = 0; attempt < 100; attempt++) {
    if (pending.size === 0) {
      await page.waitForTimeout(400);
      if (pending.size === 0) return;
    } else await page.waitForTimeout(100);
  }
  throw Error(
    `Fixture did not settle: ${[...pending].map((item) => item.url()).join(", ")}`,
  );
}

async function beginCapture(page, cdp, pending) {
  const network = captureImages(cdp);
  return async (target) => {
    await quiet(page, pending);
    await page.evaluate(() => performance.clearResourceTimings());
    const before = await metrics(cdp);
    network.start();
    const ready = await page.evaluate(async (target) => {
      const started = performance.now();
      if (target.href) location.hash = target.href;
      if (target.all)
        document.querySelector(".album-reading-mode button").click();
      return await new Promise((done) => {
        let contentMs;
        let same = 0;
        let previous = "";
        function inspect() {
          const main = document.querySelector("main");
          const correct =
            main?.querySelector("h2")?.textContent?.trim() === target.heading;
          const viewport = window.visualViewport;
          const left = viewport?.offsetLeft ?? 0;
          const top = viewport?.offsetTop ?? 0;
          const right = left + (viewport?.width ?? innerWidth);
          const bottom = top + (viewport?.height ?? innerHeight);
          const all = [...(main?.querySelectorAll("img") ?? [])];
          const frames = all.map((image) => ({
            image,
            box: image.getBoundingClientRect(),
          }));
          const visible = frames.filter(({ box }) => {
            return (
              box.width > 0 &&
              box.height > 0 &&
              box.bottom > top &&
              box.top < bottom &&
              box.right > left &&
              box.left < right
            );
          });
          const signature = visible.map(({ image }) => image.src).join("|");
          const complete =
            correct &&
            all.length > 0 &&
            (visible.length > 0 || target.allowEmpty) &&
            visible.every(
              ({ image }) => image.complete && image.naturalWidth > 0,
            );
          if (correct && contentMs === undefined)
            contentMs = performance.now() - started;
          same = complete && signature === previous ? same + 1 : 0;
          previous = signature;
          if (same >= 2 || performance.now() - started > 15000) {
            const describe = ({ image, box }) => ({
              name: new URL(image.src).pathname,
              size: new URL(image.src).searchParams.get("size"),
              x: box.x,
              y: box.y,
              width: box.width,
              height: box.height,
              naturalWidth: image.naturalWidth,
              naturalHeight: image.naturalHeight,
              required: Math.ceil(
                Math.max(box.width, box.height) *
                  devicePixelRatio *
                  (viewport?.scale ?? 1),
              ),
            });
            done({
              ready: same >= 2,
              contentMs,
              readyMs: performance.now() - started,
              mountedImages: all.length,
              cards:
                main?.querySelectorAll(".groups>li,[data-album-key]").length ??
                0,
              mounted: frames.map(describe),
              visible: visible.map(describe),
              destinations: [
                ...(main?.querySelectorAll(".groups a,[data-album-key] a") ??
                  []),
              ].map((link) => ({
                href: link.getAttribute("href"),
                text: link.textContent.replace(/\s+/g, " ").trim(),
              })),
            });
          } else requestAnimationFrame(inspect);
        }
        requestAnimationFrame(inspect);
      });
    }, target);
    if (!ready.ready) {
      await writeFile(
        join(output, "failure.json"),
        JSON.stringify({ target, ready, images: network.stop() }, null, 2),
      );
    }
    assert(
      ready.ready,
      `Visible images did not become ready: ${target.heading}`,
    );
    await page.waitForTimeout(500);
    await quiet(page, pending);
    const images = network.stop();
    const after = await metrics(cdp);
    assert(
      images.every(
        (image) => !image.failure && [200, 307].includes(image.status),
      ),
    );
    const bodyBytes = images.reduce(
      (sum, image) => sum + (image.cached ? 0 : image.bodyBytes),
      0,
    );
    assert(
      images.every((image) => image.bodyBytes <= (image.bytes ?? 0)),
      "Body bytes cannot exceed the complete response",
    );
    if (images.some((image) => image.status === 200 && !image.cached)) {
      assert(
        bodyBytes > 0,
        "Uncached image responses must have measured body bytes",
      );
    }
    return {
      ...ready,
      images,
      bytes: images.reduce((sum, image) => sum + (image.bytes ?? 0), 0),
      bodyBytes,
      cpuMs: Object.fromEntries(
        [
          "TaskDuration",
          "ScriptDuration",
          "LayoutDuration",
          "RecalcStyleDuration",
        ].map((name) => [name, (after[name] - before[name]) * 1000]),
      ),
    };
  };
}

async function volumeInput(page) {
  return await page.evaluate(async () => {
    const audio = document.querySelector("audio");
    const down = document.querySelector(
      '.player button[aria-label="Volume down"]',
    );
    if (
      !(audio instanceof HTMLAudioElement) ||
      !(down instanceof HTMLButtonElement)
    )
      throw Error("The playback control must be present");
    const clock = audio.currentTime;
    const times = [];
    for (let index = 0; index < 3; index++) {
      const before = audio.volume;
      const start = performance.now();
      down.click();
      await new Promise((done, reject) => {
        function read() {
          if (audio.volume < before) {
            requestAnimationFrame(() => {
              times.push(performance.now() - start);
              done();
            });
          } else if (performance.now() - start > 2000)
            reject(Error("Volume did not change"));
          else requestAnimationFrame(read);
        }
        requestAnimationFrame(read);
      });
    }
    return { times, advancing: !audio.paused && audio.currentTime > clock };
  });
}

async function scrollGallery(page) {
  return await page.evaluate(async () => {
    const list = document.querySelector(
      ".album-window,.groups[aria-label='Artists']",
    );
    if (!list) throw Error("Gallery absent");
    const times = [];
    let gaps = 0;
    const top = list.getBoundingClientRect().top + scrollY;
    const distance = Math.max(
      0,
      list.getBoundingClientRect().height - innerHeight,
    );
    for (let step = 1; step <= 8; step++) {
      const start = performance.now();
      scrollTo({ top: top + (distance * step) / 8, behavior: "instant" });
      await new Promise((done) =>
        requestAnimationFrame(() => requestAnimationFrame(done)),
      );
      const area = list.getBoundingClientRect();
      let before = 0;
      let after = innerHeight;
      for (const bar of document.querySelectorAll(".top,.views,.player")) {
        const box = bar.getBoundingClientRect();
        const position = getComputedStyle(bar).position;
        if (
          !["fixed", "sticky"].includes(position) ||
          box.height > innerHeight / 2 ||
          box.right <= area.left ||
          box.left >= area.right
        )
          continue;
        if (box.top < innerHeight / 2) before = Math.max(before, box.bottom);
        else after = Math.min(after, box.top);
      }
      const startAt = Math.max(before, area.top);
      const endAt = Math.min(after, area.bottom);
      const rows = [...list.querySelectorAll("a")]
        .map((link) => link.getBoundingClientRect())
        .filter(
          (box) => box.width > 0 && box.bottom > startAt && box.top < endAt,
        )
        .sort((left, right) => left.top - right.top);
      let covered = startAt;
      let gap = 0;
      for (const row of rows) {
        gap = Math.max(gap, row.top - covered);
        covered = Math.max(covered, row.bottom);
      }
      gap = Math.max(gap, endAt - covered);
      const spacing =
        Number.parseFloat(
          getComputedStyle(list.closest(".groups") ?? list).rowGap,
        ) || 0;
      if (gap > spacing + 2) gaps++;
      times.push(performance.now() - start);
      await new Promise((done) => setTimeout(done, 80));
    }
    scrollTo({ top: 0, behavior: "instant" });
    return { times, gaps };
  });
}

try {
  for (const variant of ["baseline", "candidate"]) {
    const { url, revision } = config[variant];
    const api = await request.newContext({ baseURL: url });
    identities[variant] = await (await api.get("/_artwork_fixture")).json();
    assert.equal(identities[variant].fixture, "adaptive-artwork");
    assert.equal(identities[variant].revision, revision);
    assert.equal(identities[variant].pid, config[variant].pid);
    assert.equal(identities[variant].tracks, 1920);
    assert(
      (
        await api.post("/api/setup", {
          data: {
            username: "fixture",
            display_name: "Fixture",
            password: "synthetic artwork fixture only",
          },
        })
      ).ok(),
    );
    apis[variant] = api;
  }
  assert.deepEqual(identities.baseline.names, identities.candidate.names);
  for (const profile of profiles) {
    for (const gallery of profile.galleries ?? ["artists", "albums"]) {
      for (let round = 0; round < rounds; round++) {
        for (const variant of round % 2 === 0
          ? ["baseline", "candidate"]
          : ["candidate", "baseline"]) {
          const origin = config[variant].url;
          const api = apis[variant];
          assert(
            (
              await api.post(
                `/_artwork_fixture/${profile.backfill ? "backfill" : "ready"}`,
              )
            ).ok(),
          );
          const context = await browser.newContext({
            storageState: await api.storageState(),
            viewport: { width: profile.width, height: 844 },
            deviceScaleFactor: profile.density,
            isMobile: profile.width < 500,
            hasTouch: profile.width < 500,
            locale: "en-US",
            colorScheme: "light",
            reducedMotion: "reduce",
            serviceWorkers: "block",
          });
          const page = await context.newPage();
          const pending = new Set();
          page.on("pageerror", (error) => errors.push(error.message));
          page.on("request", (item) => {
            if (
              !item.url().startsWith(origin) &&
              !/^(data|blob):/u.test(item.url())
            )
              external.push(item.url());
            if (
              item.resourceType() !== "eventsource" &&
              !item.url().endsWith("/api/remote/report")
            )
              pending.add(item);
          });
          page.on("requestfinished", (item) => pending.delete(item));
          page.on("requestfailed", (item) => pending.delete(item));
          await page.goto(`${origin}/#/playlists`);
          await page
            .getByRole("heading", { name: "Playlists", exact: true })
            .waitFor();
          await page.waitForFunction(
            async () => (await (await fetch("/api/mode")).json()).online,
          );
          await page.waitForTimeout(800);
          await quiet(page, pending);
          const cdp = await context.newCDPSession(page);
          await cdp.send("Network.enable");
          await cdp.send("Performance.enable");
          if (profile.latency)
            await cdp.send("Network.emulateNetworkConditions", {
              offline: false,
              latency: profile.latency,
              downloadThroughput: 1024 * 1024,
              uploadThroughput: 1024 * 1024,
            });
          if (profile.scale)
            await cdp.send("Emulation.setPageScaleFactor", {
              pageScaleFactor: profile.scale,
            });
          if (profile.font)
            await page.addStyleTag({
              content: `html { font-size: ${profile.font}px; }`,
            });
          const display = await page.evaluate(() => ({
            density: devicePixelRatio,
            width: innerWidth,
            pinch: visualViewport?.scale,
            visibility: document.visibilityState,
          }));
          assert.equal(display.density, profile.density);
          assert.equal(display.width, profile.width);
          assert(Math.abs(display.pinch - (profile.scale ?? 1)) < 0.01);
          assert.equal(display.visibility, "visible");
          await cdp.send("Network.clearBrowserCache");
          if (profile.playing) {
            await page.evaluate(() => {
              location.hash = "#/library";
            });
            await page
              .getByRole("button", { name: "Song 0001", exact: true })
              .click();
            await page.waitForFunction(() => {
              const audio = document.querySelector("audio");
              return audio && !audio.paused && audio.currentTime > 0.1;
            });
            await quiet(page, pending);
          }
          const capture = await beginCapture(page, cdp, pending);
          const heading =
            gallery === "mosaic"
              ? "Artist 0119"
              : gallery === "artists"
                ? "Artists"
                : "Albums";
          const galleryHref =
            gallery === "mosaic" ? "#/artist?name=Artist+0119" : `#/${gallery}`;
          const cold = await capture({
            href: galleryHref,
            heading,
            allowEmpty: Boolean(profile.font),
          });
          const href =
            gallery === "mosaic"
              ? "#/album?artist=Artist+0119&name=Album+0166"
              : await page
                  .getByRole("list", { name: heading, exact: true })
                  .getByRole("link")
                  .first()
                  .getAttribute("href");
          const detail = await capture({
            href,
            heading:
              gallery === "mosaic"
                ? "Album 0166"
                : gallery === "artists"
                  ? "Artist 0000"
                  : "Album 0000",
          });
          const warm = await capture({
            href: galleryHref,
            heading,
            allowEmpty: Boolean(profile.font),
          });
          const extra = {};
          if (profile.name === "primary") {
            extra.scroll = await scrollGallery(page);
            await quiet(page, pending);
            if (gallery === "albums")
              extra.full = await capture({ all: true, heading });
          }
          if (profile.playing) extra.volume = await volumeInput(page);
          const sample = {
            profile: profile.name,
            gallery,
            round,
            variant,
            cold,
            detail,
            warm,
            ...extra,
            load: os.loadavg()[0],
          };
          samples.push(sample);
          await persist();
          console.log(
            JSON.stringify({
              profile: profile.name,
              gallery,
              round,
              variant,
              cold: cold.readyMs,
              detail: detail.readyMs,
              warm: warm.readyMs,
              bytes: cold.bytes,
            }),
          );
          await context.close();
        }
      }
    }
  }
  assert.deepEqual(errors, []);
  assert.deepEqual(external, []);
} finally {
  await browser.close();
  for (const api of Object.values(apis)) await api.dispose();
  await persist();
}
