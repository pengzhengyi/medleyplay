/** @file An ordinary search input with an optional local speech control. */

import { type ComponentProps, useRef } from "react";
import { VoiceSearch } from "./VoiceSearch";

export function VoiceQuery({
  voiceLabel,
  onText,
  voiceVisible = true,
  voiceScope,
  ...inputProps
}: Omit<ComponentProps<"input">, "ref" | "onChange"> & {
  readonly voiceLabel: string;
  readonly onText: (text: string) => void;
  readonly voiceVisible?: boolean;
  readonly voiceScope?: string | undefined;
}) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <div className="voice-query">
      <input
        {...inputProps}
        ref={input}
        onChange={(event) => {
          onText(event.currentTarget.value);
        }}
      />
      <VoiceSearch
        input={input}
        label={voiceLabel}
        visible={voiceVisible && !inputProps.disabled && !inputProps.readOnly}
        scope={voiceScope}
        value={inputProps.value}
        onText={onText}
      />
    </div>
  );
}
