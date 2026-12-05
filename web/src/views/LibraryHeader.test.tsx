import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createRef } from "react";
import { afterEach, expect, it, vi } from "vitest";

import { waitingDeviceOf } from "../testing/devices";
import { modeOf, serve } from "../testing/server";
import { libraryHeaderOf } from "../testing/views";
import { LanguageSelect } from "./LanguageSelect";
import { LibraryHeader } from "./LibraryHeader";
import { SearchBox } from "./SearchBox";

vi.mock("./SearchBox", async (original) => {
  const actual = await original<typeof import("./SearchBox")>();
  return { ...actual, SearchBox: vi.fn(actual.SearchBox) };
});

afterEach(() => {
  vi.unstubAllGlobals();
});

it("reuses the header when its navigation inputs are unchanged", () => {
  const props = libraryHeaderOf();
  const view = render(<LibraryHeader {...props} />);
  vi.mocked(SearchBox).mockClear();

  view.rerender(<LibraryHeader {...props} />);

  expect(SearchBox).not.toHaveBeenCalled();
  expect(screen.getByRole("button", { name: "Alice: account" })).toBeVisible();
});

it("updates offline notices, waiting devices, and the displayed account", () => {
  const props = libraryHeaderOf();
  const view = render(<LibraryHeader {...props} />);
  const offline = modeOf({ online: false, reason: "unreachable" });

  view.rerender(
    <LibraryHeader
      {...props}
      mode={offline}
      stillSince={offline.since}
      waitingDevices={[waitingDeviceOf()]}
      account={{ ...props.account, name: "Bob" }}
    />,
  );

  expect(screen.getByText("Still offline")).toBeVisible();
  expect(screen.getByRole("button", { name: "1 device waiting" })).toBeVisible();
  expect(screen.getByRole("button", { name: "Bob: account" })).toBeVisible();
  view.rerender(<LibraryHeader {...props} waitingDevices={[waitingDeviceOf()]} admin={false} />);
  expect(screen.queryByRole("button", { name: "1 device waiting" })).not.toBeInTheDocument();
  expect(screen.queryByText("Still offline")).not.toBeInTheDocument();
});

it("reports a network check through the current header callback", async () => {
  const answer = modeOf();
  serve({ "POST /api/mode/check": { body: answer } });
  const props = libraryHeaderOf({ mode: modeOf({ online: false, reason: "unreachable" }) });
  const view = render(<LibraryHeader {...props} />);
  const onModeChecked = vi.fn();
  view.rerender(<LibraryHeader {...props} onModeChecked={onModeChecked} />);

  await userEvent.click(screen.getByRole("button", { name: "Check the network" }));

  await waitFor(() => {
    expect(onModeChecked).toHaveBeenCalledExactlyOnceWith(answer);
  });
  expect(props.onModeChecked).not.toHaveBeenCalled();
});

it("keeps layout and Devices refs attached while its controls invoke their actions", async () => {
  const headerRef = createRef<HTMLElement>();
  const devicesButtonRef = createRef<HTMLButtonElement>();
  const props = libraryHeaderOf({ headerRef, devicesButtonRef });
  render(<LibraryHeader {...props} />);
  const devices = screen.getByRole("button", { name: "Devices" });

  await userEvent.click(devices);
  await userEvent.click(screen.getByRole("button", { name: "Keyboard shortcuts" }));
  await userEvent.click(screen.getByRole("button", { name: "Alice: account" }));
  await userEvent.click(screen.getByRole("menuitem", { name: "Sign out" }));
  devicesButtonRef.current?.focus();

  expect(headerRef.current).toBe(screen.getByRole("banner"));
  expect(devicesButtonRef.current).toBe(devices);
  expect(devices).toHaveFocus();
  expect(props.onOpenDevices).toHaveBeenCalledOnce();
  expect(props.onOpenShortcuts).toHaveBeenCalledOnce();
  expect(props.account.onSignOut).toHaveBeenCalledOnce();
});

it("updates its language subscription and changed shortcut bindings", async () => {
  const props = libraryHeaderOf();
  const view = render(<LibraryHeader {...props} />);
  render(<LanguageSelect />);
  const language = screen.getByRole("combobox", { name: "Language" });
  const devices = screen.getByRole("button", { name: "Devices" });

  view.rerender(<LibraryHeader {...props} helpKeys={["shift+h"]} />);
  expect(screen.getByRole("button", { name: "Keyboard shortcuts" })).toHaveAttribute(
    "aria-keyshortcuts",
    "Shift+H",
  );
  try {
    await userEvent.selectOptions(language, "zh-Hans");

    expect(devices).toHaveAccessibleName("设备");
  } finally {
    await userEvent.selectOptions(language, "auto");
  }
});
