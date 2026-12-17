import type { Meta, StoryObj } from "@storybook/react-vite";
import { http, HttpResponse } from "msw";
import { expect, within } from "storybook/test";
import { getExample } from "../mocks/contractExamples";
import { UnknownSchoolsPanel } from "./UnknownSchoolsPanel";

const example = getExample("admin.unknown-schools.list")!;

const meta = {
  title: "Components/UnknownSchoolsPanel",
  component: UnknownSchoolsPanel,
  args: { token: "t", locale: "en" },
} satisfies Meta<typeof UnknownSchoolsPanel>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Populated: Story = {
  parameters: {
    msw: {
      handlers: [
        http.get("/api/admin/unknown-schools", () =>
          HttpResponse.json(example.response),
        ),
      ],
    },
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(
      await canvas.findByRole("heading", { name: "Unknown schools" }),
    ).toBeVisible();
    await expect(
      await canvas.findByText(/14 submissions dropped/),
    ).toBeVisible();
    await expect(
      canvas.getByRole("columnheader", { name: "School ID" }),
    ).toBeVisible();
    await expect(
      canvas.getByRole("columnheader", { name: "Submissions" }),
    ).toBeVisible();
    const row = canvas.getByRole("row", { name: /K7Q2M9/ });
    await expect(within(row).getByText("K7Q2M9")).toHaveAttribute("lang", "en");
    await expect(within(row).getByRole("cell", { name: "11" })).toBeVisible();
    await expect(
      canvas.getByRole("row", { name: /\(blank\) 3/ }),
    ).toBeVisible();
  },
};

export const Empty: Story = {
  parameters: {
    msw: {
      handlers: [
        http.get("/api/admin/unknown-schools", () =>
          HttpResponse.json({ total: 0, schools: [] }),
        ),
      ],
    },
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(
      await canvas.findByText("No submissions from unknown schools."),
    ).toBeVisible();
    await expect(canvas.queryByRole("table")).toBeNull();
  },
};

export const LoadError: Story = {
  parameters: {
    msw: {
      handlers: [
        http.get("/api/admin/unknown-schools", () =>
          HttpResponse.json(
            { detail: "Admin access required" },
            { status: 403 },
          ),
        ),
      ],
    },
  },
  play: async ({ canvasElement }) => {
    await expect(
      await within(canvasElement).findByRole("alert"),
    ).toHaveTextContent(/Failed to load unknown schools/);
  },
};
