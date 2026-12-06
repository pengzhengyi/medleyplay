/** @file Shared browser support, language preferences, and explicit language pack setup. */

import { type ReactNode, useEffect, useRef, useState } from "react";
import {
  type VoiceLanguage,
  type VoicePack,
  localVoice,
  nativeVoiceAvailable,
} from "../library/nativeVoice";
import { useFormattingLocale } from "../locale";
import { VoiceInputContext, type VoiceLanguageChoice } from "./voiceInputContext";

const LANGUAGE_KEY = "medleyplay.voice-input-language";
const ENABLED_KEY = "medleyplay.voice-input-enabled";

function saved(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function save(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // The choice still applies for this visit.
  }
}

interface PackState {
  readonly pack: VoicePack;
  readonly failed?: boolean;
}

export function VoiceInputProvider({ children }: { readonly children: ReactNode }) {
  const locale = useFormattingLocale();
  const [recognizer] = useState(() => nativeVoiceAvailable(window));
  const [enabled, setEnabled] = useState(() => saved(ENABLED_KEY) === "yes");
  const [choice, setChoice] = useState<VoiceLanguageChoice>(() => {
    const language = saved(LANGUAGE_KEY);
    return language === "en-US" || language === "zh-CN" ? language : "auto";
  });
  const language = choice === "auto" ? (locale.startsWith("zh") ? "zh-CN" : "en-US") : choice;
  const [packs, setPacks] = useState<Partial<Record<VoiceLanguage, PackState>>>({});
  const installing = useRef(new Set<VoiceLanguage>());
  const [reads, reread] = useState(0);
  const found = packs[language];
  const pack = found?.pack ?? "unavailable";
  useEffect(() => {
    if (!enabled || !recognizer?.available) return;
    let current = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const check = async () => {
      try {
        const answer = (await recognizer.available?.(localVoice(language))) ?? "unavailable";
        if (!current || installing.current.has(language)) return;
        setPacks((recent) => ({ ...recent, [language]: { pack: answer } }));
        if (answer === "downloading") {
          timer = setTimeout(() => {
            void check();
          }, 1500);
        }
      } catch {
        if (current && !installing.current.has(language)) {
          setPacks((recent) => ({ ...recent, [language]: { pack: "unavailable" } }));
        }
      }
    };
    if (!installing.current.has(language)) void check();
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [enabled, language, recognizer, reads]);

  const setup = () => {
    if (
      !enabled ||
      pack !== "downloadable" ||
      !recognizer?.install ||
      installing.current.has(language)
    )
      return;
    installing.current.add(language);
    const store = (state: PackState) => {
      setPacks((recent) => ({ ...recent, [language]: state }));
    };
    store({ pack: "downloading" });
    void (async () => {
      try {
        if (!(await recognizer.install?.(localVoice(language))))
          throw new Error("Pack unavailable");
        const next = (await recognizer.available?.(localVoice(language))) ?? "unavailable";
        store({ pack: next, failed: next === "unavailable" });
        if (next === "downloading") reread((value) => value + 1);
      } catch {
        store({ pack: "downloadable", failed: true });
      } finally {
        installing.current.delete(language);
      }
    })();
  };

  return (
    <VoiceInputContext
      value={{
        recognizer,
        enabled,
        setEnabled: (next) => {
          setEnabled(next);
          save(ENABLED_KEY, next ? "yes" : "no");
        },
        choice,
        language,
        pack,
        setup,
        setupFailed: found?.failed === true,
        choose: (next) => {
          setChoice(next);
          save(LANGUAGE_KEY, next);
        },
      }}
    >
      {children}
    </VoiceInputContext>
  );
}
