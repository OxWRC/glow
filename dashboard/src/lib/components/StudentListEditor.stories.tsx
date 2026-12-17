import { useState } from "react";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, within } from "storybook/test";
import { StudentListEditor } from "./StudentListEditor";

function Harness({ initial }: { initial: string[] }) {
  const [names, setNames] = useState(initial);
  return <StudentListEditor names={names} onChange={setNames} />;
}

const meta = {
  title: "Components/StudentListEditor",
  component: StudentListEditor,
  args: { names: [], onChange: () => {} },
  render: (_, { parameters }) => <Harness initial={parameters.initial ?? []} />,
} satisfies Meta<typeof StudentListEditor>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Paste: Story = {
  play: async ({ canvasElement }) => {
    const c = within(canvasElement);
    await userEvent.type(
      c.getByRole("textbox", { name: "Paste names, one per line" }),
      "Amira{Enter}Ben{Enter}{Enter}Chloe",
    );
    await userEvent.click(c.getByRole("button", { name: "Add these names" }));
    await expect(c.getAllByRole("listitem")).toHaveLength(3);
    await expect(
      c.getByRole("heading", { name: "Students (3)" }),
    ).toBeVisible();
  },
};

export const Remove: Story = {
  parameters: { initial: ["Amira", "Ben"] },
  play: async ({ canvasElement }) => {
    const c = within(canvasElement);
    await userEvent.click(c.getByRole("button", { name: "Remove Amira" }));
    await expect(c.getAllByRole("listitem")).toHaveLength(1);
    await expect(
      c.getByRole("textbox", { name: "Student name 1" }),
    ).toHaveValue("Ben");
  },
};
