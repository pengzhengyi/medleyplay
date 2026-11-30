import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";

import { SecretInput } from "./SecretInput";

describe("SecretInput", () => {
  it("hides what is typed until asked to show it", async () => {
    render(<SecretInput label="Password" secret="password" />);
    const user = userEvent.setup();
    await user.type(screen.getByLabelText("Password"), "secret words");

    await user.click(screen.getByRole("button", { name: "Show password", pressed: false }));

    expect(screen.getByRole("textbox", { name: "Password" })).toHaveValue("secret words");
    expect(screen.getByRole("button", { name: "Show password", pressed: true })).toHaveAttribute(
      "title",
      "Hide password",
    );
  });

  it("hides what is typed again when asked a second time", async () => {
    render(<SecretInput label="Key" secret="key" />);
    const user = userEvent.setup();
    const toggle = screen.getByRole("button", { name: "Show key" });

    await user.click(toggle);
    await user.click(toggle);

    expect(screen.getByLabelText("Key")).toHaveAttribute("type", "password");
    expect(toggle).toHaveAttribute("aria-pressed", "false");
    expect(toggle).toHaveAttribute("title", "Show key");
  });

  it("names the field by its label's words alone, not by the toggle inside the label", () => {
    render(<SecretInput label="Password" secret="password" />);

    // Chrome names a field from all of its label's content, the toggle's name too
    // ("Password Show password"), and jsdom doesn't; so the test reads what names it.
    const field = screen.getByLabelText("Password");
    const namedBy = document.getElementById(field.getAttribute("aria-labelledby") ?? "");

    expect(namedBy).toHaveTextContent(/^Password$/);
  });
});
