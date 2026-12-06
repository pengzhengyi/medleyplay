import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";

import type { DownloadDiagnostics } from "../api";
import { DownloadDetails, DownloadDetailsBody } from "./DownloadDetails";

const trace: DownloadDiagnostics = {
  version: 1,
  job_id: 42,
  state: "failed",
  has_saved_audio: true,
  attempts: 1,
  max_attempts: 3,
  waits_for_online: false,
  retry_at: null,
  hold: "response_unknown",
  reason: "response_unknown",
  http_status: 567,
  events: [
    {
      sequence: 17,
      at: "2026-11-27T23:00:00Z",
      event: "dispatched",
      attempt: 1,
      route: "site_proxy",
      stage: null,
      part: null,
      reason: null,
      http_status: null,
      retry_at: null,
    },
  ],
};

afterEach(() => {
  vi.unstubAllGlobals();
});

it("shows a held outcome and copies the private typed trace", async () => {
  const fetch = vi.fn(() => Promise.resolve(Response.json(trace)));
  vi.stubGlobal("fetch", fetch);
  const user = userEvent.setup();
  const writeText = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
  render(<DownloadDetails target={{ job: 42 }} close={vi.fn()} />);
  const dialog = within(screen.getByRole("dialog", { name: "Download details" }));

  await user.click(await dialog.findByRole("button", { name: "Copy diagnostics" }));

  expect(
    dialog.getByText("The provider returned unexplained HTTP 567. No retry scheduled."),
  ).toBeVisible();
  expect(dialog.getByRole("listitem")).toHaveTextContent("Site proxy (egress not measured)");
  expect(dialog.getByText("Saved audio available")).toBeVisible();
  expect(writeText).toHaveBeenCalledExactlyOnceWith(JSON.stringify(trace, null, 2));
  expect(dialog.getByRole("status")).toHaveTextContent("Diagnostics copied.");
  expect(fetch.mock.calls).toHaveLength(1);
});

it("offers no copy action when access to the trace is denied", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(() => Promise.resolve(Response.json({}, { status: 404 }))),
  );
  render(<DownloadDetails target={{ job: 42 }} close={vi.fn()} />);

  expect(
    await screen.findByText("Only the requester or an admin can see this trace."),
  ).toBeVisible();
  expect(screen.queryByRole("button", { name: "Copy diagnostics" })).not.toBeInTheDocument();
});

it("clears the former Job's diagnostics while a new Job's details are unavailable", async () => {
  let deny: (response: Response) => void = () => undefined;
  const pending = new Promise<Response>((resolve) => {
    deny = resolve;
  });
  const fetch = vi.fn().mockResolvedValueOnce(Response.json(trace)).mockReturnValueOnce(pending);
  vi.stubGlobal("fetch", fetch);
  const { rerender } = render(<DownloadDetailsBody target={{ job: 42 }} />);
  expect(await screen.findByRole("button", { name: "Copy diagnostics" })).toBeVisible();

  rerender(<DownloadDetailsBody target={{ job: 43 }} />);

  expect(screen.queryByRole("button", { name: "Copy diagnostics" })).not.toBeInTheDocument();
  expect(screen.queryByText("Job 42")).not.toBeInTheDocument();
  deny(Response.json({}, { status: 404 }));

  expect(
    await screen.findByText("Only the requester or an admin can see this trace."),
  ).toBeVisible();
  expect(screen.queryByRole("button", { name: "Copy diagnostics" })).not.toBeInTheDocument();
});
