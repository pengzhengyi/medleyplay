/**
 * @file The search box: what to look for, and where, the Library or a music site.
 *
 * With the Library chosen, it searches as you type, and a field named as `artist:`
 * becomes a tag the words after it fill. Under it, a panel completes the tag or site a
 * word being typed begins, as `bi` begins `bilibili:` (Tab takes the first), and
 * suggests the artists the search names, each to show, its songs, or its albums; in
 * an empty box, resting the
 * pointer or pressing ↓ lists the tags instead. A site a plugin provides is a choice
 * too: there the box takes a link or a bare video code, and Enter looks it up.
 */

import {
  MagnifyingGlassIcon,
  MusicNotesIcon,
  MusicNotesSimpleIcon,
  UsersThreeIcon,
  VinylRecordIcon,
  XIcon,
} from "@phosphor-icons/react";
import { type Ref, useEffect, useId, useImperativeHandle, useMemo, useRef, useState } from "react";

import type { Track } from "../api";
import { initialOf } from "../format";
import { simplifiedChineseWords, useWords } from "../locale";
import { type ArtistLinks, NO_LINKS } from "../library/artistLinks";
import {
  FIELDS,
  FIELD_LABELS,
  type Field,
  fieldTyped,
  siteTyped,
  parseQuery,
  tagText,
} from "../library/query";
import { type Completion, completionsOf, suggestedArtists } from "../library/suggestions";
import { visibleSettingsSections } from "../library/settingsSections";

import { type Route, hrefOf, navigate } from "../routes";
import { useBindings } from "../shortcuts";
import { Cover } from "./Cover";
import { type PanelOption, SearchPanel } from "./SearchPanel";
import { SiteMark } from "./SiteMark";
import { Hint } from "./Hint";
import { VoiceSearch } from "./VoiceSearch";

/** How long after typing stops the search runs. */
const SETTLE_MS = 150;

/** How long the pointer rests on an empty box before the tags are listed. */
const HELP_AFTER_MS = 700;

const SITE_NAMES: Record<string, string> = { bilibili: "Bilibili" };
const LIBRARY = "library";
const SETTINGS_PREFIX = "settings:";

function settingsWords(query: string): string | undefined {
  const text = query.trimStart().toLowerCase();
  return text.startsWith(SETTINGS_PREFIX) ? text.slice(SETTINGS_PREFIX.length).trim() : undefined;
}

function sectionOptions(
  words: string,
  admin: boolean,
  t: (title: string) => string,
): PanelOption[] {
  return visibleSettingsSections(admin)
    .filter(({ id, title }) =>
      [id, title, simplifiedChineseWords(title)].some((name) => name.toLowerCase().includes(words)),
    )
    .map(({ id, title }) => ({
      key: id,
      className: "suggest-action",
      content: t(title),
      does: { go: { view: "settings", section: id } },
    }));
}

/** What a tag's value is, said in the box while it is empty. */
const VALUE_HINTS: Readonly<Record<Field, string>> = {
  artist: "an artist's name",
  album: "an album's name",
  song: "a song's title",
  kind: "songs, albums, or artists",
  rating: "at least so many stars, 1 to 5",
  favorite: "yes or no",
};

type SearchNotice =
  | { readonly kind: "clear" | "library" }
  | { readonly kind: "site"; readonly site: string }
  | { readonly kind: "remove"; readonly field: Field; readonly value?: string };

/** A tag in the box, or plain words typed before one. */
interface Token {
  readonly field?: Field;
  readonly value: string;
}

/** Return what the box asks, as a search's text: its tokens, then the tag or words typed. */
function textOf(tokens: readonly Token[], field: Field | undefined, typed: string): string {
  const last =
    field === undefined
      ? typed.trim()
      : typed.trim() === ""
        ? ""
        : tagText({ field, value: typed });
  return [
    ...tokens.map((token) =>
      token.field === undefined ? token.value : tagText({ field: token.field, value: token.value }),
    ),
    last,
  ]
    .filter(Boolean)
    .join(" ");
}

/** Return the tokens a search's text holds: its tags, its words left to type on. */
function tokensOf(text: string): { readonly tokens: readonly Token[]; readonly words: string } {
  const { tags, words } = parseQuery(text);
  return { tokens: tags.filter((tag) => tag.value !== ""), words };
}

export interface SearchBoxHandle {
  readonly focus: () => void;
  /** Focus global search in Bilibili mode without submitting or leaving the view. */
  readonly openBilibili: () => void;
}

/**
 * Search the Library as you type, showing what it found and suggesting the artists of
 * `tracks` it names, by any name `links` know; with a site chosen, `onLookUp` hears the
 * link or code typed when Enter is pressed.
 */
export function SearchBox({
  ref,
  route,
  admin,
  providers,
  onLookUp,
  lookupError,
  onSearchEdited,
  tracks = [],
  links,
}: {
  readonly ref?: Ref<SearchBoxHandle> | undefined;
  readonly route: Route;
  readonly admin: boolean;
  readonly providers: readonly string[];
  readonly onLookUp: (link: string) => void;
  readonly lookupError?: string | undefined;
  readonly onSearchEdited?: (() => void) | undefined;
  readonly tracks?: readonly Track[];
  readonly links?: ArtistLinks | undefined;
}) {
  const t = useWords();
  const shown = route.view === "search" ? route.query : "";
  const [tokens, setTokens] = useState(() => tokensOf(shown).tokens);
  const [field, setField] = useState<Field>();
  const [query, setQuery] = useState(() => tokensOf(shown).words);
  // The tag the first Backspace chose, which a second removes.
  const [picked, setPicked] = useState(false);
  // What the box last said to a screen reader: a tag removed, or the search cleared.
  const [notice, setNotice] = useState<SearchNotice>();
  const box = useRef<HTMLInputElement>(null);
  const [seen, setSeen] = useState(shown);
  const settling = useRef<ReturnType<typeof setTimeout>>(undefined);
  const keys = useBindings();
  const [chosen, setChosen] = useState(LIBRARY);
  const scope = providers.includes(chosen) ? chosen : LIBRARY;
  const site = scope === LIBRARY ? undefined : (SITE_NAMES[scope] ?? scope);
  const tagging = site === undefined;
  const tagged = tagging && (tokens.length > 0 || field !== undefined);
  const settings = tagging && !tagged ? settingsWords(query) : undefined;
  const tagsId = useId();
  const nameId = useId();
  const panelId = useId();
  const lookupErrorId = useId();
  // Whether the suggestions show, as typing opens them; whether the tags are listed instead.
  const [suggesting, setSuggesting] = useState(false);
  const [helping, setHelping] = useState(false);
  // The option the box points at, moved by the arrow keys; -1 for none.
  const [active, setActive] = useState(-1);
  const resting = useRef<ReturnType<typeof setTimeout>>(undefined);

  // Back, Forward, or a link changes the search shown; the box follows.
  if (shown !== seen) {
    const found = tokensOf(shown);
    setSeen(shown);
    setTokens(found.tokens);
    setField(undefined);
    setQuery(found.words);
    setPicked(false);
  }
  useEffect(
    () => () => {
      clearTimeout(settling.current);
      clearTimeout(resting.current);
    },
    [],
  );

  const searchFor = (text: string) => {
    clearTimeout(settling.current);
    settling.current = setTimeout(() => {
      // The search shown is the one asked, so the box keeps the tag being typed.
      setSeen(text);
      // The first letter opens the results; the rest change them in place.
      navigate({ view: "search", query: text }, { replace: route.view === "search" });
    }, SETTLE_MS);
  };

  /** Show `next` in the box, and search for what it asks. */
  const change = (next: {
    readonly tokens: readonly Token[];
    readonly field: Field | undefined;
    readonly query: string;
  }) => {
    onSearchEdited?.();
    setTokens(next.tokens);
    setField(next.field);
    setQuery(next.query);
    setPicked(false);
    setNotice(undefined);
    setSuggesting(true);
    setHelping(false);
    setActive(-1);
    searchFor(textOf(next.tokens, next.field, next.query));
  };

  /** Keep the tag being typed as a tag of its own, leaving the box for words. */
  const keepTag = () => {
    if (field !== undefined) {
      change({
        tokens: query.trim() === "" ? tokens : [...tokens, { field, value: query.trim() }],
        field: undefined,
        query: "",
      });
    }
  };

  /** Remove the token at `at`, saying so. */
  const remove = (at: number) => {
    const token = tokens[at];
    change({ tokens: tokens.filter((_, each) => each !== at), field, query });
    if (token?.field !== undefined) {
      setNotice({ kind: "remove", field: token.field, value: token.value });
    }
  };

  /** Empty the box, tags and all. */
  const clear = () => {
    if (settings !== undefined) {
      onSearchEdited?.();
      setQuery("");
      close();
    } else {
      change({ tokens: [], field: undefined, query: "" });
    }
    setNotice({ kind: "clear" });
  };

  /** Backspace at the start: choose the tag before the caret, then remove it. */
  const backspace = () => {
    if (field !== undefined) {
      if (picked) {
        change({ tokens, field: undefined, query });
        setNotice({ kind: "remove", field });
      } else {
        setPicked(true);
      }
      return;
    }
    const last = tokens.at(-1);
    if (last === undefined) {
      return;
    }
    if (last.field === undefined) {
      change({
        tokens: tokens.slice(0, -1),
        field: undefined,
        query: `${last.value} ${query}`.trimEnd(),
      });
    } else if (picked) {
      remove(tokens.length - 1);
    } else {
      setPicked(true);
    }
  };

  const empty = tagging && !tagged && query === "";
  const text = textOf(tokens, field, query);
  const artists = useMemo(
    () => (tagging && settings === undefined ? suggestedArtists(tracks, text, links) : []),
    [tagging, settings, tracks, text, links],
  );

  /** The cover holding the photo of the artist whose songs write `name`, if it has one. */
  const photoOf = (name: string, id: string | undefined) => {
    const known = links ?? NO_LINKS;
    return known.photoOf(known.groupOfBound(name, id), id);
  };

  /** Close the panel. */
  const close = () => {
    setSuggesting(false);
    setHelping(false);
    setActive(-1);
  };

  /** Leave the search for `to`, emptying the box. */
  const leaveFor = (to: Route) => {
    onSearchEdited?.();
    clearTimeout(settling.current);
    close();
    // The search shown stays the one seen, so the box doesn't fill again before it goes.
    setTokens([]);
    setField(undefined);
    setQuery("");
    setPicked(false);
    setNotice(undefined);
    navigate(to, { replace: to.view === "settings" && hrefOf(to) === location.hash });
  };

  /** Search `place`, the Library or a site, with `typed` in the box and no tags. */
  const searchIn = (place: string, typed = "", { showResults = true } = {}) => {
    onSearchEdited?.();
    setChosen(place);
    setTokens([]);
    setField(undefined);
    setQuery(typed);
    setPicked(false);
    clearTimeout(settling.current);
    if (showResults) searchFor(typed.trim());
    close();
    setNotice(
      place === LIBRARY ? { kind: "library" } : { kind: "site", site: SITE_NAMES[place] ?? place },
    );
  };
  useImperativeHandle(ref, () => ({
    focus: () => {
      box.current?.focus();
    },
    openBilibili: () => {
      if (!providers.includes("bilibili")) return;
      box.current?.focus();
      searchIn("bilibili", scope === "bilibili" ? query : "", { showResults: false });
    },
  }));

  /** The option starting `tag`, after the words `before` it. */
  const tagOption = (tag: Field, before?: string): PanelOption => ({
    key: tag,
    className: "suggest-tag",
    content: (
      <>
        <code>{tag}:</code>
        <span className="suggest-meta">{t(VALUE_HINTS[tag])}</span>
      </>
    ),
    does: before === undefined ? { tag } : { tag, before },
  });

  /** The option searching `site` for `rest`. */
  const siteOption = (site: string, rest?: string): PanelOption => ({
    key: `site-${site}`,
    className: "suggest-tag",
    content: (
      <>
        <code>{site}:</code>
        <span className="suggest-meta">
          {t("search {{site}}", { site: SITE_NAMES[site] ?? site })}
        </span>
      </>
    ),
    does: rest === undefined ? { site } : { site, rest },
  });

  // The tags and sites the word being typed begins, offered first; Tab takes the first.
  const completing =
    tagging && settings === undefined && field === undefined
      ? completionsOf(query, providers)
      : undefined;
  const completed: readonly PanelOption[] = (completing?.completions ?? []).map(
    (each: Completion, at) => ({
      ...("tag" in each
        ? tagOption(each.tag, completing?.before)
        : siteOption(each.site, completing?.before)),
      ...(at === 0 && { shortcut: "Tab" }),
    }),
  );

  // Each artist the search names, to show, its songs, or its albums; then grouping by artist.
  const suggested: readonly PanelOption[] =
    artists.length === 0
      ? []
      : [
          ...artists.flatMap((artist): PanelOption[] => [
            {
              key: `${artist.id ?? artist.link}-page`,
              row: artist.id ?? artist.link,
              className: "suggest-artist",
              title:
                artist.name === ""
                  ? t("Go to the songs with no artist")
                  : t("Go to {{artist}}", { artist: artist.name }),
              content: (
                <>
                  <Cover
                    size="small"
                    cover={photoOf(artist.link, artist.id)}
                    className="suggest-initial"
                  >
                    {initialOf(artist.name)}
                  </Cover>
                  <span className="suggest-name">{artist.name || t("No artist")}</span>{" "}
                  <span className="suggest-meta">{t("song_count", { count: artist.count })}</span>
                </>
              ),
              does: {
                go: {
                  view: "artist",
                  name: artist.link,
                  ...(artist.id !== undefined && { id: artist.id }),
                },
              },
            },
            {
              key: `${artist.id ?? artist.link}-songs`,
              row: artist.id ?? artist.link,
              className: "suggest-chip",
              title: t("Only {{artist}}'s songs in the Library", { artist: artist.name }),
              content: (
                <>
                  <MusicNotesIcon aria-hidden />
                  <span className="suggest-chip-label">{t("Songs")}</span>
                </>
              ),
              does: { go: { view: "library", artist: artist.link } },
            },
            {
              key: `${artist.id ?? artist.link}-albums`,
              row: artist.id ?? artist.link,
              className: "suggest-chip",
              title: t("Only the albums {{artist}} sings on", { artist: artist.name }),
              content: (
                <>
                  <VinylRecordIcon aria-hidden />
                  <span className="suggest-chip-label">{t("Albums")}</span>
                </>
              ),
              does: { go: { view: "albums", artist: artist.link } },
            },
          ]),
          {
            key: "group",
            className: "suggest-action",
            content: (
              <>
                <UsersThreeIcon aria-hidden />
                {t("Group the Library by artist")}
              </>
            ),
            does: { go: { view: "library", group: "artist" } },
          },
        ];

  const options: readonly PanelOption[] =
    helping && empty
      ? [...FIELDS.map((each) => tagOption(each)), ...providers.map((each) => siteOption(each))]
      : suggesting
        ? settings !== undefined
          ? sectionOptions(settings, admin, t)
          : [...completed, ...suggested]
        : [];
  const open = options.length > 0;
  const noSettings = settings !== undefined && suggesting && !open;
  const lookupAlert = !open && !noSettings ? lookupError : undefined;
  // The option pointed at, while the options still hold it.
  const pointed = active < options.length ? active : -1;

  /** Do what `option` does: leave for a view, or start its tag and type on. */
  const choose = (option: PanelOption) => {
    if ("go" in option.does) {
      leaveFor(option.does.go);
    } else if ("site" in option.does) {
      searchIn(option.does.site, option.does.rest);
      box.current?.focus();
    } else {
      const before = option.does.before ?? "";
      change({
        tokens: before === "" ? tokens : [...tokens, { value: before }],
        field: option.does.tag,
        query: "",
      });
      setSuggesting(false);
      box.current?.focus();
    }
  };
  const rows = new Map(
    artists.map((artist) => [artist.id ?? artist.link, artist.name || t("No artist")]),
  );
  const fieldName = (field: Field) => t(FIELD_LABELS[field]);
  const tagName = (field: Field, value: string) =>
    t("{{field}}: {{value}}", {
      field: fieldName(field),
      value,
    });
  const fieldLabel = (field: Field) => t("{{field}}:", { field: fieldName(field) });
  const noticeText = () => {
    switch (notice?.kind) {
      case "clear":
        return t("Search cleared.");
      case "library":
        return t("Searching the Library.");
      case "site":
        return t("Searching {{site}}.", { site: notice.site });
      case "remove":
        return notice.value === undefined
          ? t("{{field}} removed.", { field: fieldName(notice.field) })
          : t("{{tag}} removed.", { tag: tagName(notice.field, notice.value) });
      default:
        return "";
    }
  };
  const pickedTag =
    !picked || !tagging ? undefined : field !== undefined ? "typing" : tokens.length - 1;
  const placeholder =
    site !== undefined
      ? t("Paste a {{site}} link or a BV or av code", { site })
      : field !== undefined
        ? t(VALUE_HINTS[field])
        : tokens.length > 0
          ? t("More words, or a tag")
          : t("Search songs, artists, albums");

  return (
    <search
      className="search"
      onPointerLeave={() => {
        clearTimeout(resting.current);
        if (document.activeElement !== box.current) {
          setHelping(false);
        }
      }}
    >
      {providers.length > 0 && (
        <div className="scope" role="radiogroup" aria-label={t("Search in")}>
          <label title={t("Library")}>
            <input
              type="radio"
              name="scope"
              checked={scope === LIBRARY}
              onChange={() => {
                onSearchEdited?.();
                setChosen(LIBRARY);
              }}
            />
            <MusicNotesSimpleIcon className="site-mark" weight="bold" aria-hidden />
            <span className="visually-hidden">{t("Library")}</span>
          </label>
          {providers.map((provider) => (
            <label key={provider} title={SITE_NAMES[provider] ?? provider}>
              <input
                type="radio"
                name="scope"
                checked={scope === provider}
                onChange={() => {
                  onSearchEdited?.();
                  setChosen(provider);
                }}
              />
              <SiteMark name={SITE_NAMES[provider] ?? provider} />
            </label>
          ))}
        </div>
      )}
      <div
        className="search-field"
        onPointerEnter={() => {
          clearTimeout(resting.current);
          if (empty) {
            resting.current = setTimeout(() => {
              setHelping(true);
            }, HELP_AFTER_MS);
          }
        }}
      >
        <MagnifyingGlassIcon className="search-glass" weight="regular" aria-hidden />
        <span className="visually-hidden" id={nameId}>
          {t("Search")}
        </span>
        {tagged && (
          <span className="search-tags">
            {tokens.map((token, at) =>
              token.field === undefined ? (
                <span key={at} className="search-words">
                  {token.value}
                </span>
              ) : (
                <span
                  key={at}
                  className="search-tag"
                  data-picked={pickedTag === at ? "true" : undefined}
                  title={pickedTag === at ? t("Press Backspace again to remove") : undefined}
                >
                  <span className="search-tag-field">{fieldLabel(token.field)}</span> {token.value}
                  <button
                    type="button"
                    className="search-tag-remove"
                    aria-label={t("Remove {{tag}}", { tag: tagName(token.field, token.value) })}
                    title={t("Remove")}
                    onClick={(event) => {
                      event.preventDefault();
                      remove(at);
                      box.current?.focus();
                    }}
                  >
                    <XIcon weight="bold" aria-hidden />
                  </button>
                </span>
              ),
            )}
            {field !== undefined && (
              <span
                className="search-tag typing"
                data-picked={pickedTag === "typing" ? "true" : undefined}
                title={pickedTag === "typing" ? t("Press Backspace again to remove") : undefined}
              >
                <span className="search-tag-field">{fieldLabel(field)}</span>
              </span>
            )}
          </span>
        )}
        {tagged && (
          // The tags as words, describing the box without their remove buttons.
          <span className="visually-hidden" id={tagsId}>
            {[
              ...tokens.map((token) =>
                token.field === undefined ? token.value : tagName(token.field, token.value),
              ),
              ...(field === undefined ? [] : [fieldLabel(field)]),
            ].join(" ")}
          </span>
        )}
        <Hint name={t("Search")} keys={keys.search} showOnFocus={false}>
          <input
            ref={box}
            id="search"
            type="search"
            role="combobox"
            aria-expanded={open}
            aria-controls={open ? panelId : undefined}
            aria-autocomplete="list"
            aria-activedescendant={
              open && pointed >= 0 ? `${panelId}-${String(pointed)}` : undefined
            }
            // The tags sit in the label too; they describe the box, and don't name it.
            aria-labelledby={nameId}
            aria-describedby={
              [tagged ? tagsId : "", lookupAlert ? lookupErrorId : ""].filter(Boolean).join(" ") ||
              undefined
            }
            value={query}
            placeholder={placeholder}
            onChange={(event) => {
              const text = event.currentTarget.value;
              if (!tagging) {
                onSearchEdited?.();
                setQuery(text);
                return;
              }
              if (!tagged && settingsWords(text) !== undefined) {
                onSearchEdited?.();
                clearTimeout(settling.current);
                setQuery(text);
                setHelping(false);
                setSuggesting(true);
                setActive(0);
                return;
              }
              if (settings !== undefined && text === "") {
                clear();
                return;
              }
              const named = siteTyped(text, providers);
              if (named !== undefined) {
                // A site's name and a colon searches that site, as its button does.
                searchIn(named.site, named.rest);
                return;
              }
              const pasted = (event.nativeEvent as InputEvent).inputType === "insertFromPaste";
              const found = tokensOf(text);
              if (pasted && field === undefined && found.tokens.length > 0) {
                // Tags pasted in become tags, as if typed.
                change({
                  tokens: [...tokens, ...found.tokens],
                  field: undefined,
                  query: found.words,
                });
                return;
              }
              const typed = fieldTyped(text);
              if (typed === undefined) {
                change({ tokens, field, query: text });
                return;
              }
              const before: readonly Token[] =
                typed.before === ""
                  ? []
                  : [
                      field === undefined
                        ? { value: typed.before }
                        : { field, value: typed.before },
                    ];
              change({ tokens: [...tokens, ...before], field: typed.field, query: "" });
            }}
            onBlur={close}
            onFocus={() => {
              if (settings !== undefined) {
                setSuggesting(true);
                setActive(0);
              }
            }}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing) return;
              const at = event.currentTarget;
              if (tagging && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
                event.preventDefault();
                if (!open) {
                  if (empty) {
                    setHelping(true);
                    setActive(0);
                  } else {
                    setSuggesting(true);
                    setActive(event.key === "ArrowDown" ? 0 : -1);
                  }
                  return;
                }
                const step = event.key === "ArrowDown" ? 1 : -1;
                if (settings !== undefined) {
                  setActive((pointed + step + options.length) % options.length);
                  return;
                }
                // From none to the first and on to the last, then back to none.
                setActive((was) => {
                  const next = was + step;
                  return next >= options.length ? -1 : next < -1 ? options.length - 1 : next;
                });
                return;
              }
              if (open && event.key === "Enter" && pointed >= 0) {
                event.preventDefault();
                const chosen = options[pointed];
                if (chosen !== undefined) {
                  choose(chosen);
                }
                return;
              }
              if (open && event.key === "Tab" && !event.shiftKey && completed.length > 0) {
                // Tab takes the completion pointed at, or else the first.
                event.preventDefault();
                const taken = pointed >= 0 && pointed < completed.length ? pointed : 0;
                const chosen = options[taken];
                if (chosen !== undefined) {
                  choose(chosen);
                }
                return;
              }
              if (open && event.key === "Escape") {
                event.preventDefault();
                close();
                return;
              }
              if (
                tagging &&
                event.key === "Backspace" &&
                at.selectionStart === 0 &&
                at.selectionEnd === 0
              ) {
                if (field !== undefined || tokens.length > 0) {
                  event.preventDefault();
                  // A held key repeats; only a second press removes the tag chosen.
                  if (!event.repeat) {
                    backspace();
                  }
                }
                return;
              }
              if (!tagging && event.key === "Backspace" && at.value === "") {
                // Backspace in an empty box leaves the site, as it removes a tag.
                event.preventDefault();
                searchIn(LIBRARY);
                return;
              }
              if (tagging && event.key === "Escape" && (tagged || query !== "")) {
                event.preventDefault();
                clear();
                return;
              }
              if (event.key !== "Shift") {
                setPicked(false);
              }
              if (tagging && event.key === "Enter" && field !== undefined) {
                event.preventDefault();
                keepTag();
              }
              if (site !== undefined && event.key === "Enter" && query.trim() !== "") {
                event.preventDefault();
                onLookUp(query.trim());
                setQuery("");
              }
            }}
          />
        </Hint>
        {tagging && (tagged || query !== "") && (
          <button
            type="button"
            className="icon search-clear"
            aria-label={t("Clear search")}
            title={t("Clear search (Esc)")}
            onClick={(event) => {
              event.preventDefault();
              clear();
              box.current?.focus();
            }}
          >
            <XIcon aria-hidden />
          </button>
        )}
        <VoiceSearch
          input={box}
          label={t("Search")}
          scope={`${scope}:${hrefOf(route)}`}
          value={query}
          onText={(text) => {
            if (tagging && !tagged && settingsWords(text) !== undefined) {
              onSearchEdited?.();
              clearTimeout(settling.current);
              setQuery(text);
              setHelping(false);
              setSuggesting(true);
              setActive(0);
            } else if (tagging) {
              change({ tokens, field, query: text });
            } else {
              onSearchEdited?.();
              setQuery(text);
            }
          }}
        />
        <span className="visually-hidden" aria-live="polite">
          {pickedTag === undefined
            ? noticeText()
            : t("Tag chosen. Press Backspace again to remove it.")}
        </span>
      </div>
      {open && (
        <SearchPanel
          id={panelId}
          label={t(helping && empty ? "Search by" : "Suggestions")}
          options={options}
          active={pointed}
          rows={rows}
          onChoose={choose}
        />
      )}
      {noSettings && (
        <div className="search-panel" role="status">
          {t("No matching settings.")}
        </div>
      )}
      {lookupAlert && (
        <div className="search-panel search-lookup-error" id={lookupErrorId} role="alert">
          {lookupAlert}
        </div>
      )}
    </search>
  );
}
