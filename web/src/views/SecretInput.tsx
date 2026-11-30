/** @file A labelled field for a secret, such as a password or a key, that can show what's typed. */

import { EyeIcon, EyeSlashIcon } from "@phosphor-icons/react";
import { type InputHTMLAttributes, type ReactNode, type Ref, useId, useState } from "react";

import { useWords } from "../locale";

type SecretInputProps = Omit<InputHTMLAttributes<HTMLInputElement>, "type"> & {
  /** The label's words. */
  label: ReactNode;
  /** What the field holds, in lower case and in the interface's language: "password", "key". */
  secret: string;
  /** The class of the label, which holds the words and the field. */
  labelClassName?: string;
  ref?: Ref<HTMLInputElement>;
};

/**
 * A field whose typing is hidden, with an eye at its end that shows it, and hides it
 * again. The field is named by its label's words alone, not the eye's.
 */
export function SecretInput({ label, secret, labelClassName, ref, ...input }: SecretInputProps) {
  const t = useWords();
  const labelId = useId();
  const [shown, setShown] = useState(false);
  return (
    <label className={labelClassName}>
      <span id={labelId}>{label}</span>
      <span className="secret-input">
        <input {...input} ref={ref} type={shown ? "text" : "password"} aria-labelledby={labelId} />
        <button
          type="button"
          className="icon"
          aria-label={t("Show {{secret}}", { secret })}
          aria-pressed={shown}
          title={shown ? t("Hide {{secret}}", { secret }) : t("Show {{secret}}", { secret })}
          onClick={() => {
            setShown((now) => !now);
          }}
        >
          {shown ? <EyeSlashIcon aria-hidden /> : <EyeIcon aria-hidden />}
        </button>
      </span>
    </label>
  );
}
