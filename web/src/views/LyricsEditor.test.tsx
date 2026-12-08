import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Lyrics } from "../api";
import type { ComponentProps } from "react";
import { setChineseScriptPreference } from "../chineseScriptPreference";
import * as conversion from "../lyricsConversion";
import { lyricsFoundOf, lyricsOf, lyricsOptionOf, serve, trackOf } from "../testing/server";
import { LyricsEditor, type SyncPlayer } from "./LyricsEditor";
import { LanguageSelect } from "./LanguageSelect";
import { SongsControlsContext } from "./songsControls";

/** *Melt* as plain lyrics, not synced yet: three lines. */
const PLAIN = lyricsOf({
  synced: false,
  lines: [],
  plain: "朝目が覚めて\n真っ先に思い浮かぶ\n君のこと",
  text: "朝目が覚めて\n真っ先に思い浮かぶ\n君のこと",
});

/** The player, playing this song `seconds` in. */
function playingAt(seconds: number, change: Partial<SyncPlayer> = {}): SyncPlayer {
  return {
    current: true,
    playing: true,
    seconds,
    start: vi.fn(),
    toggle: vi.fn(),
    seek: vi.fn(),
    ...change,
  };
}

function editing(
  lyrics: Lyrics | null,
  player: SyncPlayer = playingAt(0),
  song?: ComponentProps<typeof LyricsEditor>["song"],
) {
  const save = vi.fn<(text: string, instrumental: boolean) => Promise<unknown>>(() =>
    Promise.resolve(undefined),
  );
  const forget = vi.fn(() => Promise.resolve(null));
  const controls = { headingId: "lyrics-title", onBack: vi.fn(), onLock: vi.fn(), onDone: vi.fn() };
  const element = (
    shown: SyncPlayer,
    changes: Partial<ComponentProps<typeof LyricsEditor>> = {},
  ) => (
    <SongsControlsContext value={controls}>
      <LyricsEditor
        load={() => Promise.resolve(lyrics)}
        save={save}
        forget={forget}
        player={shown}
        song={song}
        {...changes}
      />
    </SongsControlsContext>
  );
  const { rerender } = render(element(player));
  return {
    save,
    forget,
    controls,
    region: () => screen.getByRole("region", { name: "Lyrics" }),
    play: (next: SyncPlayer) => {
      rerender(element(next));
    },
    refresh: (load: () => Promise<Lyrics | null>) => {
      const refreshVersion = { refreshVersion: "new lyrics" };
      rerender(element(player, { load, ...refreshVersion }));
    },
  };
}

describe("editing a song's lyrics", () => {
  it("labels the field Lyrics and puts the format example inside the empty field", async () => {
    const { region } = editing(null);
    const panel = within(region());
    await panel.findByText("None yet");

    const field = panel.getByRole("textbox", { name: /^Lyrics$/u });

    expect(field).toHaveValue("");
    expect(field).toHaveAttribute("placeholder", expect.stringContaining("[00:12.34]"));
    expect(panel.queryByText(/Paste plain text or add an LRC/u)).not.toBeInTheDocument();
  });

  it("translates LRC help after a language switch without modifying the text to save", async () => {
    const { region, save } = editing(null);
    await within(region()).findByText("None yet");
    const field = within(region()).getByRole("textbox", { name: "Lyrics" });
    const text = "[00:12.34]The lantern is still lit";
    const language = render(<LanguageSelect />).getByRole("combobox", { name: "Language" });
    const user = userEvent.setup();
    await user.click(field);
    await user.paste(text);

    try {
      await user.selectOptions(language, "zh-Hans");

      const panel = within(screen.getByRole("region", { name: "歌词" }));
      const translated = panel.getByRole("textbox", { name: "歌词" });
      expect(translated).toHaveValue(text);
      expect(translated).toHaveAttribute("placeholder", expect.stringContaining("纯文本"));
      await user.click(panel.getByRole("button", { name: "保存歌词" }));
      expect(save).toHaveBeenCalledExactlyOnceWith(text, false);
    } finally {
      await user.selectOptions(language, "auto");
    }
  });

  it("starts from the lyrics shown, saying where they came from", async () => {
    const { region } = editing(lyricsOf());

    expect(await within(region()).findByText("Found on LRCLIB")).toBeVisible();
    expect(within(region()).getByRole("textbox", { name: "Lyrics" })).toHaveValue(
      "[00:12.34]朝目が覚めて\n",
    );
  });

  it("shows new lyrics and their source in a clean open editor", async () => {
    const { region, refresh } = editing(null);
    await within(region()).findByText("None yet");

    refresh(() => Promise.resolve(PLAIN));

    expect(await within(region()).findByText("Found on LRCLIB")).toBeVisible();
    expect(within(region()).getByRole("textbox")).toHaveValue(PLAIN.text);
  });

  it("refreshes unchanged lyrics after a rejected save and keeps the right source with the text", async () => {
    const { region, refresh, save } = editing(PLAIN);
    await within(region()).findByText("Found on LRCLIB");
    save.mockRejectedValueOnce(new Error("Temporarily unavailable."));
    await userEvent.click(within(region()).getByRole("button", { name: "Save lyrics" }));
    expect(await within(region()).findByRole("alert")).toHaveTextContent(
      "Temporarily unavailable.",
    );

    refresh(() => Promise.resolve(lyricsOf({ origin: "household", text: "Updated words" })));

    expect(await within(region()).findByText("Yours")).toBeVisible();
    expect(within(region()).getByRole("textbox")).toHaveValue("Updated words");
  });

  it("offers recovery after a result read fails even without album or duration metadata", async () => {
    let first = true;
    serve({
      "GET /api/tracks/7/lyrics/found": () => {
        if (!first) return { body: lyricsFoundOf() };
        first = false;
        return { status: 503, body: { detail: "Read interrupted." } };
      },
    });
    const { region } = editing(
      null,
      playingAt(0),
      trackOf(7, "Melt", { artist: "ryo", album: "", duration_ms: null }),
    );
    const entry = within(region()).getByRole("button", { name: "Find" });
    expect(within(region()).getByText(/Your provider may charge/u)).toBeVisible();
    expect(entry).toHaveAccessibleDescription(/Your provider may charge/u);
    await userEvent.click(entry);
    const finder = within(screen.getByRole("region", { name: "Find lyrics" }));
    expect(await finder.findByRole("alert")).toHaveTextContent("Read interrupted.");

    await userEvent.click(finder.getByRole("button", { name: "Retry reading results" }));

    expect(await finder.findByRole("list", { name: "Lyrics found" })).toBeVisible();
    expect(finder.queryByRole("alert")).not.toBeInTheDocument();
    expect(finder.getByRole("button", { name: "Find" })).toBeEnabled();
  });

  it("keeps a draft entered before the refresh finishes", async () => {
    const { region, refresh, save } = editing(null);
    await within(region()).findByText("None yet");
    let answer: (lyrics: Lyrics) => void = () => undefined;
    const response = new Promise<Lyrics>((resolve) => {
      answer = resolve;
    });
    const load = vi.fn(() => response);

    refresh(load);
    await waitFor(() => {
      expect(load).toHaveBeenCalledOnce();
    });
    const box = within(region()).getByRole("textbox");
    await userEvent.type(box, "My version");
    await act(async () => {
      answer(PLAIN);
      await response;
    });

    expect(box).toHaveValue("My version");
    expect(within(region()).getByText("Unsaved draft")).toBeVisible();
    expect(within(region()).queryByText("Found on LRCLIB")).not.toBeInTheDocument();
    await userEvent.click(within(region()).getByRole("button", { name: "Save lyrics" }));
    expect(save).toHaveBeenCalledExactlyOnceWith("My version", false);
  });

  it("saves the text as the household's, and goes back to the details", async () => {
    const { region, save, controls } = editing(null);
    const box = await within(region()).findByRole("textbox", {
      name: "Lyrics",
    });

    await userEvent.type(box, "Here comes the morning");
    await userEvent.click(within(region()).getByRole("button", { name: "Save lyrics" }));

    expect(save).toHaveBeenCalledWith("Here comes the morning", false);
    expect(controls.onDone).toHaveBeenCalledOnce();
  });

  it("marks a song instrumental without erasing the unsaved draft", async () => {
    const { region, save } = editing(PLAIN);
    const panel = within(region());
    await panel.findByText("Found on LRCLIB");
    const instrumental = panel.getByRole("button", { name: "Instrumental" });
    expect(instrumental).toHaveTextContent(/^Instrumental$/u);
    const field = panel.getByRole("textbox");
    const user = userEvent.setup();

    await user.hover(instrumental);
    expect(await screen.findByRole("tooltip")).toHaveTextContent("Mark this song as instrumental");
    expect(instrumental).toHaveAttribute("aria-pressed", "false");
    await user.click(instrumental);

    expect(instrumental).toHaveAttribute("aria-pressed", "true");
    expect(field).toBeDisabled();
    expect(save).not.toHaveBeenCalled();
    await user.click(instrumental);
    expect(instrumental).toHaveAttribute("aria-pressed", "false");
    expect(field).toBeEnabled();
    expect(field).toHaveValue(PLAIN.text);

    await user.click(instrumental);
    await user.click(panel.getByRole("button", { name: "Save lyrics" }));

    expect(save).toHaveBeenCalledWith("", true);
  });

  it("offers to remove only the household's own lyrics", async () => {
    const { region } = editing(lyricsOf());

    await within(region()).findByText("Found on LRCLIB");

    expect(within(region()).queryByRole("button", { name: "Remove yours" })).toBeNull();
  });

  it("removes the household's lyrics, and goes back to the details", async () => {
    const { region, forget, controls } = editing(lyricsOf({ origin: "household" }));

    await userEvent.click(await within(region()).findByRole("button", { name: "Remove yours" }));

    expect(forget).toHaveBeenCalledOnce();
    expect(controls.onDone).toHaveBeenCalledOnce();
  });

  it("says why lyrics were refused, and stays", async () => {
    const { region, save, controls } = editing(PLAIN);
    save.mockRejectedValueOnce(new Error("Lyrics have at most 2,000 timed lines."));
    await within(region()).findByText("Found on LRCLIB");

    await userEvent.click(within(region()).getByRole("button", { name: "Save lyrics" }));

    expect(await within(region()).findByRole("alert")).toHaveTextContent(
      "at most 2,000 timed lines",
    );
    expect(controls.onDone).not.toHaveBeenCalled();
  });
});

describe("syncing lyrics to the song", () => {
  it("stamps each line as Space is pressed, while the song plays", async () => {
    const { region, play, save } = editing(PLAIN, playingAt(0));
    await within(region()).findByText("Found on LRCLIB");
    await userEvent.click(within(region()).getByRole("button", { name: "Sync to the song" }));

    play(playingAt(12.34));
    await userEvent.keyboard(" ");
    play(playingAt(15.5));
    await userEvent.click(within(region()).getByRole("button", { name: "Stamp" }));
    await userEvent.click(within(region()).getByRole("button", { name: "Save lyrics" }));

    expect(save).toHaveBeenCalledWith(
      "[00:12.34]朝目が覚めて\n[00:15.50]真っ先に思い浮かぶ\n君のこと\n",
      false,
    );
  });

  it("plays the song from its start, and from a line's time", async () => {
    const player = playingAt(0);
    const { region } = editing(lyricsOf(), player);
    await within(region()).findByText("Found on LRCLIB");
    await userEvent.click(within(region()).getByRole("button", { name: "Sync to the song" }));

    await userEvent.click(within(region()).getByRole("button", { name: "Play from the start" }));
    await userEvent.click(within(region()).getByRole("button", { name: "Play from [00:12.34]" }));

    expect(player.start).toHaveBeenCalledOnce();
    expect(player.seek).toHaveBeenCalledWith(12.34);
  });

  it("moves a line, or every line, a tenth of a second", async () => {
    const { region, save } = editing(lyricsOf());
    await within(region()).findByText("Found on LRCLIB");
    await userEvent.click(within(region()).getByRole("button", { name: "Sync to the song" }));

    await userEvent.click(
      within(region()).getByRole("button", { name: "朝目が覚めて a tenth of a second later" }),
    );
    await userEvent.click(
      within(region()).getByRole("button", { name: "Every line a tenth of a second earlier" }),
    );
    await userEvent.click(
      within(region()).getByRole("button", { name: "Every line a tenth of a second earlier" }),
    );
    await userEvent.click(within(region()).getByRole("button", { name: "Save lyrics" }));

    expect(save).toHaveBeenCalledWith("[00:12.24]朝目が覚めて\n", false);
  });

  it("stamps nothing until the song plays, and says how to start", async () => {
    const { region } = editing(PLAIN, playingAt(0, { current: false, playing: false }));
    await within(region()).findByText("Found on LRCLIB");

    await userEvent.click(within(region()).getByRole("button", { name: "Sync to the song" }));

    expect(within(region()).getByRole("button", { name: "Stamp" })).toBeDisabled();
    expect(region()).toHaveTextContent("Play the song from the start, then press Space");
    expect(within(region()).getByRole("status")).toHaveTextContent("3 lines aren't stamped yet.");
  });
});

describe("converting a lyrics draft", () => {
  const CONVERT = "Convert to Simplified Chinese";
  const UNDO = "Undo conversion";

  beforeEach(() => {
    setChineseScriptPreference("simplified");
  });

  afterEach(() => {
    setChineseScriptPreference("default");
  });

  it("keeps conversion out of the editor by default", async () => {
    setChineseScriptPreference("default");
    const detect = vi.spyOn(conversion, "convertLyrics");
    vi.useFakeTimers();
    try {
      const { region } = editing(lyricsOf({ text: "春風吹过" }));
      const panel = within(region());
      await act(async () => vi.advanceTimersByTimeAsync(200));
      await act(async () => vi.advanceTimersByTimeAsync(200));

      expect(panel.getByRole("textbox")).toHaveValue("春風吹过");
      expect(panel.queryByRole("button", { name: /Convert to/ })).not.toBeInTheDocument();
      expect(detect).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
      detect.mockRestore();
    }
  });

  it("offers only the Traditional Chinese conversion when preferred", async () => {
    setChineseScriptPreference("traditional");
    const { region, save } = editing(lyricsOf({ text: "[00:01.25]春风\n" }));
    const panel = within(region());
    const convert = await panel.findByRole("button", { name: "Convert to Traditional Chinese" });
    expect(panel.getByRole("textbox")).toHaveValue("[00:01.25]春风\n");
    expect(panel.queryByRole("button", { name: CONVERT })).not.toBeInTheDocument();

    await userEvent.click(convert);

    expect(panel.getByRole("textbox")).toHaveValue("[00:01.25]春風\n");
    expect(panel.getByRole("status")).toHaveTextContent("Converted to Traditional Chinese");
    expect(save).not.toHaveBeenCalled();
  });

  it("keeps the exact undo and original confirmation when the script preference changes", async () => {
    const original = "[00:01.25] 春風吹過  \n";
    const { region } = editing(lyricsOf({ text: original }));
    const panel = within(region());
    await userEvent.click(await panel.findByRole("button", { name: CONVERT }));
    act(() => {
      setChineseScriptPreference("traditional");
    });

    expect(panel.getByRole("status")).toHaveTextContent("Converted to Simplified Chinese");
    await userEvent.click(panel.getByRole("button", { name: UNDO }));

    expect(panel.getByRole("textbox")).toHaveValue(original);
    expect(panel.queryByRole("button", { name: CONVERT })).not.toBeInTheDocument();
  });

  it.each(["result", "failure"] as const)(
    "ignores a late %s from the old direction after a script change",
    async (outcome) => {
      let finish: () => void = () => undefined;
      const old = new Promise<string>((resolve, reject) => {
        finish = () => {
          if (outcome === "result") resolve("春风吹过");
          else reject(new Error("Chunk unavailable"));
        };
      });
      const detect = vi.spyOn(conversion, "convertLyrics").mockReturnValueOnce(old);
      try {
        const draft = "春風吹过";
        const { region } = editing(lyricsOf({ text: draft }));
        const panel = within(region());
        await waitFor(() => {
          expect(detect).toHaveBeenCalledWith(draft, "simplified");
        });

        act(() => {
          setChineseScriptPreference("traditional");
        });
        const convert = await panel.findByRole("button", {
          name: "Convert to Traditional Chinese",
        });
        await act(async () => {
          finish();
          await old.catch(() => undefined);
        });

        expect(panel.queryByRole("button", { name: CONVERT })).not.toBeInTheDocument();
        expect(panel.queryByRole("alert")).not.toBeInTheDocument();
        await userEvent.click(convert);
        expect(panel.getByRole("textbox")).toHaveValue("春風吹過");
      } finally {
        detect.mockRestore();
      }
    },
  );

  it("converts pasted text without saving and restores the exact draft on undo", async () => {
    const { region, save } = editing(null);
    await within(region()).findByText("None yet");
    const area = within(region()).getByRole("textbox");
    const user = userEvent.setup();
    const original = "[00:01.25] 春風吹過  \n[00:02.30] Hello🙂\n";
    expect(within(region()).queryByRole("button", { name: CONVERT })).not.toBeInTheDocument();

    await user.click(area);
    await user.paste(original);
    const convert = await within(region()).findByRole("button", { name: CONVERT });
    await user.hover(convert);
    expect(await screen.findByRole("tooltip")).toHaveTextContent(CONVERT);
    await user.click(convert);

    expect(area).toHaveValue("[00:01.25] 春风吹过  \n[00:02.30] Hello🙂\n");
    expect(save).not.toHaveBeenCalled();
    expect(within(region()).getByRole("button", { name: UNDO })).toHaveFocus();
    await user.click(within(region()).getByRole("button", { name: UNDO }));

    expect(area).toHaveValue(original);
    expect(within(region()).getByText("Unsaved draft")).toBeVisible();
    await user.click(await within(region()).findByRole("button", { name: CONVERT }));
    await user.click(within(region()).getByRole("button", { name: "Save lyrics" }));
    expect(save).toHaveBeenCalledExactlyOnceWith(
      "[00:01.25] 春风吹过  \n[00:02.30] Hello🙂\n",
      false,
    );
  });

  it.each(["before", "after"] as const)(
    "keeps the original draft when a different saved source arrives %s undo",
    async (when) => {
      const { region, refresh } = editing(lyricsOf({ origin: "sidecar", text: "春風" }));
      const panel = within(region());
      await userEvent.click(await panel.findByRole("button", { name: CONVERT }));
      let finishRead: (lyrics: Lyrics) => void = () => undefined;
      const response = new Promise<Lyrics>((resolve) => {
        finishRead = resolve;
      });
      refresh(() => response);
      const finish = async () => {
        await act(async () => {
          finishRead(lyricsOf({ origin: "household", text: "New saved lyrics" }));
          await response;
        });
      };

      if (when === "before") await finish();
      await userEvent.click(panel.getByRole("button", { name: UNDO }));
      if (when === "after") {
        expect(panel.getByText("From the .lrc file beside it")).toBeVisible();
        await finish();
      }

      expect(panel.getByRole("textbox")).toHaveValue("春風");
      expect(panel.getByText("Unsaved draft")).toBeVisible();
    },
  );

  it("keeps undo across a tab change but does not let it overwrite a sync edit", async () => {
    const { region } = editing(lyricsOf({ text: "[00:01.25]春風" }), playingAt(2));
    const panel = within(region());
    await userEvent.click(await panel.findByRole("button", { name: CONVERT }));

    await userEvent.click(panel.getByRole("button", { name: "Sync to the song" }));
    await userEvent.click(panel.getByRole("button", { name: "Text" }));
    expect(panel.getByRole("button", { name: UNDO })).toBeVisible();
    await userEvent.click(panel.getByRole("button", { name: "Sync to the song" }));
    await userEvent.click(panel.getByRole("button", { name: "Stamp" }));
    await userEvent.click(panel.getByRole("button", { name: "Text" }));

    expect(panel.getByRole("textbox")).toHaveValue("[00:02.00]春风\n");
    expect(panel.queryByRole("button", { name: UNDO })).not.toBeInTheDocument();
  });

  it.each(["composition", "sync", "instrumental"] as const)(
    "does not apply pending detection during %s",
    async (change) => {
      let finishDetection: (text: string) => void = () => undefined;
      const pending = new Promise<string>((resolve) => {
        finishDetection = resolve;
      });
      const inspect = vi.spyOn(conversion, "convertLyrics").mockReturnValueOnce(pending);
      try {
        const { region, save } = editing(lyricsOf({ text: "春風" }));
        const panel = within(region());
        const area = await panel.findByRole("textbox");
        await waitFor(() => {
          expect(inspect).toHaveBeenCalledWith("春風", "simplified");
        });

        switch (change) {
          case "composition":
            fireEvent.compositionStart(area);
            break;
          case "sync":
            await userEvent.click(panel.getByRole("button", { name: "Sync to the song" }));
            break;
          case "instrumental":
            await userEvent.click(panel.getByRole("button", { name: "Instrumental" }));
            break;
        }
        await act(async () => {
          finishDetection("春风");
          await pending;
        });

        expect(panel.queryByRole("button", { name: CONVERT })).not.toBeInTheDocument();
        expect(save).not.toHaveBeenCalled();
      } finally {
        inspect.mockRestore();
      }
    },
  );

  it("leaves lyrics savable when the converter cannot load", async () => {
    const inspect = vi
      .spyOn(conversion, "convertLyrics")
      .mockRejectedValueOnce(new Error("Chunk unavailable"));
    try {
      const { region, save } = editing(lyricsOf({ text: "春風" }));
      const panel = within(region());
      expect(await panel.findByRole("alert")).toHaveTextContent(
        "Could not load Chinese conversion. The draft is unchanged.",
      );
      expect(panel.getByRole("textbox")).toHaveValue("春風");

      await userEvent.click(panel.getByRole("button", { name: "Save lyrics" }));

      expect(save).toHaveBeenCalledExactlyOnceWith("春風", false);
    } finally {
      inspect.mockRestore();
    }
  });
});

describe("finding lyrics", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    setChineseScriptPreference("default");
  });

  it("takes the lyrics of a song found into the text, saying where from, to save", async () => {
    serve({ "GET /api/tracks/7/lyrics/found": { body: lyricsFoundOf() } });
    const { save, region } = editing(null, playingAt(0), trackOf(7, "Melt", { artist: "ryo" }));

    await userEvent.click(await within(region()).findByRole("button", { name: "Find" }));
    const found = await screen.findByRole("listitem", { name: /^Melt/ });
    await userEvent.click(within(found).getByRole("button", { name: "Use" }));

    expect(within(region()).getByRole("textbox", { name: /Lyrics/ })).toHaveValue(
      lyricsOptionOf().text,
    );
    expect(region()).toHaveTextContent("From “Melt” on LRCLIB. Save to keep them.");
    await userEvent.click(within(region()).getByRole("button", { name: "Save lyrics" }));
    expect(save).toHaveBeenCalledWith(lyricsOptionOf().text, false);
  });

  it("offers simplification for lyrics taken from a match without changing their attribution", async () => {
    setChineseScriptPreference("simplified");
    const option = lyricsOptionOf({ title: "Wind", text: "[00:01.25]春風吹過" });
    serve({ "GET /api/tracks/7/lyrics/found": { body: lyricsFoundOf([option]) } });
    const { save, region } = editing(null, playingAt(0), trackOf(7, "Wind", { artist: "ryo" }));
    const panel = within(region());
    await userEvent.click(await panel.findByRole("button", { name: "Find" }));
    const found = await panel.findByRole("listitem", { name: /^Wind/u });
    await userEvent.click(within(found).getByRole("button", { name: "Use" }));

    await userEvent.click(
      await panel.findByRole("button", { name: "Convert to Simplified Chinese" }),
    );

    expect(panel.getByRole("textbox")).toHaveValue("[00:01.25]春风吹过");
    expect(panel.getByText("From “Wind” on LRCLIB. Save to keep them.")).toBeVisible();
    expect(save).not.toHaveBeenCalled();
  });

  it("offers no finding for lyrics with no song to find them for", async () => {
    const { region } = editing(null);

    await within(region()).findByRole("button", { name: "Text" });

    expect(within(region()).queryByRole("button", { name: "Find" })).toBeNull();
  });
});
