/** @file Converts Chinese lyrics without rewriting LRC or changing regional words. */

import type { ChineseScript } from "./chineseScriptPreference";
import { isLrcMetadata } from "./lrc";

const MAX_LYRIC_CHARACTERS = 65_536;
const HAN = /\p{Script=Han}/u;
const HAN_TEXT = /\p{Script=Han}+/gu;
const KANA_OR_HANGUL = /[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
const WORD_TIME = String.raw`<\p{Decimal_Number}{1,3}:\p{Decimal_Number}{1,2}(?:[.:]\p{Decimal_Number}{1,3})?>`;
const WORD_TIMES = new RegExp(WORD_TIME, "gu");
const HAN_WITH_WORD_TIMES = new RegExp(
  String.raw`\p{Script=Han}+(?:(?:${WORD_TIME})+\p{Script=Han}+)*`,
  "gu",
);

type Convert = (text: string) => string;
const LOAD: Record<ChineseScript, () => Promise<Convert>> = {
  simplified: async () => {
    const { Converter } = await import("opencc-js/t2cn");
    return Converter({ from: "t", to: "cn" });
  },
  traditional: async () => {
    const { Converter } = await import("opencc-js/cn2t");
    return Converter({ from: "cn", to: "t" });
  },
};
const converters: Record<ChineseScript, Promise<Convert> | undefined> = {
  simplified: undefined,
  traditional: undefined,
};

function loadConverter(script: ChineseScript): Promise<Convert> {
  return (converters[script] ??= LOAD[script]().catch((cause: unknown) => {
    converters[script] = undefined;
    throw cause;
  }));
}

function fitsLyricsLimit(text: string): boolean {
  return (
    text.length <= MAX_LYRIC_CHARACTERS ||
    (text.length <= MAX_LYRIC_CHARACTERS * 2 && Array.from(text).length <= MAX_LYRIC_CHARACTERS)
  );
}

function isConvertibleLine(line: string): boolean {
  return HAN.test(line) && !KANA_OR_HANGUL.test(line) && !isLrcMetadata(line);
}

function convertSpan(span: string, convert: Convert): string {
  const withoutTimes = span.replace(WORD_TIMES, "");
  const whole = convert(withoutTimes);
  if (withoutTimes === span) return whole;
  const timed = span.replace(HAN_TEXT, (text) => convert(text));
  // A time can interrupt a phrase: 乾<00:02.00>隆 must stay 乾隆, not become 干隆.
  return timed.replace(WORD_TIMES, "") === whole ? timed : span;
}

/** Return a converted draft only when its editable text changes and fits the lyrics limit. */
export async function convertLyrics(
  draft: string,
  script: ChineseScript,
): Promise<string | undefined> {
  if (!fitsLyricsLimit(draft)) return undefined;
  const parts = draft.split(/(\r\n|\r|\n)/u);
  if (!parts.some(isConvertibleLine)) return undefined;

  const convert = await loadConverter(script);
  const converted = parts
    .map((part) =>
      isConvertibleLine(part)
        ? part.replace(HAN_WITH_WORD_TIMES, (span) => convertSpan(span, convert))
        : part,
    )
    .join("");
  return converted !== draft && fitsLyricsLimit(converted) ? converted : undefined;
}
