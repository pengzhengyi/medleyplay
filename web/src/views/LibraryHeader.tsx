/** @file Search, account, and device controls above the Library. */

import {
  CloudSlashIcon,
  DeviceMobileSpeakerIcon,
  GithubLogoIcon,
  KeyboardIcon,
  WaveformIcon,
} from "@phosphor-icons/react";
import { type Ref, memo } from "react";

import type { Mode, Track, WaitingDevice } from "../api";
import type { ArtistLinks } from "../library/artistLinks";
import { useWords } from "../locale";
import { checkable, offlineBecause } from "../mode";
import { type Route, hrefOf } from "../routes";
import { CheckNetwork } from "./CheckNetwork";
import { Hint } from "./Hint";
import { type NavAccount, AccountMenu } from "./Nav";
import { SearchBox, type SearchBoxHandle } from "./SearchBox";
import { ThemeSwitch } from "./ThemeSwitch";
import { WaitingDevices } from "./WaitingDevices";
import type { LibraryNavigationActions } from "./useLibraryNavigationActions";

export interface LibraryHeaderProps extends Pick<
  LibraryNavigationActions,
  "onLookUp" | "onModeChecked" | "onOpenDevices" | "onOpenShortcuts"
> {
  readonly route: Route;
  readonly admin: boolean;
  readonly providers: readonly string[];
  readonly tracks: readonly Track[];
  readonly links: ArtistLinks;
  readonly mode: Mode | null;
  readonly stillSince: string | null;
  readonly waitingDevices: readonly WaitingDevice[];
  readonly helpKeys: readonly string[];
  readonly account: NavAccount;
  readonly headerRef: Ref<HTMLElement>;
  readonly searchRef?: Ref<SearchBoxHandle> | undefined;
  readonly lookupError?: string | undefined;
  readonly onSearchEdited?: (() => void) | undefined;
  readonly devicesButtonRef: Ref<HTMLButtonElement>;
}

/** The Library's top header, updated by navigation data and its own controls. */
export const LibraryHeader = memo(function LibraryHeader({
  route,
  admin,
  providers,
  tracks,
  links,
  mode,
  stillSince,
  waitingDevices,
  helpKeys,
  account,
  headerRef,
  searchRef,
  lookupError,
  onSearchEdited,
  devicesButtonRef,
  onLookUp,
  onModeChecked,
  onOpenDevices,
  onOpenShortcuts,
}: LibraryHeaderProps) {
  const t = useWords();
  return (
    <header ref={headerRef} className="top">
      <h1>
        <a className="wordmark" href={hrefOf({ view: "library" })} aria-label="medleyplay">
          <WaveformIcon weight="bold" aria-hidden />
          <span className="wordmark-name">medleyplay</span>
        </a>
      </h1>
      <SearchBox
        ref={searchRef}
        route={route}
        admin={admin}
        providers={providers}
        onLookUp={onLookUp}
        lookupError={lookupError}
        onSearchEdited={onSearchEdited}
        tracks={tracks}
        links={links}
      />
      <div className="header-notices">
        {mode !== null && !mode.online && (
          <span className="mode-note">
            <a
              className="mode-note-link"
              href={hrefOf({ view: "settings" })}
              title={t("See the network in Settings")}
            >
              <CloudSlashIcon weight="bold" aria-hidden />
              <span>
                {t(stillSince === mode.since ? "Still offline" : "Offline")}
                <span className="why">
                  {t(": {{reason}}", { reason: t(offlineBecause(mode) ?? "") })}
                </span>
              </span>
            </a>
            {checkable(mode) && <CheckNetwork onChecked={onModeChecked} />}
          </span>
        )}
        {admin && <WaitingDevices waiting={waitingDevices} />}
      </div>
      <ThemeSwitch />
      <button
        ref={devicesButtonRef}
        type="button"
        className="icon listen-button"
        aria-label={t("Devices")}
        title={t("Devices")}
        onClick={onOpenDevices}
      >
        <DeviceMobileSpeakerIcon weight="regular" aria-hidden />
      </button>
      <Hint name={t("Keyboard shortcuts")} keys={helpKeys}>
        <button
          type="button"
          className="icon keys-button"
          aria-label={t("Keyboard shortcuts")}
          onClick={onOpenShortcuts}
        >
          <KeyboardIcon weight="regular" aria-hidden />
        </button>
      </Hint>
      <span className="header-account">
        <AccountMenu account={account} />
      </span>
      <a
        className="icon"
        href="https://github.com/pengzhengyi/medleyplay"
        target="_blank"
        rel="noopener noreferrer"
        aria-label={t("View medleyplay on GitHub (opens in a new tab)")}
        title={t("View medleyplay on GitHub (opens in a new tab)")}
      >
        <GithubLogoIcon aria-hidden />
      </a>
    </header>
  );
});
