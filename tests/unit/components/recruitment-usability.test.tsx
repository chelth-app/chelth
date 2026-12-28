// @vitest-environment jsdom
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { DetailsTabs } from "@/components/reference/details-tabs";
import { CollapsiblePanel, MobileDisclosure } from "@/components/ui/mobile-disclosure";

/*
 * P0-E9-4A.3-UX1A. Phone-only collapsible sections keep their fields
 * mounted (unsaved values survive collapsing and are still submitted), open
 * themselves when a field inside is marked invalid, and expose
 * aria-expanded / aria-controls. Applicant section deep links select the
 * tab without adding a history entry.
 */
describe("MobileDisclosure", () => {
  it("toggles with aria-expanded and keeps fields mounted while collapsed", () => {
    render(
      <form>
        <MobileDisclosure label="Headline, address and contact" summary="Nursing roles">
          <label>
            Headline
            <input name="headline" defaultValue="" />
          </label>
        </MobileDisclosure>
      </form>,
    );
    const toggle = screen.getByRole("button", { name: "Headline, address and contact" });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    const region = document.getElementById(toggle.getAttribute("aria-controls") ?? "");
    expect(region).not.toBeNull();
    expect(region).toHaveClass("max-md:hidden");
    expect(screen.getByText("Nursing roles")).toBeInTheDocument();

    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(region).not.toHaveClass("max-md:hidden");
    fireEvent.change(screen.getByLabelText("Headline"), { target: { value: "Unsaved edit" } });

    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    // Hidden by CSS only: the same input, with the unsaved value, is still in the form.
    const input = screen.getByLabelText("Headline") as HTMLInputElement;
    expect(input.value).toBe("Unsaved edit");
    const form = input.form;
    expect(form).not.toBeNull();
    if (form) expect(new FormData(form).get("headline")).toBe("Unsaved edit");
  });

  it("opens itself when a field inside becomes invalid", async () => {
    render(
      <MobileDisclosure label="Privacy notice">
        <textarea aria-label="Privacy notice text" />
      </MobileDisclosure>,
    );
    const toggle = screen.getByRole("button", { name: "Privacy notice" });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    await act(async () => {
      screen.getByLabelText("Privacy notice text").setAttribute("aria-invalid", "true");
      await Promise.resolve();
    });
    expect(toggle).toHaveAttribute("aria-expanded", "true");
  });

  it("starts open when asked (nothing saved yet)", () => {
    render(
      <MobileDisclosure label="Privacy notice" defaultOpen>
        <p>Body</p>
      </MobileDisclosure>,
    );
    expect(screen.getByRole("button", { name: "Privacy notice" })).toHaveAttribute(
      "aria-expanded",
      "true",
    );
  });
});

describe("CollapsiblePanel", () => {
  it("names its control after the panel and reveals an error alert", async () => {
    render(
      <CollapsiblePanel title="Branding" titleId="branding" summary="Logo uploaded.">
        <div data-testid="body" />
      </CollapsiblePanel>,
    );
    expect(screen.getByRole("region", { name: "Branding" })).toBeInTheDocument();
    const toggle = screen.getByRole("button", { name: "Show Branding" });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(screen.getByText("Logo uploaded.")).toBeInTheDocument();
    await act(async () => {
      const alert = document.createElement("p");
      alert.setAttribute("role", "alert");
      screen.getByTestId("body").append(alert);
      await Promise.resolve();
    });
    expect(screen.getByRole("button", { name: "Hide Branding" })).toHaveAttribute(
      "aria-expanded",
      "true",
    );
  });
});

describe("DetailsTabs section links", () => {
  afterEach(() => window.history.replaceState(null, "", "/"));
  const tabs = [
    { id: "overview", label: "Overview", content: <p>Overview body</p> },
    { id: "interviews", label: "Interviews (1)", content: <p>Interviews body</p> },
  ];

  it("selects and focuses the linked tab without a new history entry", async () => {
    render(
      <>
        <a href="#section-interviews">Manage interview</a>
        <DetailsTabs label="Applicant sections" tabs={tabs} hashPrefix="section-" />
      </>,
    );
    expect(screen.getByRole("tab", { name: "Overview" })).toHaveAttribute("aria-selected", "true");
    const before = window.history.length;
    await act(async () => {
      fireEvent.click(screen.getByRole("link", { name: "Manage interview" }));
      await new Promise((resolve) => requestAnimationFrame(() => resolve(null)));
    });
    const interviews = screen.getByRole("tab", { name: "Interviews (1)" });
    expect(interviews).toHaveAttribute("aria-selected", "true");
    expect(interviews).toHaveFocus();
    expect(window.location.hash).toBe("#section-interviews");
    expect(window.history.length).toBe(before);
  });

  it("opens the tab named in the address on load", () => {
    window.history.replaceState(null, "", "/#section-interviews");
    render(<DetailsTabs label="Applicant sections" tabs={tabs} hashPrefix="section-" />);
    expect(screen.getByRole("tab", { name: "Interviews (1)" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
  });

  it("ignores links when no prefix is set", () => {
    render(
      <>
        <a href="#section-interviews">Manage interview</a>
        <DetailsTabs label="Applicant sections" tabs={tabs} />
      </>,
    );
    fireEvent.click(screen.getByRole("link", { name: "Manage interview" }));
    expect(screen.getByRole("tab", { name: "Overview" })).toHaveAttribute("aria-selected", "true");
  });
});
