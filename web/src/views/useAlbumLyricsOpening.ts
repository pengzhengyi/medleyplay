/** @file The album heading's one-shot Auto-Match start, bound to the displayed songs. */

import { type RefObject, useLayoutEffect, useRef, useState } from "react";

import { api, type LyricsMatch } from "../api";
import { interfaceLanguage, useWords } from "../locale";

type Phase = "checking" | "confirm" | "starting" | "started";

interface Opening {
  readonly songs: readonly number[];
  readonly location: string;
  readonly stop: AbortController;
}

export function useAlbumLyricsOpening(
  album: string,
  artist: string,
  accountId: number,
  ids: readonly number[],
  unavailable: string,
  dialog: RefObject<HTMLDialogElement | null>,
  started: (statuses: readonly LyricsMatch[]) => void,
) {
  const t = useWords();
  const [opening, setOpening] = useState<Opening>();
  const [phase, setPhase] = useState<Phase>("checking");
  const [error, setError] = useState("");
  const current = useRef({ ids, unavailable });
  const intent = useRef<Opening>(undefined);
  useLayoutEffect(() => {
    current.current = { ids, unavailable };
  }, [ids, unavailable]);
  useLayoutEffect(
    () => () => {
      intent.current?.stop.abort();
    },
    [],
  );
  const stillOpen = (pending: Opening) =>
    !pending.stop.signal.aborted &&
    window.location.href === pending.location &&
    dialog.current?.open !== false;
  const start = async (pending: Opening, confirmed: boolean) => {
    if (!stillOpen(pending)) return;
    const now = current.current;
    if (JSON.stringify(pending.songs) !== JSON.stringify(now.ids)) {
      setPhase("confirm");
      setError(t("The album's songs changed. Reopen Match lyrics to see the current songs."));
      return;
    }
    if (now.unavailable) {
      setPhase("confirm");
      return;
    }
    setPhase("starting");
    setError("");
    try {
      const read = await api.startAlbumLyricsMatch(
        album,
        artist,
        { account_id: accountId, songs: pending.songs, confirmed },
        interfaceLanguage(),
      );
      if (stillOpen(pending)) {
        started(read);
        setPhase("started");
      }
    } catch (failure) {
      if (stillOpen(pending)) {
        setError(t(failure instanceof Error ? failure.message : String(failure)));
        setPhase("confirm");
      }
    }
  };
  return {
    open: opening !== undefined,
    phase,
    count: opening?.songs.length ?? 0,
    changed: opening !== undefined && JSON.stringify(opening.songs) !== JSON.stringify(ids),
    error,
    show: () => {
      if (intent.current !== undefined) return;
      const pending = {
        songs: current.current.ids,
        location: window.location.href,
        stop: new AbortController(),
      };
      intent.current = pending;
      setOpening(pending);
      setError("");
      setPhase("checking");
      void api
        .preferences()
        .catch(() => undefined)
        .then((preferences) => {
          if (!stillOpen(pending)) return;
          if (preferences?.lyrics_match_confirmation === "direct") void start(pending, false);
          else setPhase("confirm");
        });
    },
    confirm: () => {
      if (opening !== undefined && phase === "confirm") void start(opening, true);
    },
    close: () => {
      if (dialog.current?.open) return;
      intent.current?.stop.abort();
      intent.current = undefined;
      setOpening(undefined);
    },
  };
}
