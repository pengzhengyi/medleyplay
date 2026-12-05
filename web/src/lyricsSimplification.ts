/** @file Simplifies Chinese lyrics without rewriting LRC or changing regional words. */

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
let converter: Promise<Convert> | undefined;

function loadConverter(): Promise<Convert> {
  converter ??= import("opencc-js/t2cn")
    .then(({ Converter }) => Converter({ from: "t", to: "cn" }))
    .catch((cause: unknown) => {
      converter = undefined;
      throw cause;
    });
  return converter;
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

function simplifySpan(span: string, convert: Convert): string {
  const withoutTimes = span.replace(WORD_TIMES, "");
  const whole = convert(withoutTimes);
  if (withoutTimes === span) return whole;
  const timed = span.replace(HAN_TEXT, (text) => convert(text));
  // A time can interrupt a phrase: 乾<00:02.00>隆 must stay 乾隆, not become 干隆.
  return timed.replace(WORD_TIMES, "") === whole ? timed : span;
}

/** Return a simplified draft only when its editable text changes and fits the lyrics limit. */
export async function simplifyLyrics(draft: string): Promise<string | undefined> {
  if (!fitsLyricsLimit(draft)) return undefined;
  const parts = draft.split(/(\r\n|\r|\n)/u);
  if (!parts.some(isConvertibleLine)) return undefined;

  const convert = await loadConverter();
  const simplified = parts
    .map((part) =>
      isConvertibleLine(part)
        ? part.replace(HAN_WITH_WORD_TIMES, (span) => simplifySpan(span, convert))
        : part,
    )
    .join("");
  return simplified !== draft && fitsLyricsLimit(simplified) ? simplified : undefined;
}
