/** @file Keyboard input owns its logical target; React renders the latest destination. */

import {
  type KeyboardEvent,
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

import { useWords } from "../locale";
import { QueueKeyboardMove, type QueueKeyboardDestination } from "./queueKeyboardMove";

export interface QueueKeyboardCommands {
  readonly revision: object;
  readonly titleOf: (key: string) => string;
  readonly positionOf: (key: string) => string;
  readonly commit: (source: string, target: string, revision: object) => boolean;
}

interface Session {
  readonly move: QueueKeyboardMove;
  readonly revision: object;
  readonly title: string;
}

/** Handle a single keyboard move without installing a second drag sensor. */
export function useQueueKeyboardMove(
  keys: readonly string[],
  commands: QueueKeyboardCommands,
  list: RefObject<HTMLOListElement | null>,
  pointerActive: boolean,
) {
  const words = useWords();
  const session = useRef<Session | undefined>(undefined);
  const latest = useRef({ keys, commands, words });
  const [destination, setDestination] = useState<QueueKeyboardDestination>();
  const [announcement, setAnnouncement] = useState("");
  const [focusRequest, setFocusRequest] = useState<{ readonly key: string }>();

  const cancel = useCallback((restoreFocus: boolean) => {
    const active = session.current;
    session.current = undefined;
    if (active) {
      active.move.cancel();
      setDestination(undefined);
      setAnnouncement(
        latest.current.words("{{title}} stays where it was.", { title: active.title }),
      );
      setFocusRequest(restoreFocus ? { key: active.move.source } : undefined);
    } else if (!restoreFocus) {
      setFocusRequest(undefined);
    }
  }, []);
  const clearFocusRequest = useCallback(() => {
    setFocusRequest(undefined);
  }, []);
  const onFocus = useCallback(
    (target: Element) => {
      const active = session.current;
      if (!active) return;
      const handle = target.closest("[data-sortable-handle]");
      const row = handle?.closest<HTMLElement>("[data-queue-row]");
      if (!row || !list.current?.contains(row) || row.dataset.queueRow !== active.move.source) {
        cancel(false);
      }
    },
    [cancel, list],
  );

  useLayoutEffect(() => {
    latest.current = { keys, commands, words };
    if (session.current && (session.current.revision !== commands.revision || pointerActive)) {
      cancel(false);
    }
  }, [keys, commands, words, pointerActive, cancel]);

  useEffect(
    () => () => {
      session.current?.move.cancel();
      session.current = undefined;
    },
    [],
  );

  const onKeyDown = (event: KeyboardEvent<HTMLOListElement>): boolean => {
    const active = session.current;
    const current = latest.current;
    const pickup = event.key === " " || event.key === "Enter";
    if (!active) {
      if (!pickup || event.repeat || pointerActive || !(event.target instanceof Element))
        return false;
      const handle = event.target.closest("[data-sortable-handle]");
      const row = handle?.closest<HTMLElement>("[data-queue-row]");
      const key = row?.dataset.queueRow;
      if (!handle || !row || !list.current?.contains(row) || !key || !current.keys.includes(key))
        return false;
      event.preventDefault();
      event.stopPropagation();
      const move = new QueueKeyboardMove(current.keys, key);
      const title = current.commands.titleOf(key);
      session.current = { move, revision: current.commands.revision, title };
      setFocusRequest(undefined);
      setDestination(move.destination);
      setAnnouncement(current.words("Picked up {{title}}.", { title }));
      return true;
    }
    if (event.key === "Tab") {
      cancel(false);
      return false;
    }
    if (event.target instanceof Element) {
      onFocus(event.target);
      if (session.current === undefined) return false;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      cancel(true);
      return true;
    }
    const direction = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : undefined;
    if (!pickup && direction === undefined) return false;
    event.preventDefault();
    event.stopPropagation();
    if (active.revision !== current.commands.revision) {
      cancel(false);
      return true;
    }
    if (direction !== undefined) {
      const before = active.move.destination.target;
      active.move.step(direction);
      const target = active.move.destination;
      setDestination(target);
      if (before !== target.target) {
        setAnnouncement(
          current.words("{{title}} would play {{place}}.", {
            title: active.title,
            place: current.commands.positionOf(target.target),
          }),
        );
      }
      return true;
    }
    if (event.repeat) return true;
    session.current = undefined;
    const result = active.move.finish();
    setDestination(undefined);
    if (!result) return true;
    const position = current.commands.positionOf(result.target);
    const moved =
      result.source !== result.target &&
      current.commands.commit(result.source, result.target, active.revision);
    setAnnouncement(
      moved
        ? current.words("{{title}} plays {{place}}.", { title: active.title, place: position })
        : current.words("{{title}} stays where it was.", { title: active.title }),
    );
    setFocusRequest({ key: result.source });
    return true;
  };

  return { destination, announcement, focusRequest, onKeyDown, cancel, onFocus, clearFocusRequest };
}
