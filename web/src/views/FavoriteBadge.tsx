/** @file The favorite mark shared by artist and album tiles. */

import { HeartIcon } from "@phosphor-icons/react";

import { useWords } from "../locale";

/** A favorite tile's heart, named in the interface language. */
export function FavoriteBadge() {
  const t = useWords();
  return (
    <span className="favorite-badge" title={t("Favorite")}>
      <HeartIcon weight="fill" aria-hidden />
      <span className="visually-hidden">{t("Favorite")}</span>
    </span>
  );
}
