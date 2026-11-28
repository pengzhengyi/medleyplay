/**
 * @file A Track's mark as a song or an album, named for screen readers and pointers alike.
 *
 * A settled kind, as named or split, has a solid mark; a guessed one an outline.
 */

import { MusicNoteSimpleIcon, VinylRecordIcon } from "@phosphor-icons/react";

import { type Kind, type KindReason, kindSettled } from "../api";
import { type Words, useWords } from "../locale";
import { LyricsBadge } from "./LyricsBadge";
import { type LyricsSubject, useLyricsLabel } from "./lyricsAvailability";

const UNSETTLED: Readonly<Partial<Record<KindReason, string>>> = {
  length: "guessed from its length",
  default: "as no one named it",
};

interface KindMarkProps {
  readonly kind: Kind;
  readonly reason: KindReason;
  readonly lyrics?: LyricsSubject | undefined;
  readonly besideTitle?: boolean;
}

/** A note for a song, a record for an album in one file; solid once settled. */
export function KindMark(props: KindMarkProps) {
  const t = useWords();
  return <KindMarkWithWords {...props} t={t} />;
}

/** A kind mark using its caller's translator, such as the one shared by an album gallery. */
export function KindMarkWithWords({
  kind,
  reason,
  lyrics,
  besideTitle = false,
  t,
}: KindMarkProps & { readonly t: Words }) {
  const lyricsLabel = useLyricsLabel(lyrics, t);
  const album = kind === "album";
  const settled = kindSettled(reason);
  const named = t(album ? "Album" : "Song");
  const kindLabel = settled
    ? named
    : t("{{kind}}, {{reason}}", { kind: named, reason: t(UNSETTLED[reason] ?? "") });
  const label = lyricsLabel === undefined ? kindLabel : [kindLabel, lyricsLabel].join(t(", "));
  const weight = settled ? "fill" : "regular";
  return (
    <span
      className={`kind-mark kind-${kind}${settled ? "" : " guessed"}${besideTitle ? " title-kind" : ""}`}
      role="img"
      aria-label={label}
      title={label}
    >
      {album ? (
        <VinylRecordIcon weight={weight} aria-hidden />
      ) : (
        <MusicNoteSimpleIcon weight={weight} aria-hidden />
      )}
      <LyricsBadge label={lyricsLabel} />
    </span>
  );
}
