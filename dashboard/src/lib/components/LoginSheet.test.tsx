import { describe, it, expect, afterEach, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ALPHABET } from "../studentIds";
import { LoginSheet, qrPayload } from "./LoginSheet";

const URL_ = "https://glow.example.org/en/surveys";
const students = [
  { name: "Amira Khan", id: "7K3M9X" },
  { name: "Ben Okafor", id: "7R2TD4" },
  { name: "Chloe Lin", id: "79HWP0" },
];
const sheet = () => (
  <LoginSheet
    schoolId="4K7Q2Z"
    students={students}
    surveysUrl={URL_}
    generatedAt={new Date("2026-12-17T10:00:00Z")}
  />
);

afterEach(cleanup);

describe("LoginSheet", () => {
  it("renders one card per student with name, LTR id and consent box", () => {
    render(sheet());
    const cards = screen.getAllByRole("listitem");
    expect(cards).toHaveLength(3);
    students.forEach((s, i) => {
      const card = within(cards[i]);
      expect(card.getByText(s.name)).toBeTruthy();
      expect(card.getByText(s.id).closest("[dir=ltr]")).toBeTruthy();
      expect(card.getByText("Parental consent")).toBeTruthy();
    });
  });

  it("encodes the login in the QR without leaking the id into its label", () => {
    expect(qrPayload(URL_, "4K7Q2Z", "7K3M9X")).toBe(
      `${URL_}#school=4K7Q2Z&uid=7K3M9X`,
    );
    render(sheet());
    const qrs = screen.getAllByRole("img");
    expect(qrs).toHaveLength(3);
    qrs.forEach((q, i) => {
      expect(q.getAttribute("aria-label")).not.toContain(students[i].id);
      expect(q.getAttribute("data-qr-value")).toBe(
        `${URL_}#school=4K7Q2Z&uid=${students[i].id}`,
      );
    });
  });

  it("shows header, instruction link and footer", () => {
    render(sheet());
    expect(screen.getByText(/GLOW Student Logins \(School Id:/)).toBeTruthy();
    expect(screen.getByText("4K7Q2Z").getAttribute("dir")).toBe("ltr");
    const link = screen.getByRole("link", { name: URL_ });
    expect(link.getAttribute("href")).toBe(URL_);
    expect(
      screen.getByText(/must be the same each year the survey is completed/),
    ).toBeTruthy();
    expect(screen.getByText(ALPHABET).getAttribute("dir")).toBe("ltr");
    expect(
      screen.getByText("PLEASE DO NOT SEND THIS DOCUMENT TO WRC"),
    ).toBeTruthy();
    expect(screen.getByText(/Dec 17, 2026/)).toBeTruthy();
  });

  it("print button calls window.print", async () => {
    const print = vi.spyOn(window, "print").mockImplementation(() => {});
    render(sheet());
    await userEvent.click(
      screen.getByRole("button", { name: "Save as PDF / Print" }),
    );
    expect(print).toHaveBeenCalledOnce();
  });
});
