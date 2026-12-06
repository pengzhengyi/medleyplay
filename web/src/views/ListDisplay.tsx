/** @file Chooses how much of a continuously scrollable list is rendered at once. */

import { CaretDownIcon, CheckIcon } from "@phosphor-icons/react";
import * as Menu from "@radix-ui/react-dropdown-menu";
import { useId, useRef, useState } from "react";

import { useWords } from "../locale";
import { Hint } from "./Hint";

function DisplayIcon({ all }: { readonly all: boolean }) {
  return (
    <svg viewBox="0 0 24 24" width="1.125rem" height="1.125rem" aria-hidden>
      <rect x={3} y={3} width={18} height={18} rx={3} fill="none" stroke="currentColor" />
      <rect x={6} y={all ? 6 : 9} width={12} height={all ? 12 : 6} rx={1.5} fill="currentColor" />
    </svg>
  );
}

/** Selects Partial or All without changing the list's items or scroll container. */
export function ListDisplay({
  all,
  iconOnly = false,
  disabled,
  onChange,
}: {
  readonly all: boolean;
  readonly iconOnly?: boolean;
  readonly disabled?: boolean;
  readonly onChange: (all: boolean) => void;
}) {
  const t = useWords();
  const helpId = useId();
  const help = t(
    "Both modes scroll through every item. All makes the full list available to browser Find and screen readers. Large lists may be slower.",
  );
  const mode = all ? "all" : "partial";
  const display = t("Display: {{mode}}", { mode: t(all ? "All" : "Partial") });
  const trigger = useRef<HTMLButtonElement>(null);
  const restoreFocus = useRef(false);
  const [open, setOpen] = useState(false);
  const [container, setContainer] = useState<HTMLDialogElement | null>(null);

  return (
    <Menu.Root
      modal={false}
      open={open}
      onOpenChange={(next) => {
        if (next) setContainer(trigger.current?.closest("dialog") ?? null);
        setOpen(next);
      }}
    >
      <Hint name={`${display} · ${help}`} keys={[]} hideContent={open}>
        <Menu.Trigger asChild>
          <button
            ref={trigger}
            type="button"
            className={`list-display-trigger${iconOnly ? " list-display-icon" : ""}`}
            data-display={mode}
            aria-label={iconOnly ? display : undefined}
            aria-describedby={helpId}
            disabled={disabled}
          >
            {iconOnly ? (
              <DisplayIcon all={all} />
            ) : (
              <>
                {display}
                <CaretDownIcon weight="bold" aria-hidden />
              </>
            )}
          </button>
        </Menu.Trigger>
      </Hint>
      <span id={helpId} hidden>
        {help}
      </span>
      <Menu.Portal container={container}>
        <Menu.Content
          className="track-menu list-display-menu"
          align="end"
          sideOffset={5}
          collisionPadding={8}
          onPointerDown={(event) => {
            event.stopPropagation();
          }}
          onEscapeKeyDown={() => {
            restoreFocus.current = true;
          }}
          onCloseAutoFocus={(event) => {
            if (!restoreFocus.current) return;
            restoreFocus.current = false;
            event.preventDefault();
            trigger.current?.focus({ preventScroll: true });
          }}
        >
          <Menu.Label className="list-display-note">{t("Display")}</Menu.Label>
          <Menu.RadioGroup
            className="track-menu-group"
            value={mode}
            onValueChange={(value) => {
              if (value !== mode) onChange(value === "all");
            }}
          >
            {(["partial", "all"] as const).map((choice) => (
              <Menu.RadioItem
                key={choice}
                className="track-menu-item"
                value={choice}
                disabled={disabled}
                onSelect={() => {
                  restoreFocus.current = true;
                }}
              >
                <DisplayIcon all={choice === "all"} />
                {t(choice === "all" ? "All" : "Partial")}
                <Menu.ItemIndicator className="list-display-mark">
                  <CheckIcon weight="bold" aria-hidden />
                </Menu.ItemIndicator>
              </Menu.RadioItem>
            ))}
          </Menu.RadioGroup>
          <div className="list-display-note">{help}</div>
        </Menu.Content>
      </Menu.Portal>
    </Menu.Root>
  );
}
