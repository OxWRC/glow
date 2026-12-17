import type { Meta, StoryObj } from "@storybook/react-vite";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { expect, userEvent, within } from "storybook/test";
import { withApiResponses } from "../lib/mocks/storyHelpers";
import { checkChar } from "../lib/studentIds";
import { SurveysPage } from "./SurveysPage";

const withCheck = (p: string) => p + checkChar(p);
const SCHOOL = withCheck("K7M2Q");
const UID = withCheck("7K3M9");

function Page({ hash = "" }: { hash?: string }) {
  return (
    <MemoryRouter initialEntries={[`/en/surveys${hash}`]}>
      <Routes>
        <Route path="/:locale/surveys" element={<SurveysPage />} />
      </Routes>
    </MemoryRouter>
  );
}

const meta = {
  title: "Pages/Surveys",
  component: Page,
  parameters: { layout: "fullscreen", msw: withApiResponses({}) },
} satisfies Meta<typeof Page>;
export default meta;
type Story = StoryObj<typeof meta>;

export const FromQrFragment: Story = {
  args: { hash: `#school=${SCHOOL.toLowerCase()}&uid=${UID}` },
  play: async ({ canvasElement }) => {
    const c = within(canvasElement);
    const links = await c.findAllByRole("link", { name: /^Start/ });
    await expect(links).toHaveLength(2);
    await expect(links[0]).toHaveAttribute(
      "href",
      expect.stringContaining(`d%5B%2Fdata%2Fuid%5D=${UID}`),
    );
    await expect(c.getByText(UID)).toHaveAttribute("dir", "ltr");
  },
};

export const ManualEntry: Story = {
  play: async ({ canvasElement }) => {
    const c = within(canvasElement);
    await userEvent.type(c.getByRole("textbox", { name: "School ID" }), SCHOOL);
    await userEvent.click(c.getByRole("button", { name: "Show my surveys" }));
    await expect(await c.findByText("Enter your student ID.")).toBeVisible();
    await userEvent.type(c.getByRole("textbox", { name: "Student ID" }), UID);
    await userEvent.click(c.getByRole("button", { name: "Show my surveys" }));
    await expect(
      await c.findByRole("link", { name: "Start BeWell" }),
    ).toBeVisible();
    await expect(location.search).toBe("");
  },
};

export const UnknownSchool: Story = {
  args: { hash: `#school=${SCHOOL}&uid=${UID}` },
  parameters: {
    msw: withApiResponses({ "GET /surveys": "surveys.unknown-school" }),
  },
  play: async ({ canvasElement }) => {
    await expect(
      await within(canvasElement).findByRole("alert"),
    ).toHaveTextContent("We don't recognise this school ID");
  },
};

export const Unavailable: Story = {
  args: { hash: `#school=${SCHOOL}&uid=${UID}` },
  parameters: {
    msw: withApiResponses({ "GET /surveys": "surveys.unavailable" }),
  },
  play: async ({ canvasElement }) => {
    const c = within(canvasElement);
    await expect(await c.findByRole("alert")).toHaveTextContent(
      "Surveys aren't available right now",
    );
    await expect(c.getByRole("button", { name: "Try again" })).toBeVisible();
  },
};
