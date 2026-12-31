import {
  describe,
  it,
  expect,
  afterEach,
  afterAll,
  beforeAll,
  vi,
} from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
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

const auth = vi.hoisted(() => ({ token: null as string | null }));
vi.mock("../auth/AuthContext", () => ({
  useAuth: () => ({ token: auth.token }),
}));

import { SurveysPage, parseSurveyFragment, withPrefill } from "./SurveysPage";

const withCheck = (p: string) => p + checkChar(p);
const SCHOOL = withCheck("AB1");
const UID = withCheck("7K3M9");
const list = getExample("surveys.list")!;
const unknown = getExample("surveys.unknown-school")!;
const linkOf: Record<string, ReturnType<typeof getExample>> = {
  demographics_questionnaire: getExample("surveys.link"),
  bewell_questionnaire: getExample("surveys.link.bewell"),
};
const unavailable = getExample("surveys.link.unavailable")!;
const linkUrls = (list.response.surveys as { form_id: string }[]).map(
  (s) => linkOf[s.form_id]!.response.url as string,
);

const urls: string[] = [];
const server = setupServer();
beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
afterAll(() => server.close());
afterEach(() => {
  cleanup();
  server.resetHandlers();
  urls.length = 0;
  auth.token = null;
  history.replaceState(null, "", "/");
});

const listOk = http.get("http://api.test/surveys", ({ request }) => {
  urls.push(request.url);
  return HttpResponse.json(list.response, { status: list.status });
});
/** Per-survey links; forms in `down` answer 503. */
const links = (down: string[] = []) =>
  http.get("http://api.test/surveys/:formId/link", ({ request, params }) => {
    urls.push(request.url);
    const ex = down.includes(params.formId as string)
      ? unavailable
      : linkOf[params.formId as string]!;
    return HttpResponse.json(ex.response, { status: ex.status });
  });
const ok = [listOk, links()];

/** Rows load separately: wait until every one has settled. */
const settled = (role: "link" | "unavailable") =>
  waitFor(() => {
    const els =
      role === "link"
        ? screen.getAllByRole("link", { name: /^Start/ })
        : screen.getAllByText("This link is currently unavailable.");
    expect(els).toHaveLength(2);
    return els;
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
    server.use(...ok);
    setup(`#school=${SCHOOL}&uid=${UID}`);
    const found = await settled("link");
    expect(found.map((a) => a.getAttribute("href"))).toEqual(
      linkUrls.map((u) => withPrefill(u, SCHOOL, UID)),
    );
    expect(found[0].getAttribute("aria-label")).toBe("Start Demographics");
    expect(urls.map((u) => new URL(u).pathname).sort()).toEqual([
      "/surveys",
      "/surveys/bewell_questionnaire/link",
      "/surveys/demographics_questionnaire/link",
    ]);
    for (const u of urls) expect(new URL(u).search).toBe(`?school=${SCHOOL}`);
    expect(urls.join()).not.toContain(UID);
  });

  it("lists titles before links arrive", async () => {
    server.use(
      listOk,
      http.get(
        "http://api.test/surveys/:formId/link",
        () => new Promise(() => {}),
      ),
    );
    setup(`#school=${SCHOOL}&uid=${UID}`);
    expect(await screen.findByText("BeWell")).toBeTruthy();
    expect(screen.getAllByText("Loading link…")).toHaveLength(2);
    expect(screen.queryByRole("link", { name: /^Start/ })).toBeNull();
  });

  it("shows one unavailable survey while the others link, and Try again recovers it", async () => {
    server.use(listOk, links(["bewell_questionnaire"]));
    setup(`#school=${SCHOOL}&uid=${UID}`);
    const row = (await screen.findByText("BeWell")).closest("li")!;
    const note = await within(row).findByText(
      "This link is currently unavailable.",
    );
    expect(note.closest("[aria-live]")?.getAttribute("aria-live")).toBe(
      "polite",
    );
    expect(within(row).getByText("Try again in a minute.")).toBeTruthy();
    expect(
      screen.getByRole("link", { name: "Start Demographics" }),
    ).toBeTruthy();
    server.use(links());
    await userEvent.click(
      screen.getByRole("button", { name: "Try again: BeWell" }),
    );
    expect(
      await screen.findByRole("link", { name: "Start BeWell" }),
    ).toBeTruthy();
    expect(
      screen.queryByText("This link is currently unavailable."),
    ).toBeNull();
    expect(urls.join()).not.toContain(UID);
  });

  it("ODK down: every survey title shows, each unavailable", async () => {
    server.use(
      listOk,
      links(["demographics_questionnaire", "bewell_questionnaire"]),
    );
    setup(`#school=${SCHOOL}&uid=${UID}`);
    await settled("unavailable");
    expect(screen.getByText("Demographics")).toBeTruthy();
    expect(screen.getByText("BeWell")).toBeTruthy();
    expect(
      screen.getAllByRole("button", { name: /^Try again: / }),
    ).toHaveLength(2);
    expect(screen.queryByRole("link", { name: /^Start/ })).toBeNull();
  });

  it("accepts lowercase and spaces", async () => {
    server.use(...ok);
    setup(`#school=${SCHOOL.toLowerCase()}&uid=%20${UID.toLowerCase()}%20`);
    const [first] = await screen.findAllByRole("link", { name: /^Start/ });
    expect(first.getAttribute("href")).toContain(`=${UID}&`);
  });

  it("shows a field error for a bad check character and makes no request", async () => {
    server.use(...ok);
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
    server.use(...ok);
    setup(`#school=${school}&uid=${uid}`);
    const input = screen.getByRole("textbox", { name });
    expect(input.getAttribute("aria-invalid")).toBe("true");
    expect(urls).toHaveLength(0);
  });

  it("accepts 9-character student IDs", async () => {
    server.use(...ok);
    setup(`#school=${SCHOOL}&uid=${withCheck("7K3M9ABC")}`);
    await settled("link");
  });

  it("a new QR fragment replaces the previous student's IDs", async () => {
    server.use(...ok);
    const next = withCheck("7K3MA");
    const router = setup(`#school=${SCHOOL}&uid=${UID}`);
    await screen.findAllByRole("link", { name: /^Start/ });
    await router.navigate(`/en/surveys#school=${SCHOOL}&uid=${next}`);
    await screen.findByText(next);
    const [first] = await screen.findAllByRole("link", { name: /^Start/ });
    expect(first.getAttribute("href")).toContain(`=${next}&`);
    expect(screen.queryByText(UID)).toBeNull();
  });

  it("Use different IDs keeps the IDs to edit", async () => {
    server.use(...ok);
    const next = withCheck("7K3MA");
    setup(`#school=${SCHOOL}&uid=${UID}`);
    await settled("link");
    await userEvent.click(
      screen.getByRole("button", { name: "Use different IDs" }),
    );
    const value = (label: string) =>
      (screen.getByLabelText(label) as HTMLInputElement).value;
    expect(value("School ID")).toBe(SCHOOL);
    expect(value("Student ID")).toBe(UID);
    const uidInput = screen.getByLabelText("Student ID");
    await userEvent.clear(uidInput);
    await userEvent.type(uidInput, next);
    await userEvent.click(
      screen.getByRole("button", { name: "Show my surveys" }),
    );
    const [first] = await settled("link");
    expect(first.getAttribute("href")).toContain(`=${next}&`);
  });

  describe("school ID suggestions", () => {
    const mine = getExample("schools.user-default")!;
    const schools = (status = 200) =>
      http.get("http://api.test/schools", ({ request }) => {
        urls.push(request.url);
        return status === 200
          ? HttpResponse.json(mine.response)
          : HttpResponse.json({ detail: "Invalid token" }, { status });
      });
    const options = () =>
      [
        ...((screen.getByLabelText("School ID") as HTMLInputElement).list
          ?.options ?? []),
      ].map((o) => o.value);

    it("signed out: no request, no suggestions", async () => {
      server.use(schools());
      setup();
      await screen.findByLabelText("School ID");
      expect(options()).toEqual([]);
      expect(urls).toEqual([]);
    });

    it("signed in: suggests your schools by ID and name; picking fills the ID", async () => {
      auth.token = "t";
      server.use(schools());
      setup();
      await waitFor(() =>
        expect(options()).toEqual([
          "K7MP — Focus School Academy",
          "Q2RO — Neighbouring School",
        ]),
      );
      const input = screen.getByLabelText("School ID") as HTMLInputElement;
      // What a browser does when a suggestion is chosen.
      fireEvent.change(input, {
        target: { value: "Q2RO — Neighbouring School" },
      });
      expect(input.value).toBe("Q2RO");
    });

    it("a rejected token leaves the public form working", async () => {
      auth.token = "expired";
      server.use(schools(401), ...ok);
      setup();
      await waitFor(() => expect(urls).toHaveLength(1));
      expect(options()).toEqual([]);
      await userEvent.type(screen.getByLabelText("School ID"), SCHOOL);
      await userEvent.type(screen.getByLabelText("Student ID"), UID);
      await userEvent.click(
        screen.getByRole("button", { name: "Show my surveys" }),
      );
      await settled("link");
    });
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

  it("explains an unreachable server and retries", async () => {
    server.use(http.get("http://api.test/surveys", () => HttpResponse.error()));
    setup(`#school=${SCHOOL}&uid=${UID}`);
    expect((await screen.findByRole("alert")).textContent).toMatch(
      /aren't available right now/,
    );
    server.use(...ok);
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    await settled("link");
  });

  it("manual entry writes the fragment, not the query string", async () => {
    server.use(...ok);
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
