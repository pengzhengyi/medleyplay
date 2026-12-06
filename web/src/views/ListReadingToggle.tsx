/** @file The reading control shared by lists that normally mount only nearby rows. */

import { CheckIcon, InfoIcon, ListBulletsIcon } from "@phosphor-icons/react";
import { useId } from "react";

import { useWords } from "../locale";
import { Hint } from "./Hint";

/** Switches renderers without changing which items the list contains. */
export function ListReadingToggle({
  pressed,
  disabled,
  onToggle,
}: {
  readonly pressed: boolean;
  readonly disabled?: boolean;
  readonly onToggle: () => void;
}) {
  const t = useWords();
  const helpId = useId();
  const help = t(
    "Shows the full list for browser Find and screen readers. May be slower on large lists.",
  );
  const Icon = pressed ? CheckIcon : ListBulletsIcon;
  return (
    <div className="list-reading-controls">
      <Hint name={help} keys={[]} openOnPress>
        <button type="button" className="list-reading-help" aria-label={t("About reading mode")}>
          <InfoIcon size="1rem" aria-hidden />
        </button>
      </Hint>
      <button
        type="button"
        className="list-reading-toggle"
        aria-pressed={pressed}
        aria-describedby={helpId}
        disabled={disabled}
        onClick={onToggle}
      >
        <Icon size="1em" weight="bold" aria-hidden />
        {t("Reading mode")}
      </button>
      <span id={helpId} hidden>
        {help}
      </span>
    </div>
  );
}
