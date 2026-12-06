/** @file The browser's opt-in, on-device speech interface. */

export type VoiceLanguage = "en-US" | "zh-CN";
export type VoicePack = "available" | "downloadable" | "downloading" | "unavailable";

interface VoiceOptions {
  readonly langs: readonly VoiceLanguage[];
  readonly processLocally: true;
}

export interface NativeRecognition {
  processLocally: boolean;
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onstart: (() => void) | null;
  onend: (() => void) | null;
  onresult:
    | ((event: {
        readonly results: ArrayLike<{
          readonly isFinal: boolean;
          readonly 0: { readonly transcript: string };
        }>;
      }) => void)
    | null;
  onerror: ((event: { readonly error: string }) => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
}

interface LocalSpeech extends Window {
  readonly SpeechRecognition?: NativeRecognizer;
  readonly webkitSpeechRecognition?: NativeRecognizer;
}

export interface NativeRecognizer {
  new (): NativeRecognition;
  readonly available?: (options: VoiceOptions) => Promise<VoicePack>;
  readonly install?: (options: VoiceOptions) => Promise<boolean>;
}

export function nativeVoiceAvailable(window: LocalSpeech): NativeRecognizer | undefined {
  if (
    !window.isSecureContext ||
    window.top !== window ||
    /\bElectron\//u.test(window.navigator.userAgent)
  ) {
    return undefined;
  }
  return [window.SpeechRecognition, window.webkitSpeechRecognition].find(
    (candidate) =>
      candidate !== undefined &&
      "processLocally" in candidate.prototype &&
      typeof candidate.available === "function",
  );
}

export const localVoice = (language: VoiceLanguage): VoiceOptions => ({
  langs: [language],
  processLocally: true,
});
