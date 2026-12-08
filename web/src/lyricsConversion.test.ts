import { describe, expect, it } from "vitest";

import { convertLyrics } from "./lyricsConversion";

describe("converting Chinese lyrics", () => {
  it("converts to Traditional Chinese without changing regional wording or unsafe timed phrases", async () => {
    const text = [
      "\uFEFF[ti:春风]",
      "[00:01.25]皇后在后面干杯，试用软体搭配滑鼠。",
      "[00:02.03][01:02.03]<00:02.12>春风",
      "[00:03.00]皇<00:03.20>后，再看春风",
      "今日は图书馆へ",
      "",
    ].join("\r\n");

    await expect(convertLyrics(text, "traditional")).resolves.toBe(
      [
        "\uFEFF[ti:春风]",
        "[00:01.25]皇后在後面乾杯，試用軟體搭配滑鼠。",
        "[00:02.03][01:02.03]<00:02.12>春風",
        "[00:03.00]皇<00:03.20>后，再看春風",
        "今日は图书馆へ",
        "",
      ].join("\r\n"),
    );
  });

  it("uses whole phrases without changing names or regional wording", async () => {
    const text = "乾隆皇帝與朋友乾杯，試用軟體搭配滑鼠。";

    await expect(convertLyrics(text, "simplified")).resolves.toBe(
      "乾隆皇帝与朋友干杯，试用软体搭配滑鼠。",
    );
  });

  it("returns no edit for simplified or shared characters, including proper names", async () => {
    await expect(
      convertLyrics("今天一起看风景，乾隆在这里。", "simplified"),
    ).resolves.toBeUndefined();
  });

  it("preserves metadata, repeated times, word times, and line endings", async () => {
    const text = [
      "\uFEFF[ti:繁體歌名]",
      "[offset:+120]",
      "[00:02.03][01:02.03]<00:02.12>風<00:02.90>兒",
      "",
    ].join("\r\n");

    await expect(convertLyrics(text, "simplified")).resolves.toBe(
      [
        "\uFEFF[ti:繁體歌名]",
        "[offset:+120]",
        "[00:02.03][01:02.03]<00:02.12>风<00:02.90>儿",
        "",
      ].join("\r\n"),
    );
  });

  it("leaves a name alone when word times interrupt its context", async () => {
    const text = "[00:01.00]乾<00:02.00><00:02.10>隆，再看春風";

    await expect(convertLyrics(text, "simplified")).resolves.toBe(
      "[00:01.00]乾<00:02.00><00:02.10>隆，再看春风",
    );
  });

  it("leaves kana and Hangul lines, quotes, whitespace, and emoji intact", async () => {
    const text = "今日は圖書館へ\n한글과 漢字\n 「國風」 Hello🙂\t\n";

    await expect(convertLyrics(text, "simplified")).resolves.toBe(
      "今日は圖書館へ\n한글과 漢字\n 「国风」 Hello🙂\t\n",
    );
  });

  it("returns no edit when traditional characters appear only in metadata", async () => {
    await expect(convertLyrics("[ti:繁體歌名]\r[ar:歌手]", "simplified")).resolves.toBeUndefined();
  });

  it("applies the same character limit as Save lyrics, including non-BMP characters", async () => {
    const text = "🙂".repeat(65_535);

    await expect(convertLyrics(`${text}風`, "simplified")).resolves.toBe(`${text}风`);
    await expect(convertLyrics(`${text}風景`, "simplified")).resolves.toBeUndefined();
  });
});
