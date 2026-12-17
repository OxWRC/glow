import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent, within } from "storybook/test";
import { PrefixError } from "../api";
import { PrefixErrorAlert } from "./PrefixErrorAlert";

const at = (e: PrefixError) => {
  e.at = new Date(2026, 11, 17, 14, 2, 11);
  return e;
};

const meta = {
  title: "Components/PrefixErrorAlert",
  component: PrefixErrorAlert,
  args: { onRetry: fn(), error: at(new PrefixError("server", 503)) },
} satisfies Meta<typeof PrefixErrorAlert>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Server: Story = {
  play: async ({ canvasElement, args }) => {
    const c = within(canvasElement);
    await expect(c.getByRole("alert")).toHaveTextContent(
      "the server had a problem",
    );
    await expect(c.getByText("prefix-fetch 503 · 14:02:11")).toBeVisible();
    await userEvent.click(c.getByRole("button", { name: "Try again" }));
    await expect(args.onRetry).toHaveBeenCalledOnce();
  },
};

export const Session: Story = {
  args: { error: at(new PrefixError("session", 401)) },
  play: async ({ canvasElement }) => {
    const c = within(canvasElement);
    await expect(c.getByRole("alert")).toHaveTextContent("sign-in has expired");
    await expect(
      c.getByRole("link", { name: "Sign in again" }),
    ).toHaveAttribute("href", "/en/login");
  },
};

export const Forbidden: Story = {
  args: { error: at(new PrefixError("forbidden", 403)) },
  play: async ({ canvasElement }) => {
    const c = within(canvasElement);
    await expect(c.getByRole("alert")).toHaveTextContent("not linked");
    await expect(c.getByText(/prefix-fetch 403/)).toBeVisible();
  },
};

export const Network: Story = {
  args: { error: at(new PrefixError("network")) },
  play: async ({ canvasElement }) => {
    const c = within(canvasElement);
    await expect(c.getByRole("alert")).toHaveTextContent(
      "could not be reached",
    );
    await expect(c.getByText(/prefix-fetch network/)).toBeVisible();
  },
};
