import {
  describe,
  it,
  expect,
  afterEach,
  afterAll,
  beforeAll,
  vi,
} from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { getExample } from "../lib/mocks/contractExamples";

vi.mock("../runtimeConfig", () => ({
  getRuntimeConfig: () => ({
    apiBase: "http://api.test",
    oidcIssuer: "",
    oidcClientId: "",
    demoMode: false,
    mailViewerUrl: "",
  }),
}));

const auth = vi.hoisted(() => ({
  identity: null as unknown,
}));
vi.mock("../auth/AuthContext", () => ({
  useAuth: () => ({ token: "t", identity: auth.identity }),
}));

import { GenerateStudentLoginsPage } from "./GenerateStudentLoginsPage";

const created = getExample("schools.student-id-prefixes.created")!;
const forbidden = getExample("schools.student-id-prefixes.forbidden")!;
const url = "http://api.test/schools/7/student-id-prefixes";

const posts: { body: string; auth: string | null }[] = [];
const server = setupServer();
beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
afterAll(() => server.close());
afterEach(() => {
  cleanup();
  server.resetHandlers();
  posts.length = 0;
});

const ok = http.post(url, async ({ request }) => {
  posts.push({
    body: await request.text(),
    auth: request.headers.get("authorization"),
  });
  return HttpResponse.json(created.response, { status: created.status });
});

const school = {
  kind: "authenticated",
  id: 1,
  username: "t",
  is_admin: false,
  schools: [{ id: 7, name: "Riverside Academy" }],
};

function setup(identity: unknown = school) {
  auth.identity = identity;
  const router = createMemoryRouter(
    [
      {
        path: "/:locale/generate-student-logins",
        element: <GenerateStudentLoginsPage />,
      },
    ],
    { initialEntries: ["/en/generate-student-logins"] },
  );
  render(<RouterProvider router={router} />);
}

async function addThree() {
  await userEvent.type(
    screen.getByRole("textbox", { name: "Paste names, one per line" }),
    "Amira{Enter}Ben{Enter}Chloe",
  );
  await userEvent.click(
    screen.getByRole("button", { name: "Add these names" }),
  );
}

const generate = () => screen.getByRole("button", { name: "Generate logins" });

describe("GenerateStudentLoginsPage", () => {
  it("generates a sheet with one POST and no body", async () => {
    server.use(ok);
    setup();
    await addThree();
    await userEvent.click(generate());
    const cards = await screen.findByRole("list", { name: "Student logins" });
    expect(within(cards).getAllByRole("listitem")).toHaveLength(3);
    expect(posts).toEqual([{ body: "", auth: "Bearer t" }]);
  });

  it("disables Generate while the list is empty", () => {
    setup();
    expect((generate() as HTMLButtonElement).disabled).toBe(true);
  });

  it("explains a 503 and recovers with Try again", async () => {
    server.use(http.post(url, () => new HttpResponse(null, { status: 503 })));
    setup();
    await addThree();
    await userEvent.click(generate());
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toMatch(/server had a problem/);
    expect(alert.textContent).toMatch(/prefix-fetch 503 · \d\d:\d\d:\d\d/);
    expect(
      screen.getAllByRole("textbox", { name: /Student name/ }),
    ).toHaveLength(3);
    server.use(ok);
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(
      await screen.findByRole("list", { name: "Student logins" }),
    ).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("explains a 401 as an expired sign-in with a link", async () => {
    server.use(http.post(url, () => new HttpResponse(null, { status: 401 })));
    setup();
    await addThree();
    await userEvent.click(generate());
    expect((await screen.findByRole("alert")).textContent).toMatch(
      /sign-in has expired/,
    );
    expect(
      screen.getByRole("link", { name: "Sign in again" }).getAttribute("href"),
    ).toBe("/en/login");
  });

  it("disables Try again while a request is in flight", async () => {
    server.use(http.post(url, () => new HttpResponse(null, { status: 503 })));
    setup();
    await addThree();
    await userEvent.click(generate());
    await screen.findByRole("alert");
    server.use(
      http.post(url, async () => {
        await new Promise((r) => setTimeout(r, 100));
        return HttpResponse.json(created.response, { status: created.status });
      }),
    );
    const retry = screen.getByRole("button", { name: "Try again" });
    await userEvent.click(retry);
    expect((retry as HTMLButtonElement).disabled).toBe(true);
    await screen.findByRole("list", { name: "Student logins" });
  });

  it("explains a 403 as not linked", async () => {
    server.use(
      http.post(url, () =>
        HttpResponse.json(forbidden.response, { status: forbidden.status }),
      ),
    );
    setup();
    await addThree();
    await userEvent.click(generate());
    expect((await screen.findByRole("alert")).textContent).toMatch(
      /not linked/,
    );
  });

  it("explains a network error", async () => {
    server.use(http.post(url, () => HttpResponse.error()));
    setup();
    await addThree();
    await userEvent.click(generate());
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toMatch(/could not be reached/);
    expect(alert.textContent).toMatch(/prefix-fetch network/);
  });

  it("hides the form once generated; Start over needs confirmation", async () => {
    HTMLDialogElement.prototype.showModal = function () {
      this.setAttribute("open", "");
    };
    HTMLDialogElement.prototype.close = function () {
      this.removeAttribute("open");
    };
    server.use(ok);
    setup();
    await addThree();
    await userEvent.click(generate());
    await screen.findByRole("list", { name: "Student logins" });
    expect(
      screen.queryByRole("button", { name: "Generate logins" }),
    ).toBeNull();
    const idsOf = () =>
      within(screen.getByRole("list", { name: "Student logins" }))
        .getAllByRole("listitem")
        .map((li) => li.textContent);
    const before = idsOf();

    await userEvent.click(screen.getByRole("button", { name: "Start over" }));
    expect(screen.getByRole("dialog").textContent).toMatch(/cannot recover/);
    await userEvent.click(
      screen.getByRole("button", { name: "Cancel, keep logins" }),
    );
    expect(idsOf()).toEqual(before);

    await userEvent.click(screen.getByRole("button", { name: "Start over" }));
    await userEvent.click(
      screen.getByRole("button", { name: "Clear logins and start over" }),
    );
    expect(generate()).toBeTruthy();
    expect(
      screen.getAllByRole("textbox", { name: /Student name/ }),
    ).toHaveLength(3);
    expect(posts).toHaveLength(1);
  });

  it("shows admins no form", () => {
    setup({ ...school, is_admin: true });
    expect(screen.getByText(/Sign in with a school account/)).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Generate logins" }),
    ).toBeNull();
  });

  it("shows anonymous users no form", () => {
    setup({ kind: "anonymous" });
    expect(
      screen.queryByRole("button", { name: "Generate logins" }),
    ).toBeNull();
  });

  it("offers a select for several schools", () => {
    setup({
      ...school,
      schools: [...school.schools, { id: 8, name: "Hillside" }],
    });
    expect(screen.getByRole("combobox", { name: "School" })).toBeTruthy();
  });

  it("has an open help panel with the cannot-recover sentence", () => {
    setup();
    const help = screen.getByRole("group");
    expect(help.hasAttribute("open")).toBe(true);
    expect(help.textContent).toMatch(/cannot recover them if they are lost/);
  });
});
