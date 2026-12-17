import {
  describe,
  it,
  expect,
  afterEach,
  afterAll,
  beforeAll,
  vi,
} from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { getExample } from "../lib/mocks/contractExamples";
import { checkChar } from "../lib/studentIds";

vi.mock("../runtimeConfig", () => ({
  getRuntimeConfig: () => ({
    apiBase: "http://api.test",
    oidcIssuer: "",
    oidcClientId: "",
    demoMode: false,
    mailViewerUrl: "",
  }),
}));

import { SurveysPage, parseSurveyFragment, withPrefill } from "./SurveysPage";

const withCheck = (p: string) => p + checkChar(p);
const SCHOOL = withCheck("AB1");
const UID = withCheck("7K3M9");
const list = getExample("surveys.list")!;
const unknown = getExample("surveys.unknown-school")!;
const unavailable = getExample("surveys.unavailable")!;

const urls: string[] = [];
const server = setupServer();
beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
afterAll(() => server.close());
afterEach(() => {
  cleanup();
  server.resetHandlers();
  urls.length = 0;
  history.replaceState(null, "", "/");
});

const ok = http.get("http://api.test/surveys", ({ request }) => {
  urls.push(request.url);
  return HttpResponse.json(list.response, { status: list.status });
});

function setup(hash = "") {
  history.replaceState(null, "", `/en/surveys${hash}`);
  const router = createMemoryRouter(
    [{ path: "/:locale/surveys", element: <SurveysPage /> }],
    { initialEntries: [`/en/surveys${hash}`] },
  );
  render(<RouterProvider router={router} />);
  return router;
}

describe("helpers", () => {
  it("parses the fragment", () => {
    expect(parseSurveyFragment("#school=A&uid=B")).toEqual({
      school: "A",
      uid: "B",
    });
    expect(parseSurveyFragment("")).toEqual({});
  });
  it("appends encoded prefill", () => {
    expect(withPrefill("https://o/x?st=1", "S", "U")).toBe(
      "https://o/x?st=1&d%5B%2Fdata%2Fuid%5D=U&d%5B%2Fdata%2Fschool%5D=S",
    );
  });
});

describe("SurveysPage", () => {
  it("lists links with prefill, sending only the school", async () => {
    server.use(ok);
    setup(`#school=${SCHOOL}&uid=${UID}`);
    const links = await screen.findAllByRole("link", { name: /^Start/ });
    expect(links.map((a) => a.getAttribute("href"))).toEqual(
      (list.response.surveys as { url: string }[]).map((s) =>
        withPrefill(s.url, SCHOOL, UID),
      ),
    );
    expect(links[0].getAttribute("aria-label")).toBe("Start Demographics");
    expect(urls).toHaveLength(1);
    expect(new URL(urls[0]).search).toBe(`?school=${SCHOOL}`);
    expect(urls.join()).not.toContain(UID);
  });

  it("accepts lowercase and spaces", async () => {
    server.use(ok);
    setup(`#school=${SCHOOL.toLowerCase()}&uid=%20${UID.toLowerCase()}%20`);
    const [first] = await screen.findAllByRole("link", { name: /^Start/ });
    expect(first.getAttribute("href")).toContain(`=${UID}&`);
  });

  it("shows a field error for a bad check character and makes no request", async () => {
    server.use(ok);
    const bad = UID.slice(0, -1) + (UID.endsWith("0") ? "1" : "0");
    setup(`#school=${SCHOOL}&uid=${bad}`);
    const input = screen.getByRole("textbox", { name: "Student ID" });
    expect(input.getAttribute("aria-invalid")).toBe("true");
    expect(input.getAttribute("aria-describedby")).toBeTruthy();
    expect(
      document.getElementById(input.getAttribute("aria-describedby")!)
        ?.textContent,
    ).toMatch(/doesn't look right/);
    expect(urls).toHaveLength(0);
  });

  it.each([
    ["a 3-character school ID", withCheck("AB"), UID, "School ID"],
    ["a 5-character school ID", withCheck("AB12"), UID, "School ID"],
    ["a 6-character school ID", UID, UID, "School ID"],
    ["a school ID and student ID swapped", UID, SCHOOL, "School ID"],
    ["a 5-character student ID", SCHOOL, withCheck("7K3M"), "Student ID"],
    ["a 10-character student ID", SCHOOL, withCheck("7K3M9ABCD"), "Student ID"],
  ])("rejects %s that ODK would refuse", (_, school, uid, name) => {
    server.use(ok);
    setup(`#school=${school}&uid=${uid}`);
    const input = screen.getByRole("textbox", { name });
    expect(input.getAttribute("aria-invalid")).toBe("true");
    expect(urls).toHaveLength(0);
  });

  it("accepts 9-character student IDs", async () => {
    server.use(ok);
    setup(`#school=${SCHOOL}&uid=${withCheck("7K3M9ABC")}`);
    expect(await screen.findAllByRole("link", { name: /^Start/ })).toHaveLength(
      2,
    );
  });

  it("a new QR fragment replaces the previous student's IDs", async () => {
    server.use(ok);
    const next = withCheck("7K3MA");
    const router = setup(`#school=${SCHOOL}&uid=${UID}`);
    await screen.findAllByRole("link", { name: /^Start/ });
    await router.navigate(`/en/surveys#school=${SCHOOL}&uid=${next}`);
    await screen.findByText(next);
    const [first] = await screen.findAllByRole("link", { name: /^Start/ });
    expect(first.getAttribute("href")).toContain(`=${next}&`);
    expect(screen.queryByText(UID)).toBeNull();
  });

  it("explains an unknown school", async () => {
    server.use(
      http.get("http://api.test/surveys", () =>
        HttpResponse.json(unknown.response, { status: unknown.status }),
      ),
    );
    setup(`#school=${SCHOOL}&uid=${UID}`);
    expect((await screen.findByRole("alert")).textContent).toMatch(
      /don't recognise this school ID/,
    );
  });

  it("explains 503 and retries", async () => {
    server.use(
      http.get("http://api.test/surveys", () =>
        HttpResponse.json(unavailable.response, {
          status: unavailable.status,
        }),
      ),
    );
    setup(`#school=${SCHOOL}&uid=${UID}`);
    expect((await screen.findByRole("alert")).textContent).toMatch(
      /aren't available right now/,
    );
    server.use(ok);
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findAllByRole("link", { name: /^Start/ })).toHaveLength(
      2,
    );
  });

  it("manual entry writes the fragment, not the query string", async () => {
    server.use(ok);
    const router = setup();
    await userEvent.type(
      screen.getByRole("textbox", { name: "School ID" }),
      SCHOOL.toLowerCase(),
    );
    await userEvent.type(
      screen.getByRole("textbox", { name: "Student ID" }),
      ` ${UID} `,
    );
    await userEvent.click(
      screen.getByRole("button", { name: "Show my surveys" }),
    );
    await screen.findAllByRole("link", { name: /^Start/ });
    expect(router.state.location.hash).toBe(`#school=${SCHOOL}&uid=${UID}`);
    expect(router.state.location.search).toBe("");
    expect(urls.join()).not.toContain(UID);
  });

  it("shows distinct required and invalid errors", async () => {
    setup();
    await userEvent.type(
      screen.getByRole("textbox", { name: "School ID" }),
      "!!",
    );
    await userEvent.click(
      screen.getByRole("button", { name: "Show my surveys" }),
    );
    const text = screen
      .getAllByText(/./)
      .map((e) => e.textContent)
      .join("|");
    expect(text).toMatch(/Enter your student ID/);
    expect(text).toMatch(/school ID doesn't look right/);
    expect(urls).toHaveLength(0);
  });

  it("marks ID inputs ltr and English", () => {
    setup();
    for (const name of ["School ID", "Student ID"]) {
      const el = screen.getByRole("textbox", { name });
      expect(el.getAttribute("dir")).toBe("ltr");
      expect(el.getAttribute("lang")).toBe("en");
    }
  });
});
