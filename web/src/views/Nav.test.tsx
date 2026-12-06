import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { moved, resetRailOrder, setRailOrder, DEFAULT_RAIL_ORDER } from "../railOrder";
import { railEntriesIn } from "./railViews";
import { LanguageSelect } from "./LanguageSelect";
import { Nav } from "./Nav";

vi.mock("./railViews", async (original) => {
  const actual = await original<typeof import("./railViews")>();
  return { ...actual, railEntriesIn: vi.fn(actual.railEntriesIn) };
});

/** The names of the rail's links, in order. */
const railNames = () => screen.getAllByRole("link").map((link) => link.textContent);

afterEach(() => {
  resetRailOrder();
});

describe("moving between views", () => {
  it("reuses the rail when its navigation inputs are unchanged", () => {
    const props = { route: { view: "library" } as const, toDo: 2 };
    const view = render(<Nav {...props} />);
    vi.mocked(railEntriesIn).mockClear();

    view.rerender(<Nav {...props} />);

    expect(railEntriesIn).not.toHaveBeenCalled();
    expect(screen.getByRole("link", { name: "Clean up, 2 to clean up" })).toBeVisible();
  });

  it("gives a movable link localized keyboard instructions without changing its destination", async () => {
    render(<Nav route={{ view: "library" }} />);
    const albums = screen.getByRole("link", { name: "Albums" });
    const language = render(<LanguageSelect />).getByRole("combobox", { name: "Language" });

    try {
      await userEvent.selectOptions(language, "zh-Hans");

      expect(screen.getByRole("link", { name: "专辑" })).toBe(albums);
      expect(albums).toHaveAccessibleDescription(/设置 → 外观.*导航栏顺序/u);
      expect(albums).toHaveAttribute("href", "#/albums");
    } finally {
      await userEvent.selectOptions(language, "auto");
    }
  });

  it("puts Clean up under Insights, saying how many names wait", () => {
    render(<Nav route={{ view: "library" }} toDo={30} />);

    const links = screen.getAllByRole("link");
    const cleanUp = screen.getByRole("link", { name: /^Clean up/ });
    expect(links.at(-2)).toBe(cleanUp);
    expect(links.at(-3)).toHaveAccessibleName(/^Insights/);
    expect(links.at(-1)).toHaveAccessibleName("Settings");
    expect(cleanUp).toHaveAccessibleName("Clean up, 30 to clean up");
    expect(cleanUp).toHaveAttribute("href", "#/clean-up");
  });

  it("lists Radio below Albums and above Playlists until this browser chooses another order", () => {
    render(<Nav route={{ view: "library" }} />);

    expect(railNames()).toEqual([
      "Library",
      "Artists",
      "Albums",
      "Radio",
      "Playlists",
      "Downloads",
      "Insights",
      "Clean up",
      "Settings",
    ]);
  });

  it("lists the views in the order this browser chose, Clean up still under Insights", () => {
    render(<Nav route={{ view: "library" }} />);

    act(() => {
      setRailOrder(moved(moved(DEFAULT_RAIL_ORDER, "insights", -1), "radio", -1));
    });

    expect(railNames()).toEqual([
      "Library",
      "Artists",
      "Radio",
      "Albums",
      "Playlists",
      "Insights",
      "Clean up",
      "Downloads",
      "Settings",
    ]);
  });

  it("gives Insights the count too, for a phone, whose tab bar leaves Clean up out", () => {
    render(<Nav route={{ view: "library" }} toDo={1} />);

    const insights = screen.getByRole("link", { name: "Insights, 1 to clean up" });

    expect(insights).toHaveTextContent("Insights 1");
  });

  it("says on Downloads how many songs download", () => {
    render(<Nav route={{ view: "library" }} downloading={2} />);

    const downloaded = screen.getByRole("link", { name: "Downloads, 2 songs downloading" });

    expect(downloaded).toHaveTextContent("Downloads 2");
  });

  it("counts downloads and lookups together but keeps Downloading first", () => {
    const { rerender } = render(
      <Nav route={{ view: "library" }} downloading={2} openLookups={1} />,
    );
    const link = screen.getByRole("link", {
      name: "Downloads, 2 songs downloading, 1 open video lookup",
    });
    expect(link).toHaveTextContent("Downloads 3");
    expect(link).toHaveAttribute("href", "#/downloads");

    rerender(<Nav route={{ view: "library" }} openLookups={1} />);

    expect(screen.getByRole("link", { name: "Downloads, 1 open video lookup" })).toHaveAttribute(
      "href",
      "#/downloads?section=lookups",
    );
  });

  it("names the minimized menu items with their visible counts", async () => {
    render(
      <Nav route={{ view: "library" }} downloading={1} toDo={2} minimized onMinimize={vi.fn()} />,
    );

    await userEvent.click(
      screen.getByRole("button", { name: "Library: choose a view, 2 to clean up" }),
    );

    expect(
      screen.getByRole("menuitem", { name: "Downloads, 1 song downloading" }),
    ).toHaveTextContent("Downloads 1");
    expect(screen.getByRole("menuitem", { name: "Clean up, 2 to clean up" })).toHaveTextContent(
      "Clean up 2",
    );
  });

  it("shows no count while nothing waits", () => {
    render(<Nav route={{ view: "clean-up" }} />);

    expect(screen.getByRole("link", { name: "Clean up" })).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("link", { name: "Downloads" })).toHaveTextContent(/^Downloads$/u);
    expect(screen.getByRole("link", { name: "Insights" })).toBeInTheDocument();
  });

  it("collapses to its icons, each naming its view on hover, and opens again", async () => {
    const onToggle = vi.fn();
    render(<Nav route={{ view: "library" }} toDo={2} collapsed onToggle={onToggle} />);

    const nav = screen.getByRole("navigation", { name: "Views" });
    expect(nav).toHaveClass("collapsed");
    expect(screen.getByRole("link", { name: "Radio" })).toHaveAttribute("title", "Radio");
    expect(screen.getByRole("link", { name: "Clean up, 2 to clean up" })).toHaveAttribute(
      "title",
      "Clean up, 2 to clean up",
    );
    const toggle = screen.getByRole("button", { name: "Show the views' names" });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    await userEvent.click(toggle);

    expect(onToggle).toHaveBeenCalledOnce();
  });

  it("shows each view's name beside its icon, with a way to collapse to the icons", () => {
    render(<Nav route={{ view: "library" }} collapsed={false} onToggle={vi.fn()} />);

    expect(screen.getByRole("link", { name: "Radio" })).not.toHaveAttribute("title");
    expect(screen.getByRole("button", { name: "Show the views' names" })).toHaveAttribute(
      "aria-expanded",
      "true",
    );
  });

  it("offers to minimize the rail to the view shown", async () => {
    const onMinimize = vi.fn();
    render(<Nav route={{ view: "library" }} onToggle={vi.fn()} onMinimize={onMinimize} />);

    await userEvent.click(screen.getByRole("button", { name: "Minimize the rail" }));

    expect(onMinimize).toHaveBeenCalledOnce();
  });

  it("minimized, names the view shown, whose menu goes to any other", async () => {
    const onMinimize = vi.fn();
    render(<Nav route={{ view: "artist", name: "陶喆" }} minimized onMinimize={onMinimize} />);

    await userEvent.click(screen.getByRole("button", { name: "Artists: choose a view" }));

    expect(screen.getByRole("menuitem", { name: "Radio" })).toHaveAttribute("href", "#/radio");
    expect(screen.getByRole("menuitem", { name: "Artists" })).toHaveAttribute(
      "aria-current",
      "page",
    );
  });

  it("minimized, shows the whole rail again", async () => {
    const onMinimize = vi.fn();
    render(<Nav route={{ view: "library" }} minimized onMinimize={onMinimize} />);

    await userEvent.click(screen.getByRole("button", { name: "Show the whole rail" }));

    expect(onMinimize).toHaveBeenCalledOnce();
  });
});

describe("the account in the rail", () => {
  it("shows who is signed in, with Sign out in its menu", async () => {
    const onSignOut = vi.fn();
    render(<Nav route={{ view: "library" }} account={{ name: "Admin", onSignOut }} />);

    await userEvent.click(screen.getByRole("button", { name: "Admin: account" }));
    await userEvent.click(screen.getByRole("menuitem", { name: "Sign out" }));

    expect(onSignOut).toHaveBeenCalledOnce();
  });

  it("minimized, keeps Sign out at the foot of the views' menu", async () => {
    const onSignOut = vi.fn();
    render(
      <Nav
        route={{ view: "library" }}
        minimized
        onMinimize={vi.fn()}
        account={{ name: "Admin", onSignOut }}
      />,
    );

    await userEvent.click(screen.getByRole("button", { name: "Library: choose a view" }));
    await userEvent.click(screen.getByRole("menuitem", { name: "Sign out" }));

    expect(onSignOut).toHaveBeenCalledOnce();
  });
});
