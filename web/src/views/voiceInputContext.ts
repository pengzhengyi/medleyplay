/** @file Language preferences and local speech availability shared by search fields. */

import { createContext, useContext } from "react";
import type { NativeRecognizer, VoiceLanguage, VoicePack } from "../library/nativeVoice";

export type VoiceLanguageChoice = VoiceLanguage | "auto";

export interface VoiceInput {
  readonly recognizer: NativeRecognizer | undefined;
  readonly enabled: boolean;
  readonly setEnabled: (enabled: boolean) => void;
  readonly language: VoiceLanguage;
  readonly choice: VoiceLanguageChoice;
  readonly choose: (choice: VoiceLanguageChoice) => void;
  readonly pack: VoicePack;
  readonly setup: () => void;
  readonly setupFailed: boolean;
}

export const VoiceInputContext = createContext<VoiceInput | null>(null);
export const useVoiceInput = () => useContext(VoiceInputContext);
