import { describe, expect, it } from "vitest";

import { simplifyLyrics } from "./lyricsSimplification";

describe("simplifying lyrics", () => {
  it("uses whole phrases without changing names or regional wording", async () => {
    const text = "乾隆皇帝與朋友乾杯，試用軟體搭配滑鼠。";

    await expect(simplifyLyrics(text)).resolves.toBe("乾隆皇帝与朋友干杯，试用软体搭配滑鼠。");
  });

  it("returns no edit for simplified or shared characters, including proper names", async () => {
    await expect(simplifyLyrics("今天一起看风景，乾隆在这里。")).resolves.toBeUndefined();
  });

  it("preserves metadata, repeated times, word times, and line endings", async () => {
    const text = [
      "\uFEFF[ti:繁體歌名]",
      "[offset:+120]",
      "[00:02.03][01:02.03]<00:02.12>風<00:02.90>兒",
      "",
    ].join("\r\n");

    await expect(simplifyLyrics(text)).resolves.toBe(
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

    await expect(simplifyLyrics(text)).resolves.toBe(
      "[00:01.00]乾<00:02.00><00:02.10>隆，再看春风",
    );
  });

  it("leaves kana and Hangul lines, quotes, whitespace, and emoji intact", async () => {
    const text = "今日は圖書館へ\n한글과 漢字\n 「國風」 Hello🙂\t\n";

    await expect(simplifyLyrics(text)).resolves.toBe(
      "今日は圖書館へ\n한글과 漢字\n 「国风」 Hello🙂\t\n",
    );
  });

  it("returns no edit when traditional characters appear only in metadata", async () => {
    await expect(simplifyLyrics("[ti:繁體歌名]\r[ar:歌手]")).resolves.toBeUndefined();
  });

  it("applies the same character limit as Save lyrics, including non-BMP characters", async () => {
    const text = "🙂".repeat(65_535);

    await expect(simplifyLyrics(`${text}風`)).resolves.toBe(`${text}风`);
    await expect(simplifyLyrics(`${text}風景`)).resolves.toBeUndefined();
  });
});
