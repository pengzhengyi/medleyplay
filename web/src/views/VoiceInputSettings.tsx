/** @file Device speech language and the fallback when no app microphone is available. */

import { useWords } from "../locale";
import { useVoiceInput } from "./voiceInputContext";

export function VoiceInputSettings() {
  const t = useWords();
  const voice = useVoiceInput();
  if (voice === null) return null;
  return (
    <>
      {voice.recognizer !== undefined && (
        <>
          <label>
            <input
              type="checkbox"
              role="switch"
              checked={voice.enabled}
              onChange={(event) => {
                voice.setEnabled(event.currentTarget.checked);
              }}
            />
            {t("Try on-device voice input")}
          </label>
          {voice.enabled && (
            <label className="language-select">
              {t("Voice input language")}
              <select
                value={voice.choice}
                onChange={({ currentTarget: { value } }) => {
                  if (value === "auto" || value === "en-US" || value === "zh-CN")
                    voice.choose(value);
                }}
              >
                <option value="auto">{t("Interface language")}</option>
                <option value="en-US" lang="en">
                  English
                </option>
                <option value="zh-CN" lang="zh-Hans">
                  普通话
                </option>
              </select>
            </label>
          )}
          <p className="hint">
            {t(
              "Experimental. Works only when your browser can recognize speech on this device. Voice audio is not sent to a server.",
            )}
          </p>
        </>
      )}
      <p className="hint">
        {t(
          "If a search field has no microphone button, focus it and use your keyboard or device dictation, if available. Your device controls how that audio is processed.",
        )}
      </p>
    </>
  );
}
