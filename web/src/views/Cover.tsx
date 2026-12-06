/** @file A song's or an album's cover, with a stand-in where there is none to show. */

import { MusicNotesIcon } from "@phosphor-icons/react";
import { type ReactNode, type Ref, useState } from "react";

import { type CoverSize, coverUrl } from "../api";

/**
 * The image `cover` names at `size`, or `children` (a note by default) when it names
 * none or the image can't be loaded. The image is decorative unless `alt` names it.
 */
export function Cover({
  cover,
  size,
  className,
  children,
  alt = "",
  ref,
  defer = false,
  onError,
}: {
  readonly cover: string | null;
  /** The required image resolution. */
  readonly size: CoverSize;
  readonly className?: string;
  readonly children?: ReactNode;
  readonly alt?: string;
  readonly ref?: Ref<HTMLSpanElement>;
  /** Reserve the cover's box without starting a request until its size is known. */
  readonly defer?: boolean;
  readonly onError?: () => void;
}) {
  const [failed, setFailed] = useState<string | undefined>(undefined);
  const [named, setNamed] = useState(cover);
  if (named !== cover) {
    // Another cover: a failure of the one before, even of this one earlier, is forgotten.
    setNamed(cover);
    setFailed(undefined);
  }
  const source = cover === null || cover === "" ? undefined : coverUrl(cover, size);
  const shown = !defer && source !== failed ? source : undefined;
  return (
    <span
      ref={ref}
      className={className === undefined ? "cover" : `cover ${className}`}
      aria-hidden={alt === "" ? true : undefined}
    >
      {shown === undefined ? (
        (children ?? <MusicNotesIcon weight="duotone" aria-hidden />)
      ) : (
        <img
          key={size}
          src={shown}
          alt={alt}
          loading="lazy"
          decoding="async"
          onError={() => {
            setFailed(shown);
            onError?.();
          }}
        />
      )}
    </span>
  );
}
