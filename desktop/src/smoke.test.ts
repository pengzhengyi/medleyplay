import { describe, expect, it } from "vitest";

import { fixtureProblems } from "./smoke.js";

/** What the fixture check prints when the app's FFmpeg and the server's thumbnailer work. */
const PASSED = '{"thumbnails": {"status": "ok", "made": ["small"]}, "codecs": ["aac"]}';

describe("the smoke run's fixture check", () => {
  it("passes once a thumbnail is made and the song is read", () => {
    expect(fixtureProblems(PASSED)).toEqual([]);
  });

  it("fails when the thumbnailer finds no FFmpeg", () => {
    const problems = fixtureProblems(PASSED.replace('"status": "ok", "made": ["small"]', '"status": "no_tool", "made": []'));

    expect(problems).toEqual([expect.stringContaining("made no thumbnail")]);
  });

  it("fails when ffprobe reads no AAC stream", () => {
    expect(fixtureProblems(PASSED.replace('["aac"]', "[]"))).toEqual([
      expect.stringContaining("didn't read the AAC song"),
    ]);
  });

  it("fails when the check prints no answer, saying what it printed", () => {
    expect(fixtureProblems("Traceback (most recent call last):")).toEqual([
      expect.stringContaining("Traceback"),
    ]);
  });
});
