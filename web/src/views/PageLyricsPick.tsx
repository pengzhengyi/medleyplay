/** @file Review one exact ready lyrics choice without finding or choosing anything new. */

import { CaretLeftIcon } from "@phosphor-icons/react";
import { useEffect, useState } from "react";

import { api, type LyricsMatchPage, type LyricsOption } from "../api";
import { useWords } from "../locale";
import { LYRICS_SITE_NAMES } from "../lyrics";

export function PageLyricsPick({
  page,
  pick,
  heading,
  onBack,
  onEdit,
}: {
  readonly page: LyricsMatchPage;
  readonly pick: number;
  readonly heading: string;
  readonly onBack: () => void;
  readonly onEdit?: (() => void) | undefined;
}) {
  const t = useWords();
  const [option, setOption] = useState<LyricsOption>();
  const [error, setError] = useState("");
  useEffect(() => {
    let open = true;
    api.pageLyricsPick(page, pick).then(
      (read) => {
        if (open) setOption(read);
      },
      (failure: unknown) => {
        if (open) setError(failure instanceof Error ? failure.message : String(failure));
      },
    );
    return () => {
      open = false;
    };
  }, [page, pick]);
  return (
    <section aria-labelledby={heading} className="lyrics-editor">
      <header className="lyrics-editor-head">
        <button type="button" className="songs-back" onClick={onBack}>
          <CaretLeftIcon weight="bold" aria-hidden />
          {t("Match lyrics")}
        </button>
        <h2 id={heading} className="songs-title" tabIndex={-1}>
          {t("Review pick")}
        </h2>
      </header>
      {error ? (
        <p role="alert">{t(error)}</p>
      ) : option === undefined ? (
        <p role="status" aria-busy="true">
          {t("Reading the lyrics…")}
        </p>
      ) : (
        <>
          <p>
            <strong>{option.title}</strong>
            <br />
            {[option.artist, option.album, LYRICS_SITE_NAMES[option.provider]]
              .filter(Boolean)
              .join(t(", "))}
          </p>
          {option.instrumental ? (
            <p>{t("Instrumental")}</p>
          ) : (
            <pre className="album-lyrics-preview">{option.text}</pre>
          )}
        </>
      )}
      {onEdit !== undefined && (
        <button type="button" className="dialog-button" onClick={onEdit}>
          {t("Edit lyrics")}
        </button>
      )}
    </section>
  );
}
