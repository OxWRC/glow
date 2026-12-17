import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent, within } from "storybook/test";
import { generateStudentIds } from "../studentIds";
import { LoginSheet } from "./LoginSheet";

const names = Array.from({ length: 23 }, (_, i) => `Student ${i + 1}`);
const ids = generateStudentIds("7", names.length);
const many = names.map((name, i) => ({ name, id: ids[i] }));

const meta = {
  title: "Components/LoginSheet",
  component: LoginSheet,
  parameters: { layout: "fullscreen" },
  args: {
    schoolId: "4K7Q2Z",
    surveysUrl: "https://glow.example.org/en/surveys",
    generatedAt: new Date("2026-12-17T10:00:00Z"),
    students: many.slice(0, 3),
  },
} satisfies Meta<typeof LoginSheet>;
export default meta;
type Story = StoryObj<typeof meta>;

export const ThreeStudents: Story = {
  play: async ({ canvasElement, args }) => {
    const c = within(canvasElement);
    await expect(c.getAllByRole("listitem")).toHaveLength(3);
    const first = args.students[0];
    await expect(c.getByText(first.id)).toHaveAttribute("dir", "ltr");
    await expect(
      c.getByText("PLEASE DO NOT SEND THIS DOCUMENT TO WRC"),
    ).toBeVisible();
  },
};

export const MultiPage: Story = {
  args: { students: many },
  play: async ({ canvasElement }) => {
    const c = within(canvasElement);
    await expect(c.getAllByRole("listitem")).toHaveLength(23);
    await expect(c.getAllByRole("img")).toHaveLength(23);
  },
};

export const PrintButton: Story = {
  play: async ({ canvasElement }) => {
    const print = fn();
    window.print = print;
    await userEvent.click(
      within(canvasElement).getByRole("button", {
        name: "Save as PDF / Print",
      }),
    );
    await expect(print).toHaveBeenCalledOnce();
  },
};
