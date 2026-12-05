/**
 * @file Whether a newer release of the app is out, from the repository's GitHub releases.
 *
 * macOS installs updates only for signed apps, so the app says a release is out and
 * opens its page. A desktop release is tagged `desktop-v<major>.<minor>.<patch>`; the
 * repository's other releases, drafts, and prereleases are passed over.
 */

/** The repository's releases, newest first, as GitHub's API lists them. */
export const RELEASES = "https://api.github.com/repos/pengzhengyi/medleyplay/releases?per_page=100";

const PAGES = "https://github.com/pengzhengyi/medleyplay/releases/";
const TAG = /^desktop-v(\d+)\.(\d+)\.(\d+)$/;

export interface Release {
  version: string;
  /** The release's page, where its DMG is. */
  url: string;
}

function parts(version: string): number[] | undefined {
  const found = /^(\d+)\.(\d+)\.(\d+)$/.exec(version);
  return found === null ? undefined : found.slice(1).map(Number);
}

function newer(one: number[], other: number[]): boolean {
  for (let index = 0; index < one.length; index += 1) {
    const difference = (one[index] ?? 0) - (other[index] ?? 0);
    if (difference !== 0) return difference > 0;
  }
  return false;
}

/** Return the newest published desktop release above `current`, if any. */
export function newerRelease(releases: unknown, current: string): Release | undefined {
  const mine = parts(current);
  if (!Array.isArray(releases) || mine === undefined) return undefined;
  let best: { numbers: number[]; release: Release } | undefined;
  for (const entry of releases as unknown[]) {
    if (typeof entry !== "object" || entry === null) continue;
    const { tag_name: tag, draft, prerelease, html_url: url } = entry as Record<string, unknown>;
    if (draft !== false || prerelease !== false || typeof tag !== "string") continue;
    if (typeof url !== "string" || !url.startsWith(PAGES)) continue;
    const found = TAG.exec(tag);
    if (found === null) continue;
    const numbers = found.slice(1).map(Number);
    if (newer(numbers, mine) && (best === undefined || newer(numbers, best.numbers))) {
      best = { numbers, release: { version: numbers.join("."), url } };
    }
  }
  return best?.release;
}
