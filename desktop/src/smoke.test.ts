import { describe, expect, it } from "vitest";

import { fixtureProblems } from "./smoke.js";

/** What the fixture check prints when the app's FFmpeg and the server's thumbnailer work. */
const PASSED =
  '{"thumbnails": {"status": "ok", "made": ["small"]}, "worst": 3, "codecs": ["aac"]}';

describe("the smoke run's fixture check", () => {
  it("passes once a thumbnail is made and the song is read", () => {
    expect(fixtureProblems(PASSED)).toEqual([]);
  });

  it("fails when the thumbnailer finds no FFmpeg", () => {
    const problems = fixtureProblems(
      PASSED.replace(
        '"status": "ok", "made": ["small"]',
        '"status": "no_tool", "made": []',
      ),
    );

    expect(problems).toEqual([expect.stringContaining("made no thumbnail")]);
  });

  it("fails when the thumbnail's pixels stray from the cover's one color", () => {
    expect(
      fixtureProblems(PASSED.replace('"worst": 3', '"worst": 187')),
    ).toEqual([expect.stringContaining("by up to 187")]);
  });

  it("passes a thumbnail that strays no more than JPEG's own loss", () => {
    expect(
      fixtureProblems(PASSED.replace('"worst": 3', '"worst": 24')),
    ).toEqual([]);
  });

  it("fails a thumbnail that strays just past JPEG's own loss", () => {
    expect(
      fixtureProblems(PASSED.replace('"worst": 3', '"worst": 25')),
    ).toEqual([expect.stringContaining("by up to 25")]);
  });

  it.each(["cover", "thumbnail"])(
    "names the %s when it couldn't be read back",
    (file) => {
      const said = PASSED.replace(
        '"worst": 3',
        `"worst": null, "unread": "${file}"`,
      );

      expect(fixtureProblems(said)).toEqual([
        `The ${file} couldn't be read back.`,
      ]);
    },
  );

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
