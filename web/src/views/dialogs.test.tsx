import { render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { serve } from "../testing/server";
import { DownloadDetails, PictureEditor } from "./dialogs";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("a dialog whose code loads apart", () => {
  it("shows its frame, titled as the dialog, until its code is in", async () => {
    render(
      <PictureEditor
        sources={{ kind: "photo", of: "Amy", shown: "amy.jpg", upload: vi.fn(), use: vi.fn() }}
        onClose={vi.fn()}
      />,
    );

    const frame = screen.getByRole("dialog", { name: "Replace the photo" });
    expect(frame).toHaveTextContent("Loading…");
    expect(await screen.findByRole("tab", { name: "Upload" })).toBeInTheDocument();
    expect(screen.getByRole("dialog", { name: "Replace the photo" })).not.toHaveTextContent(
      "Loading…",
    );
  });

  it("puts Download details on the page's body, away from the menu that opened it", async () => {
    serve({ "GET /api/tracks/1/download": { status: 404 } });
    const menu = document.createElement("div");
    document.body.append(menu);

    render(<DownloadDetails target={{ track: 1 }} close={vi.fn()} />, { container: menu });

    const frame = screen.getByRole("dialog", { name: "Download details" });
    expect(menu).not.toContainElement(frame);
    expect(
      await screen.findByText("Only the requester or an admin can see this trace."),
    ).toBeInTheDocument();
    menu.remove();
  });
});
