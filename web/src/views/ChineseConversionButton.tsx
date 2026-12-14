/** @file The shared convert and undo icon for Chinese drafts. */

import { ArrowCounterClockwiseIcon } from "@phosphor-icons/react";

import { useWords } from "../locale";
import { Hint } from "./Hint";

export function ChineseConversionButton({
  undo,
  label,
  disabled,
  onClick,
}: {
  readonly undo: boolean;
  readonly label?: string;
  readonly disabled: boolean;
  readonly onClick: () => void;
}) {
  const t = useWords();
  const name = t(label ?? (undo ? "Undo conversion" : "Convert to Simplified Chinese"));
  return (
    <Hint name={name} keys={[]}>
      <button
        type="button"
        className="icon"
        aria-label={name}
        disabled={disabled}
        onClick={onClick}
      >
        {undo ? (
          <ArrowCounterClockwiseIcon aria-hidden />
        ) : (
          <span className="chinese-conversion-mark" aria-hidden="true" />
        )}
      </button>
    </Hint>
  );
}
