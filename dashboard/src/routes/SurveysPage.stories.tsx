import type { Meta, StoryObj } from "@storybook/react-vite";
import { Link, MemoryRouter, Route, Routes } from "react-router-dom";
import { expect, userEvent, waitFor, within } from "storybook/test";
import { http, HttpResponse } from "msw";
import { getExample } from "../lib/mocks/contractExamples";
import { createHandlersFromExamples } from "../lib/mocks/handlersFromExamples";
import { withApiResponses } from "../lib/mocks/storyHelpers";
import { checkChar } from "../lib/studentIds";
import { AuthProvider } from "../auth/AuthContext";
import { SurveysPage } from "./SurveysPage";

const withCheck = (p: string) => p + checkChar(p);
const SCHOOL = withCheck("K7M");
const UID = withCheck("7K3M9");

/** `nextHash` adds a story-only link standing in for the next QR scan. */
function Page({ hash = "", nextHash }: { hash?: string; nextHash?: string }) {
  return (
    <AuthProvider>
      <MemoryRouter initialEntries={[`/en/surveys${hash}`]}>
        {nextHash && <Link to={nextHash}>Next QR scan</Link>}
        <Routes>
          <Route path="/:locale/surveys" element={<SurveysPage />} />
        </Routes>
      </MemoryRouter>
    </AuthProvider>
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
    const links = await waitFor(async () => {
      const l = c.getAllByRole("link", { name: /^Start/ });
      await expect(l).toHaveLength(2);
      return l;
    });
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

export const ChangeOneId: Story = {
  args: { hash: `#school=${SCHOOL}&uid=${UID}` },
  play: async ({ canvasElement }) => {
    const c = within(canvasElement);
    const next = withCheck("7K3MA");
    await userEvent.click(
      await c.findByRole("button", { name: "Use different IDs" }),
    );
    await expect(c.getByRole("textbox", { name: "School ID" })).toHaveValue(
      SCHOOL,
    );
    const uid = c.getByRole("textbox", { name: "Student ID" });
    await expect(uid).toHaveValue(UID);
    await userEvent.clear(uid);
    await userEvent.type(uid, next);
    await userEvent.click(c.getByRole("button", { name: "Show my surveys" }));
    await expect(await c.findByText(next)).toBeVisible();
  },
};

const mySchools = getExample("schools.user-default")!;

export const SignedInSchoolSuggestions: Story = {
  beforeEach: () => {
    localStorage.setItem(
      "auth",
      JSON.stringify({ token: "t", identity: { kind: "authenticated" } }),
    );
    return () => localStorage.removeItem("auth");
  },
  parameters: {
    msw: {
      handlers: [
        http.get("/api/schools", () => HttpResponse.json(mySchools.response)),
        ...createHandlersFromExamples(),
      ],
    },
  },
  play: async ({ canvasElement }) => {
    const c = within(canvasElement);
    const input = c.getByRole("textbox", { name: "School ID" });
    await waitFor(async () => {
      const list = (input as HTMLInputElement).list;
      await expect(
        [...(list?.options ?? [])].map((o) => `${o.value} ${o.label}`),
      ).toEqual(["K7MP Focus School Academy", "Q2RO Neighbouring School"]);
    });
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

/** BeWell's link fails until Try again: its form wasn't ready with Enketo. */
let bewellDown = true;
export const OneLinkUnavailable: Story = {
  args: { hash: `#school=${SCHOOL}&uid=${UID}` },
  parameters: {
    msw: {
      handlers: [
        http.get("/api/surveys/bewell_questionnaire/link", () => {
          if (!bewellDown) return undefined; // fall through to the examples
          const ex = getExample("surveys.link.unavailable")!;
          return HttpResponse.json(ex.response, { status: ex.status });
        }),
        ...createHandlersFromExamples(),
      ],
    },
  },
  beforeEach: () => {
    bewellDown = true;
  },
  play: async ({ canvasElement }) => {
    const c = within(canvasElement);
    await expect(
      await c.findByText("This link is currently unavailable."),
    ).toBeVisible();
    await expect(
      await c.findByRole("link", { name: "Start Demographics" }),
    ).toBeVisible();
    bewellDown = false;
    await userEvent.click(c.getByRole("button", { name: "Try again: BeWell" }));
    await expect(
      await c.findByRole("link", { name: "Start BeWell" }),
    ).toBeVisible();
  },
};

export const OdkDown: Story = {
  args: { hash: `#school=${SCHOOL}&uid=${UID}` },
  parameters: {
    msw: withApiResponses({
      "GET /surveys/{form_id}/link": "surveys.link.unavailable",
    }),
  },
  play: async ({ canvasElement }) => {
    const c = within(canvasElement);
    await waitFor(() =>
      expect(
        c.getAllByText("This link is currently unavailable."),
      ).toHaveLength(2),
    );
    await expect(c.getByText("Demographics")).toBeVisible();
    await expect(c.getByText("BeWell")).toBeVisible();
    await expect(c.queryByRole("link", { name: /^Start/ })).toBeNull();
  },
};

export const WrongLengthId: Story = {
  // Valid check character, but school IDs are 4 characters.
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
