/** @file A one-shot Auto-Match start, bound to the displayed song roster. */

import { type RefObject, useCallback, useLayoutEffect, useRef, useState } from "react";

import { api, type LyricsMatch, type LyricsMatchPage } from "../api";
import { interfaceLanguage, useWords } from "../locale";

type Phase = "checking" | "confirm" | "starting" | "started";

interface Opening {
  readonly songs: readonly number[] | undefined;
  readonly location: string;
  readonly stop: AbortController;
}

export function usePageLyricsOpening(
  page: LyricsMatchPage,
  accountId: number,
  ids: readonly number[],
  unavailable: string,
  rosterChanged: string,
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
  const showRoster = useCallback((songs: readonly number[]) => {
    const pending = intent.current;
    if (pending === undefined || pending.songs !== undefined || pending.stop.signal.aborted) return;
    const reviewed = { ...pending, songs };
    intent.current = reviewed;
    setOpening(reviewed);
    setPhase("confirm");
  }, []);
  const start = async (pending: Opening, confirmed: boolean) => {
    if (pending.songs === undefined || !stillOpen(pending)) return;
    const now = current.current;
    if (JSON.stringify(pending.songs) !== JSON.stringify(now.ids)) {
      setPhase("confirm");
      setError(rosterChanged);
      return;
    }
    if (now.unavailable) {
      setPhase("confirm");
      return;
    }
    setPhase("starting");
    setError("");
    try {
      const read = await api.startPageLyricsMatch(
        page,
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
    count: opening?.songs?.length ?? 0,
    changed: opening?.songs !== undefined && JSON.stringify(opening.songs) !== JSON.stringify(ids),
    error,
    showRoster,
    show: () => {
      if (intent.current !== undefined) return;
      const pending = {
        songs: page.kind === "album" ? current.current.ids : undefined,
        location: window.location.href,
        stop: new AbortController(),
      };
      intent.current = pending;
      setOpening(pending);
      setError("");
      setPhase("checking");
      if (page.kind === "artist") return;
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
