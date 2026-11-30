/** @file A labelled field for a secret, such as a password or a key, that can show what's typed. */

import { EyeIcon, EyeSlashIcon } from "@phosphor-icons/react";
import {
  type InputHTMLAttributes,
  type ReactNode,
  type Ref,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";

import { useWords } from "../locale";

/** What a secret field holds, which names its toggle: "Show password", "Show key". */
export type SecretKind = "password" | "key" | "token" | "proxy URL";

const TOGGLE_NAMES = {
  password: { show: "Show password", hide: "Hide password" },
  key: { show: "Show key", hide: "Hide key" },
  token: { show: "Show token", hide: "Hide token" },
  "proxy URL": { show: "Show proxy URL", hide: "Hide proxy URL" },
} as const satisfies Record<SecretKind, { show: string; hide: string }>;

type SecretInputProps = Omit<InputHTMLAttributes<HTMLInputElement>, "type" | "id"> & {
  /** The label's words. */
  label: ReactNode;
  secret: SecretKind;
  /** The class of the box that holds the label and the field. */
  labelClassName?: string;
  ref?: Ref<HTMLInputElement>;
};

/**
 * A field whose typing is hidden, with an eye at its end that shows it and hides it
 * again. Submitting the field's form hides it too, so a password manager still sees a
 * password field. The eye sits beside the field, outside its label, so the field is
 * named by the label's words alone. A shown secret is never spellchecked or corrected,
 * which in some browsers would send it to a server.
 */
export function SecretInput({ label, secret, labelClassName, ref, ...input }: SecretInputProps) {
  const t = useWords();
  const inputId = useId();
  const [shown, setShown] = useState(false);
  const field = useRef<HTMLInputElement | null>(null);
  const keep = useCallback(
    (node: HTMLInputElement | null) => {
      field.current = node;
      if (typeof ref === "function") ref(node);
      else if (ref) ref.current = node;
    },
    [ref],
  );
  useEffect(() => {
    const form = field.current?.form;
    if (!form) return;
    const hide = () => {
      setShown(false);
    };
    form.addEventListener("submit", hide);
    return () => {
      form.removeEventListener("submit", hide);
    };
  }, []);
  const names = TOGGLE_NAMES[secret];
  const boxClass = labelClassName === undefined ? "secret-field" : `secret-field ${labelClassName}`;
  return (
    <div className={boxClass}>
      <label className="secret-label" htmlFor={inputId}>
        {label}
      </label>
      <span className="secret-input">
        <input
          {...input}
          ref={keep}
          id={inputId}
          type={shown ? "text" : "password"}
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
        />
        <button
          type="button"
          className="icon secret-toggle"
          aria-label={t(names.show)}
          aria-pressed={shown}
          title={t(shown ? names.hide : names.show)}
          onMouseDown={(event) => {
            // Keeps the caret in the field, as Safari does without asking.
            event.preventDefault();
          }}
          onClick={() => {
            setShown((now) => !now);
          }}
        >
          {shown ? <EyeSlashIcon aria-hidden /> : <EyeIcon aria-hidden />}
        </button>
      </span>
    </div>
  );
}
