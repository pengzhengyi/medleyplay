/** @file Lazily converts Chinese script without substituting regional terms. */

import type { ChineseScript } from "./chineseScriptPreference";

const HAN = /\p{Script=Han}/u;
const HAN_TEXT = /\p{Script=Han}+/gu;
const KANA_OR_HANGUL = /[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
const KANA_LENGTH_MARKS = /[\u30fc\uff70]/u;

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

export function loadChineseConverter(script: ChineseScript): Promise<Convert> {
  return (converters[script] ??= LOAD[script]().catch((cause: unknown) => {
    converters[script] = undefined;
    throw cause;
  }));
}

/** A Han-only check cannot distinguish Chinese from a Japanese name written entirely in Kanji. */
export function mayBeChinese(text: string): boolean {
  return HAN.test(text) && !KANA_OR_HANGUL.test(text);
}

export function convertHanSpans(text: string, convert: Convert): string {
  return text.replace(HAN_TEXT, (span) => convert(span));
}

/** Return a replacement for a plain name only when some text would change. */
export async function simplifyChineseText(text: string): Promise<string | undefined> {
  if (!mayBeChinese(text) || KANA_LENGTH_MARKS.test(text)) return undefined;
  const simplified = convertHanSpans(text, await loadChineseConverter("simplified"));
  return simplified === text ? undefined : simplified;
}
