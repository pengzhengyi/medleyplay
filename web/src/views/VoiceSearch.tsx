/** @file One opt-in voice input control beside an editable search field. */

import { MicrophoneIcon, StopIcon } from "@phosphor-icons/react";
import { type RefObject, useLayoutEffect, useRef, useState } from "react";

import type { NativeRecognition } from "../library/nativeVoice";
import { useWords } from "../locale";
import { useVoiceInput } from "./voiceInputContext";

let active: (() => void) | undefined;
const LISTEN_LIMIT_MS = 15_000;

const ERRORS: Readonly<Record<string, string>> = {
  "not-allowed": "Microphone access was denied. You can still type.",
  "audio-capture": "The microphone is unavailable. You can still type.",
  "no-speech": "No speech was heard. Try again or type.",
};

function fieldVisible(field: HTMLElement): boolean {
  return (
    typeof field.checkVisibility !== "function" ||
    field.checkVisibility({ visibilityProperty: true })
  );
}

export function VoiceSearch({
  input,
  label,
  onText,
  visible = true,
  scope,
  value,
}: {
  readonly input: RefObject<HTMLInputElement | null>;
  readonly label: string;
  readonly onText: (text: string) => void;
  readonly visible?: boolean;
  readonly scope?: string | undefined;
  readonly value?: string | number | readonly string[] | undefined;
}) {
  const voice = useVoiceInput();
  const t = useWords();
  const [status, setStatus] = useState<"starting" | "listening" | "stopping">();
  const [error, setError] = useState("");
  const button = useRef<HTMLButtonElement>(null);
  const session = useRef<{ readonly cancel: () => void; readonly stop: () => void }>(undefined);
  const apply = useRef(onText);
  useLayoutEffect(() => {
    apply.current = onText;
  }, [onText]);
  useLayoutEffect(
    () => () => {
      session.current?.cancel();
    },
    [scope, value, visible, voice?.enabled, voice?.language, voice?.pack],
  );

  if (!visible || !voice?.enabled || !voice.recognizer) return null;
  const { recognizer, language, pack } = voice;

  const start = () => {
    const field = input.current;
    if (field === null || field.disabled || field.readOnly || pack !== "available") return;
    active?.();
    button.current?.focus({ preventScroll: true });
    setError("");
    let recognition: NativeRecognition;
    try {
      recognition = new recognizer();
      recognition.processLocally = true;
      if (!Object.is(recognition.processLocally, true))
        throw new Error("Local recognition required");
      recognition.lang = language;
      recognition.continuous = false;
      recognition.interimResults = false;
    } catch {
      setError("Voice input is unavailable. You can still type.");
      return;
    }

    const original = field.value;
    const from = field.selectionStart ?? original.length;
    const to = field.selectionEnd ?? from;
    let transcript = "";
    let live = true;
    let started = false;
    const observer =
      typeof ResizeObserver === "undefined"
        ? undefined
        : new ResizeObserver(() => {
            if (!fieldVisible(field)) cancel();
          });

    const finish = (reason?: string) => {
      if (!live) return;
      live = false;
      session.current = undefined;
      active = undefined;
      clearTimeout(timer);
      recognition.onstart = recognition.onend = recognition.onresult = recognition.onerror = null;
      field.removeEventListener("input", edited);
      window.removeEventListener("keydown", escape, true);
      window.removeEventListener("pagehide", cancel);
      document.removeEventListener("focusin", movedFocus);
      document.removeEventListener("visibilitychange", visibilityChanged);
      observer?.disconnect();
      setStatus(undefined);
      if (reason !== undefined) setError(reason);
    };
    const abort = (reason?: string) => {
      if (!live) return;
      finish(reason);
      try {
        recognition.abort();
      } catch {
        // The browser can end recognition before it handles cancellation.
      }
    };
    const cancel = () => {
      abort();
    };
    const edited = () => {
      cancel();
      setError("");
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      cancel();
    };
    const visibilityChanged = () => {
      if (document.hidden) cancel();
    };
    const movedFocus = (event: FocusEvent) => {
      if (event.target !== button.current && event.target !== field) cancel();
    };
    const timer = setTimeout(() => {
      abort("Voice input timed out. Try again or type.");
    }, LISTEN_LIMIT_MS);

    session.current = {
      cancel,
      stop: () => {
        if (!started) {
          cancel();
        } else {
          setStatus("stopping");
          try {
            recognition.stop();
          } catch {
            abort("Voice input is unavailable. You can still type.");
          }
        }
      },
    };
    active = cancel;
    field.addEventListener("input", edited);
    window.addEventListener("keydown", escape, true);
    window.addEventListener("pagehide", cancel);
    document.addEventListener("focusin", movedFocus);
    document.addEventListener("visibilitychange", visibilityChanged);
    observer?.observe(field);
    recognition.onstart = () => {
      if (!live) return;
      started = true;
      setStatus("listening");
    };
    recognition.onresult = ({ results }) => {
      if (!live) return;
      transcript = Array.from(results)
        .filter((result) => result.isFinal)
        .map((result) => result[0].transcript.trim())
        .filter(Boolean)
        .join(" ");
    };
    recognition.onerror = ({ error }) => {
      finish(ERRORS[error] ?? "Voice input is unavailable. You can still type.");
    };
    recognition.onend = () => {
      if (!live) return;
      if (!started || transcript === "") {
        finish("No speech was heard. Try again or type.");
        return;
      }
      finish();
      if (
        !field.isConnected ||
        field.disabled ||
        field.readOnly ||
        !fieldVisible(field) ||
        field.value !== original
      )
        return;
      const next = original.slice(0, from) + transcript + original.slice(to);
      apply.current(next);
      if (document.activeElement === button.current || document.activeElement === field) {
        field.focus();
        requestAnimationFrame(() => {
          if (document.activeElement === field && field.value === next) {
            field.setSelectionRange(from + transcript.length, from + transcript.length);
          }
        });
      }
    };
    setStatus("starting");
    try {
      recognition.start();
    } catch {
      finish("Voice input is unavailable. You can still type.");
    }
  };

  if (pack === "unavailable") {
    return voice.setupFailed ? (
      <span className="hint" role="status">
        {t("Voice setup failed. You can still type.")}
      </span>
    ) : null;
  }
  const settingUp = pack === "downloading";
  const setup = pack === "downloadable";
  if (setup && !recognizer.install) return null;
  const microphone = status !== undefined;
  const name = t(
    setup
      ? "Set up voice input"
      : settingUp
        ? "Setting up voice input…"
        : microphone
          ? "Stop voice input"
          : "Dictate {{field}}",
    { field: label },
  );
  return (
    <span className="voice-search">
      <button
        ref={button}
        className="icon voice-search-button"
        type="button"
        aria-label={name}
        title={name}
        disabled={settingUp || status === "stopping"}
        data-listening={microphone || undefined}
        onClick={() => {
          if (setup) voice.setup();
          else if (session.current) session.current.stop();
          else start();
        }}
      >
        {microphone ? <StopIcon aria-hidden /> : <MicrophoneIcon aria-hidden />}
      </button>
      <span className="voice-search-status" role="status" aria-atomic="true">
        {voice.setupFailed
          ? t("Voice setup failed. You can still type.")
          : error
            ? t(error)
            : settingUp
              ? name
              : status === "starting"
                ? t("Starting microphone…")
                : status === "listening"
                  ? t("Listening…")
                  : status === "stopping"
                    ? t("Finishing voice input…")
                    : ""}
      </span>
    </span>
  );
}
