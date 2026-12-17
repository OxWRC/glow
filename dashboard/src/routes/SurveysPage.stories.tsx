import type { Meta, StoryObj } from "@storybook/react-vite";
import { Link, MemoryRouter, Route, Routes } from "react-router-dom";
import { expect, userEvent, within } from "storybook/test";
import { withApiResponses } from "../lib/mocks/storyHelpers";
import { checkChar } from "../lib/studentIds";
import { SurveysPage } from "./SurveysPage";

const withCheck = (p: string) => p + checkChar(p);
const SCHOOL = withCheck("K7M2Q");
const UID = withCheck("7K3M9");

/** `nextHash` adds a story-only link standing in for the next QR scan. */
function Page({ hash = "", nextHash }: { hash?: string; nextHash?: string }) {
  return (
    <MemoryRouter initialEntries={[`/en/surveys${hash}`]}>
      {nextHash && <Link to={nextHash}>Next QR scan</Link>}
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
    // IDs go in the router's fragment, never a query string.
    await expect(location.search).not.toContain(UID);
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

export const WrongLengthId: Story = {
  // Valid check character, but ODK wants 6-character school IDs.
  args: { hash: `#school=${withCheck("K7M2")}&uid=${UID}` },
  play: async ({ canvasElement }) => {
    const c = within(canvasElement);
    await expect(c.getByRole("textbox", { name: "School ID" })).toHaveAttribute(
      "aria-invalid",
      "true",
    );
    await expect(
      c.getByText(
        "This school ID doesn't look right. Check it against your login card.",
      ),
    ).toBeVisible();
    await expect(c.queryByRole("link", { name: /^Start/ })).toBeNull();
  },
};

const NEXT_UID = withCheck("7K3MA");
export const NextStudentScan: Story = {
  args: {
    hash: `#school=${SCHOOL}&uid=${UID}`,
    nextHash: `#school=${SCHOOL}&uid=${NEXT_UID}`,
  },
  play: async ({ canvasElement }) => {
    const c = within(canvasElement);
    await expect(await c.findByText(UID)).toBeVisible();
    await userEvent.click(c.getByRole("link", { name: "Next QR scan" }));
    await expect(await c.findByText(NEXT_UID)).toBeVisible();
    await expect(c.queryByText(UID)).toBeNull();
  },
};
