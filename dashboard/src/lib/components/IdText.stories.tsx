import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, within } from "storybook/test";
import { IdInput, IdText } from "./IdText";

const meta = {
  title: "Components/IdText",
  component: IdText,
  args: { value: "7K3Q9E" },
} satisfies Meta<typeof IdText>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Text: Story = {
  play: async ({ canvasElement }) => {
    const el = within(canvasElement).getByText("7K3Q9E");
    await expect(el).toHaveAttribute("dir", "ltr");
    await expect(el).toHaveAttribute("lang", "en");
  },
};

export const Input: Story = {
  render: () => (
    <label>
      Student ID
      <IdInput />
    </label>
  ),
  play: async ({ canvasElement }) => {
    const input = within(canvasElement).getByRole("textbox", {
      name: "Student ID",
    });
    await expect(input).toHaveAttribute("dir", "ltr");
    await expect(input).toHaveAttribute("lang", "en");
    await expect(input).toHaveAttribute("autocapitalize", "characters");
    await expect(input).toHaveAttribute("spellcheck", "false");
    await userEvent.type(input, "7k3");
    await expect(input).toHaveValue("7k3");
  },
};
