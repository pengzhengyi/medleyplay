/** @file Converts Chinese lyrics without rewriting LRC or changing regional words. */

import type { ChineseScript } from "./chineseScriptPreference";
import { convertHanSpans, loadChineseConverter, mayBeChinese } from "./chineseSimplification";
import { isLrcMetadata } from "./lrc";

const MAX_LYRIC_CHARACTERS = 65_536;
const WORD_TIME = String.raw`<\p{Decimal_Number}{1,3}:\p{Decimal_Number}{1,2}(?:[.:]\p{Decimal_Number}{1,3})?>`;
const WORD_TIMES = new RegExp(WORD_TIME, "gu");
const HAN_WITH_WORD_TIMES = new RegExp(
  String.raw`\p{Script=Han}+(?:(?:${WORD_TIME})+\p{Script=Han}+)*`,
  "gu",
);

function fitsLyricsLimit(text: string): boolean {
  return (
    text.length <= MAX_LYRIC_CHARACTERS ||
    (text.length <= MAX_LYRIC_CHARACTERS * 2 && Array.from(text).length <= MAX_LYRIC_CHARACTERS)
  );
}

function isConvertibleLine(line: string): boolean {
  return mayBeChinese(line) && !isLrcMetadata(line);
}

function convertSpan(span: string, convert: (text: string) => string): string {
  const withoutTimes = span.replace(WORD_TIMES, "");
  const whole = convert(withoutTimes);
  if (withoutTimes === span) return whole;
  const timed = convertHanSpans(span, convert);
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

  const convert = await loadChineseConverter(script);
  const converted = parts
    .map((part) =>
      isConvertibleLine(part)
        ? part.replace(HAN_WITH_WORD_TIMES, (span) => convertSpan(span, convert))
        : part,
    )
    .join("");
  return converted !== draft && fitsLyricsLimit(converted) ? converted : undefined;
}
