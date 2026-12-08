/** @file Choose which Chinese script conversion the lyrics editor offers. */

import { useId } from "react";

import {
  type ChineseScriptPreference,
  setChineseScriptPreference,
  useChineseScriptPreference,
} from "../chineseScriptPreference";
import { useWords } from "../locale";
import { Hint, Hints } from "./Hint";

const OPTIONS = [
  ["default", "Default", "Keep text as written. Don't offer a conversion button."],
  [
    "simplified",
    "Prefer Simplified Chinese",
    "Offer a button to convert Chinese lyrics to Simplified Chinese.",
  ],
  [
    "traditional",
    "Prefer Traditional Chinese",
    "Offer a button to convert Chinese lyrics to Traditional Chinese.",
  ],
] as const satisfies readonly (readonly [ChineseScriptPreference, string, string])[];

export function ChineseScriptSettings() {
  const t = useWords();
  const preference = useChineseScriptPreference();
  const name = useId();
  const help = useId();

  return (
    <fieldset className="chinese-script" aria-describedby={help}>
      <legend>{t("Chinese script")}</legend>
      <div className="chinese-script-options">
        <Hints>
          {OPTIONS.map(([value, label, hint]) => (
            <label className="chinese-script-choice" key={value}>
              <Hint name={t(hint)} keys={[]}>
                <input
                  type="radio"
                  name={name}
                  checked={preference === value}
                  onChange={() => {
                    setChineseScriptPreference(value);
                  }}
                />
              </Hint>
              <span className="chinese-script-label">{t(label)}</span>
            </label>
          ))}
        </Hints>
      </div>
      <p className="hint" id={help}>
        {t(
          "This choice only offers a conversion button under Lyrics → Text. It never converts text automatically.",
        )}
      </p>
    </fieldset>
  );
}
