import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { SecretInput } from "./SecretInput";

describe("SecretInput", () => {
  it("hides what is typed until asked to show it", async () => {
    render(<SecretInput label="Password" secret="password" />);
    const user = userEvent.setup();
    const field = screen.getByLabelText("Password");
    await user.type(field, "secret words");
    expect(field).toHaveAttribute("type", "password");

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

  it("names the field by its label's words alone, not by the toggle beside it", () => {
    render(<SecretInput label="Password" secret="password" />);

    expect(screen.getByLabelText("Password")).toHaveAccessibleName("Password");
  });

  it("hides what is typed when its form is submitted, so a password manager sees a password", async () => {
    const submitted = vi.fn((event: { preventDefault: () => void }) => {
      event.preventDefault();
    });
    render(
      <form onSubmit={submitted}>
        <SecretInput label="Password" secret="password" />
      </form>,
    );
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Show password" }));

    await user.type(screen.getByLabelText("Password"), "secret words{Enter}");

    expect(submitted).toHaveBeenCalledOnce();
    expect(screen.getByLabelText("Password")).toHaveAttribute("type", "password");
  });

  it("keeps a shown secret from spellcheck and autocorrect", async () => {
    render(<SecretInput label="Key" secret="key" spellCheck autoCorrect="on" />);

    await userEvent.setup().click(screen.getByRole("button", { name: "Show key" }));

    const field = screen.getByLabelText("Key");
    expect(field).toHaveAttribute("spellcheck", "false");
    expect(field).toHaveAttribute("autocorrect", "off");
    expect(field).toHaveAttribute("autocapitalize", "off");
  });

  it("passes the field to a ref the caller holds", () => {
    const ref = { current: null as HTMLInputElement | null };

    render(<SecretInput ref={ref} label="Key" secret="key" />);

    expect(ref.current).toBe(screen.getByLabelText("Key"));
  });
});
