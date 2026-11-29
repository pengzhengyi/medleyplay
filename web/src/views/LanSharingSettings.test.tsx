import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { LanSharing } from "../api";
import { serve } from "../testing/server";
import { LanSharingSettings } from "./LanSharingSettings";

const HOME = { id: "home", stamp: "home-at-23", address: "192.168.10.23" };
const OFFICE = { id: "office", nickname: "Office", mode: "manual", revision: 3 } as const;
const INITIAL: LanSharing = {
  current: HOME,
  profiles: [OFFICE],
  url: null,
  issue: null,
  starting: false,
};
const URL = "http://192.168.10.23:8000";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("LAN sharing settings", () => {
  it("remembers the current network and shows the URL once Auto starts", async () => {
    const sent: unknown[] = [];
    serve({
      "GET /api/lan-sharing": { body: INITIAL },
      "PUT /api/lan-sharing/profiles/home": (body) => {
        sent.push(body);
        return {
          body: {
            ...INITIAL,
            profiles: [
              ...INITIAL.profiles,
              { id: HOME.id, nickname: "Home", mode: "auto", revision: 1 },
            ],
            url: URL,
          },
        };
      },
    });
    const user = userEvent.setup();
    render(<LanSharingSettings />);
    const current = within(await screen.findByRole("group", { name: "Current network" }));
    await user.type(current.getByRole("textbox", { name: "Nickname" }), "Home");
    await user.selectOptions(current.getByRole("combobox", { name: "Sharing mode" }), "auto");

    await user.click(current.getByRole("button", { name: "Remember network" }));

    expect(await screen.findByRole("link", { name: URL })).toHaveAttribute("href", URL);
    expect(sent).toEqual([{ nickname: "Home", mode: "auto", revision: 0, observed: HOME.stamp }]);
  });

  it("renames an inactive network without requesting a start", async () => {
    const sent: unknown[] = [];
    const { calls } = serve({
      "GET /api/lan-sharing": { body: INITIAL },
      "PUT /api/lan-sharing/profiles/office": (body) => {
        sent.push(body);
        return { body: { ...INITIAL, profiles: [{ ...OFFICE, nickname: "Studio", revision: 4 }] } };
      },
    });
    const user = userEvent.setup();
    render(<LanSharingSettings />);
    const inactive = within(await screen.findByRole("group", { name: "Office" }));
    const name = inactive.getByRole("textbox", { name: "Nickname" });
    await user.clear(name);
    await user.type(name, "Studio");

    await user.click(inactive.getByRole("button", { name: "Save" }));

    expect(await screen.findByRole("group", { name: "Studio" })).toBeVisible();
    expect(sent).toEqual([
      { nickname: "Studio", mode: "manual", revision: 3, observed: HOME.stamp },
    ]);
    expect(calls).not.toContain("POST /api/lan-sharing/start");
  });

  it("starts and stops Manual sharing without changing the saved mode", async () => {
    const settings = {
      ...INITIAL,
      profiles: [{ id: HOME.id, nickname: "Home", mode: "manual", revision: 1 }],
    };
    const sent: unknown[] = [];
    const { calls } = serve({
      "GET /api/lan-sharing": { body: settings },
      "POST /api/lan-sharing/start": (body) => {
        sent.push(body);
        return { body: { ...settings, url: URL } };
      },
      "POST /api/lan-sharing/stop": { body: settings },
    });
    const user = userEvent.setup();
    render(<LanSharingSettings />);

    await user.click(await screen.findByRole("button", { name: "Start sharing" }));
    await user.click(await screen.findByRole("button", { name: "Stop sharing" }));

    await waitFor(() => {
      expect(screen.queryByRole("link", { name: URL })).not.toBeInTheDocument();
    });
    expect(sent).toEqual([{ observed: HOME.stamp }]);
    expect(calls).toContain("POST /api/lan-sharing/stop");
    expect(screen.getByRole("combobox", { name: "Sharing mode" })).toHaveValue("manual");
  });

  it("does not offer to remember an unidentified connection", async () => {
    serve({ "GET /api/lan-sharing": { body: { ...INITIAL, current: null } } });

    render(<LanSharingSettings />);

    expect(await screen.findByText("The current network could not be identified.")).toBeVisible();
    expect(screen.queryByRole("button", { name: "Remember network" })).not.toBeInTheDocument();
  });

  it("keeps a failed bind separate from the saved Auto setting", async () => {
    serve({
      "GET /api/lan-sharing": {
        body: {
          ...INITIAL,
          profiles: [{ id: HOME.id, nickname: "Home", mode: "auto", revision: 1 }],
          issue: "start_failed",
        },
      },
    });
    render(<LanSharingSettings />);

    expect(await screen.findByText("The Share helper could not start.")).toBeVisible();
    expect(screen.getByRole("combobox", { name: "Sharing mode" })).toHaveValue("auto");
    expect(screen.getByRole("button", { name: "Start sharing" })).toBeEnabled();
  });

  it("removes the URL when the listener stops while Settings is open", async () => {
    const active = { ...INITIAL, url: URL };
    let read: LanSharing = active;
    serve({
      "GET /api/lan-sharing": () => ({ body: read }),
      "GET /api/lan-sharing/status": { body: { url: null, starting: false } },
    });

    vi.useFakeTimers();
    try {
      await act(() => {
        render(<LanSharingSettings />);
        return Promise.resolve();
      });
      expect(screen.getByRole("link", { name: URL })).toBeVisible();
      read = { ...active, url: null };
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5000);
      });

      expect(screen.queryByRole("link", { name: URL })).not.toBeInTheDocument();
      expect(screen.getByText("LAN sharing is off.")).toBeVisible();
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps Stop available and retries when the listener status cannot be read", async () => {
    let read = 0;
    serve({
      "GET /api/lan-sharing": { body: { ...INITIAL, url: URL } },
      "GET /api/lan-sharing/status": () =>
        ++read === 1 ? { status: 503 } : { body: { url: URL, starting: false } },
    });

    vi.useFakeTimers();
    try {
      await act(() => {
        render(<LanSharingSettings />);
        return Promise.resolve();
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5000);
      });

      expect(screen.queryByRole("link", { name: URL })).not.toBeInTheDocument();
      expect(screen.getByText("LAN sharing status is unknown.")).toBeVisible();
      expect(screen.getByRole("button", { name: "Stop sharing" })).toBeEnabled();

      await act(async () => {
        await vi.advanceTimersByTimeAsync(5000);
      });

      expect(screen.getByRole("link", { name: URL })).toBeVisible();
    } finally {
      vi.useRealTimers();
    }
  });

  it("offers no controls when the server does not support managed sharing", async () => {
    const { calls } = serve({ "GET /api/lan-sharing": { status: 404 } });

    render(<LanSharingSettings />);

    await waitFor(() => {
      expect(calls).toContain("GET /api/lan-sharing");
    });
    expect(screen.queryByRole("heading", { name: "LAN sharing" })).not.toBeInTheDocument();
  });
});
