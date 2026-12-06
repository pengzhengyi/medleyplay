/** @file Adaptive image selection, shared measurement, and playback-prefetch reuse. */

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { coverUrl } from "../api";
import { AdaptiveCover, ArtworkGroup, PrefetchedArtwork } from "./AdaptiveArtwork";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** A gallery of equally sized cover boxes, with controllable display density and pinch scale. */
function display(width = 142, height = width, ratio = 1, scale = 1) {
  const bounds = { width, height };
  const observers: TestObserver[] = [];
  const queries: EventTarget[] = [];
  class TestObserver {
    observe = vi.fn();
    unobserve = vi.fn();
    disconnect = vi.fn();
    constructor(readonly callback: ResizeObserverCallback) {
      observers.push(this);
    }
    emit() {
      this.callback([], this);
    }
  }
  const viewport = Object.assign(new EventTarget(), { scale });
  vi.stubGlobal("ResizeObserver", TestObserver);
  vi.stubGlobal("devicePixelRatio", ratio);
  vi.stubGlobal("visualViewport", viewport);
  vi.stubGlobal(
    "matchMedia",
    vi.fn(() => {
      const query = new EventTarget();
      queries.push(query);
      return query;
    }),
  );
  const rectangles = vi
    .spyOn(HTMLElement.prototype, "getBoundingClientRect")
    .mockImplementation(() => new DOMRect(0, 0, bounds.width, bounds.height));
  return { bounds, observers, queries, viewport, rectangles };
}

describe("adaptive artwork", () => {
  it("starts measurement only when missing artwork receives an image", () => {
    const measured = display();
    const view = (cover: string | null) => (
      <ArtworkGroup>
        <AdaptiveCover cover={cover} alt="Album cover">
          A
        </AdaptiveCover>
      </ArtworkGroup>
    );
    const { rerender } = render(view(null));
    expect(screen.getByText("A")).toBeVisible();
    expect(measured.observers).toHaveLength(0);

    rerender(view("album"));

    expect(measured.observers).toHaveLength(1);
    expect(screen.getByRole("img")).toHaveAttribute("src", coverUrl("album", "compact"));
  });

  it.each([
    [142, 142, 1, 1, "compact"],
    [128, 128, 2, 1, "compact"],
    [128.1, 128.1, 2, 1, "medium"],
    [142, 142, 2, 1, "medium"],
    [90, 90, 3, 1, "medium"],
    [100, 180, 1.5, 1, "medium"],
    [142, 142, 1, 2, "medium"],
    [0, 0, 1, 1, "medium"],
  ] as const)(
    "uses a sufficient source for a %s by %s box at density %s and pinch scale %s",
    (width, height, ratio, scale, size) => {
      display(width, height, ratio, scale);

      render(
        <ArtworkGroup>
          <AdaptiveCover cover="album" alt="Album cover" />
        </ArtworkGroup>,
      );

      expect(screen.getByRole("img", { name: "Album cover" })).toHaveAttribute(
        "src",
        coverUrl("album", size),
      );
    },
  );

  it("measures before assigning the first source, without a speculative medium request", () => {
    display();
    const attributes = vi.spyOn(Element.prototype, "setAttribute");

    render(
      <ArtworkGroup>
        <AdaptiveCover cover="album" alt="Album cover" />
      </ArtworkGroup>,
    );

    expect(
      attributes.mock.calls.filter(([name]) => name === "src").map(([, value]) => value),
    ).toEqual([coverUrl("album", "compact")]);
  });

  it("shares one observer and replaces a removed measurement box", () => {
    const measured = display();
    const view = (first: boolean) => (
      <ArtworkGroup>
        {first && <AdaptiveCover key="first" cover="first" alt="First" />}
        <AdaptiveCover key="second" cover="second" alt="Second" />
      </ArtworkGroup>
    );
    const { rerender } = render(view(true));
    expect(measured.observers).toHaveLength(1);
    const observer = measured.observers[0];
    expect(observer?.observe).toHaveBeenCalledTimes(1);
    const firstBox = screen.getByRole("img", { name: "First" }).parentElement;

    rerender(view(false));

    expect(observer?.unobserve).toHaveBeenCalledWith(firstBox);
    expect(observer?.observe).toHaveBeenLastCalledWith(
      screen.getByRole("img", { name: "Second" }).parentElement,
    );
    expect(measured.observers).toHaveLength(1);
  });

  it("keeps a tall mosaic tile sufficiently sized after replacing its cover", () => {
    const measured = display(240, 240, 2);
    measured.rectangles.mockImplementation(function (this: HTMLElement) {
      return this.classList.contains("artist-art")
        ? new DOMRect(0, 0, 240, 240)
        : new DOMRect(0, 0, 120, this.classList.contains("mosaic-primary") ? 240 : 120);
    });
    const view = (first: string) => (
      <ArtworkGroup boxSelector=".artist-art">
        <div className="artist-art">
          <AdaptiveCover key={first} cover={first} alt="First" className="mosaic-primary" />
          <AdaptiveCover key="second" cover="second" alt="Second" />
          <AdaptiveCover key="third" cover="third" alt="Third" />
        </div>
      </ArtworkGroup>
    );
    const { rerender } = render(view("first"));
    expect(screen.getByRole("img", { name: "First" })).toHaveAttribute(
      "src",
      coverUrl("first", "medium"),
    );

    rerender(view("replacement"));
    act(() => measured.observers[0]?.emit());

    expect(screen.getByRole("img", { name: "First" })).toHaveAttribute(
      "src",
      coverUrl("replacement", "medium"),
    );
    expect(measured.observers).toHaveLength(1);
    expect(measured.observers[0]?.observe).toHaveBeenLastCalledWith(
      screen.getByRole("img", { name: "First" }).closest(".artist-art"),
    );
  });

  it("upgrades for a larger box and never downloads a smaller source for that mounted image", () => {
    const measured = display();
    const view = (cover: string) => (
      <ArtworkGroup>
        <AdaptiveCover cover={cover} alt="Album cover" />
      </ArtworkGroup>
    );
    const { rerender } = render(view("first"));

    act(() => {
      measured.bounds.width = 300;
      measured.observers[0]?.emit();
    });
    expect(screen.getByRole("img")).toHaveAttribute("src", coverUrl("first", "medium"));
    act(() => {
      measured.bounds.width = 142;
      measured.observers[0]?.emit();
    });
    expect(screen.getByRole("img")).toHaveAttribute("src", coverUrl("first", "medium"));

    rerender(view("second"));

    expect(screen.getByRole("img")).toHaveAttribute("src", coverUrl("second", "compact"));
  });

  it("renews the display-density subscription and handles pinch zoom", () => {
    const measured = display();
    const { rerender } = render(
      <ArtworkGroup>
        <AdaptiveCover cover="first" alt="Album cover" />
      </ArtworkGroup>,
    );

    act(() => {
      vi.stubGlobal("devicePixelRatio", 2);
      measured.queries[0]?.dispatchEvent(new Event("change"));
    });
    expect(screen.getByRole("img")).toHaveAttribute("src", coverUrl("first", "medium"));
    expect(measured.queries).toHaveLength(2);
    act(() => {
      vi.stubGlobal("devicePixelRatio", 1);
      measured.queries[1]?.dispatchEvent(new Event("change"));
    });
    rerender(
      <ArtworkGroup>
        <AdaptiveCover cover="second" alt="Album cover" />
      </ArtworkGroup>,
    );
    expect(screen.getByRole("img")).toHaveAttribute("src", coverUrl("second", "compact"));

    act(() => {
      measured.viewport.scale = 2;
      measured.viewport.dispatchEvent(new Event("resize"));
    });

    expect(screen.getByRole("img")).toHaveAttribute("src", coverUrl("second", "medium"));
  });

  it("reuses playback-prefetched medium artwork and keeps unrelated card contents stable", () => {
    display();
    const card = vi.fn(() => <span>Album title</span>);
    const Card = card;
    const children = (
      <ArtworkGroup>
        <Card />
        <AdaptiveCover cover="playing" alt="Playing" />
        <AdaptiveCover cover="other" alt="Other" />
      </ArtworkGroup>
    );
    const { rerender } = render(
      <PrefetchedArtwork covers={new Set(["playing"])}>{children}</PrefetchedArtwork>,
    );
    const other = screen.getByRole("img", { name: "Other" });
    expect(screen.getByRole("img", { name: "Playing" })).toHaveAttribute(
      "src",
      coverUrl("playing", "medium"),
    );
    expect(other).toHaveAttribute("src", coverUrl("other", "compact"));

    rerender(<PrefetchedArtwork covers={new Set(["other"])}>{children}</PrefetchedArtwork>);

    expect(screen.getByRole("img", { name: "Playing" })).toHaveAttribute(
      "src",
      coverUrl("playing", "medium"),
    );
    expect(screen.getByRole("img", { name: "Other" })).toBe(other);
    expect(other).toHaveAttribute("src", coverUrl("other", "compact"));
    expect(card).toHaveBeenCalledTimes(1);
  });

  it("tries medium after compact fails, then shows the existing stand-in", () => {
    display();
    render(
      <ArtworkGroup>
        <AdaptiveCover cover="album" alt="Album cover">
          A
        </AdaptiveCover>
      </ArtworkGroup>,
    );

    fireEvent.error(screen.getByRole("img"));
    expect(screen.getByRole("img")).toHaveAttribute("src", coverUrl("album", "medium"));
    fireEvent.error(screen.getByRole("img"));

    expect(screen.queryByRole("img")).not.toBeInTheDocument();
    expect(screen.getByText("A")).toBeVisible();
  });

  it.each(["ResizeObserver", "matchMedia", "visualViewport"])(
    "keeps medium when %s is unavailable",
    (missing) => {
      display();
      vi.stubGlobal(missing, undefined);

      render(
        <ArtworkGroup>
          <AdaptiveCover cover="album" alt="Album cover" />
        </ArtworkGroup>,
      );

      expect(screen.getByRole("img")).toHaveAttribute("src", coverUrl("album", "medium"));
    },
  );

  it("disconnects measurement and display listeners when the gallery unmounts", () => {
    const measured = display();
    const { unmount } = render(
      <ArtworkGroup>
        <AdaptiveCover cover="album" alt="Album cover" />
      </ArtworkGroup>,
    );

    unmount();
    const reads = measured.rectangles.mock.calls.length;
    act(() => {
      window.dispatchEvent(new Event("resize"));
      measured.viewport.dispatchEvent(new Event("resize"));
      measured.queries.at(-1)?.dispatchEvent(new Event("change"));
    });

    expect(measured.observers[0]?.disconnect).toHaveBeenCalledOnce();
    expect(measured.rectangles).toHaveBeenCalledTimes(reads);
  });
});
