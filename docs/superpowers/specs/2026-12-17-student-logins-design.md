# Student logins: design

Date: 2026-12-17
Status: approved 2026-12-17

## Intent

Schools give each student a login ID that the student types (or scans) into the ODK questionnaire every year. The same ID year after year is what lets GLOW link a student's answers longitudinally.

WRC must never know which student holds which ID. The only time WRC sees an ID is inside an ODK submission. The school keeps the only copy of the name-to-ID mapping, as a saved PDF and/or a printout.

IDs are random but must never clash, and they carry a check digit so ODK rejects typos at entry time.

## Goals

- A dashboard page where a logged-in school user lists students and generates a printable/saveable sheet of login cards.
- Student IDs and school IDs both carry a check digit enforced by the ODK forms.
- No two students in a school ever receive the same ID, across any number of generation runs.
- Student names and generated IDs never leave the school's browser.
- Clear, honest help text about what the school is responsible for and what happens if logins are lost.

## Non-goals (deferred, per user)

- School ID and form link on each individual card (revisit if students struggle without them).
- Spreadsheet import of student lists.
- Pre-ticking parental consent.
- Any way to look up, re-print or recover previously generated logins. WRC keeps no copy by design.

## Anti-goals

- The server receiving, logging or storing student names or student IDs during generation.
- A separate app, subdomain or Lambda. This lives in the existing per-deployment stack (dashboard + API + Postgres).
- Prefix reuse within a school (it would let two students share an ID).

## Where it lives

Per GLOW deployment, inside the existing stack. No central multi-deployment service. Each deployment already knows its own ODK, and per-deployment config is the right place to vary questionnaires per school later.

- **Dashboard:** new route `/[locale]/generate-student-logins`. The verb is deliberate: the page is for generating logins, not checking them later. Logged-in school users only.
- **Dashboard:** new public route `/[locale]/surveys`, the student landing page that the QR codes open.
- **API:** an endpoint that reserves the next prefix for a school; a public endpoint listing a school's survey links; school ID generation; the `(school, uid)` keying change; and dropping submissions from unknown schools.
- **Postgres metadata DB:** one new table, added through an Alembic migration.

## ID format

Alphabet: `0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ` (36 characters). IDs are uppercase and printed as one unbroken block, with no spaces or dashes.

**Student ID** = `<prefix><body><check>`

- `prefix`: n characters, unique per school. It runs `0`..`Z`, then `00`..`ZZ`, then `000`.., always taking the next unused value for that school. n starts at 1, so the first 36 runs give 6-character IDs and later runs give 7 or more.
- `body`: 4 random characters, drawn with `crypto.getRandomValues` and rejection sampling (no modulo bias). Unique within one generation run: redraw on collision.
- `check`: 1 character, ISO 7064 MOD 37,36 (hybrid system). It catches all single-character substitutions and almost all adjacent transpositions (about 0.1–0.2% slip through, a property of the hybrid system), and the check character is itself in the alphabet.

Lookalike characters (0/O, 1/I/L) stay in the alphabet, because the check digit needs all 36. Legibility comes from the font instead: IDs render in **Atkinson Hyperlegible Mono** (OFL), bundled with the dashboard and not loaded from a CDN. The printout footer shows the full alphabet in that font for reference.

**School ID** = 5 random characters plus 1 MOD 37,36 check character (6 total). The API generates it when a school is created. No two schools ever receive the same ID: generation retries on collision, and the existing unique constraint on `odk_school_id` enforces it. Admins no longer type `odk_school_id`; the CLI and admin page stop accepting it as input. *(Builder's call: the length.)*

### Display in localised pages

The dashboard is localised, and some locales may be right-to-left. Every rendered ID (student, school, the footer alphabet, and ID input fields) is wrapped in `lang="en"` and `dir="ltr"` (`<bdi>` or equivalent for inline text, `dir="ltr"` on inputs). This keeps characters in typing order in every locale, so students don't enter IDs reversed or reordered. Applies to the generate page, the printout and `/[locale]/surveys`, and is covered by tests.

## Server: prefix reservation

New table `student_id_prefixes`:

| column | type | notes |
|---|---|---|
| id | int PK | |
| school_id | FK schools.id | |
| prefix | string | |
| created_at | timestamptz | |
| created_by | FK users.id | |

Unique constraint on `(school_id, prefix)`.

New endpoint (path is the builder's call, e.g. `POST /schools/{school_id}/student-id-prefixes`):

- Requires an authenticated, non-admin user linked to that school (`user_schools`). Anything else gets 403. *(My call.)* Admins are refused even though `grant_admins_all_schools` links them to every school. If WRC staff generated logins for a school, WRC would see the names and IDs, which defeats the intent. In demo mode the School role is used. API keys are refused too: this is for logged-in humans only.
- Computes the next prefix in the sequence (shortest length first, then alphabet order), inserts the row and returns `{prefix, school_odk_id}`. If two reservations race, the unique constraint makes the loser retry the next value server-side.
- Writes an `audit_events` row (user, school, prefix).
- Receives and returns no names or student IDs.

## Browser: generation and printout

### Page

- **Help panel** (`<details>`, open by default), titled "How student logins work". It covers:
  - generate the logins, then save them and/or print them;
  - give them to students, who fill in the questionnaire;
  - next year, give the same login to the same student;
  - WRC keeps no copy and cannot recover lost logins;
  - lost before any student has entered data: just generate new ones;
  - lost after students have entered data: generate new ones, and accept that answers under the old and new logins can't be linked.
- **School:** filled in from the user's linked school, or a pick-list if they have several.
- **Students:** add one at a time, or paste a list (one name per line, blank lines ignored). Any entry can be edited or removed before generating.
- **Generate logins:** reserves a prefix, then builds every ID and QR code locally and shows the printout view.

### Prefix errors (must be clear and transparent)

- If reservation fails, no IDs are shown and the student list is kept intact.
- An `role="alert"` message names the cause in plain words (cannot reach server / you are not linked to this school / server error), offers **Try again**, and shows a short code to quote to support (status and time).
- If a reservation succeeded but the reply was lost, the prefix is spent and the retry gets the next one. This is harmless and needs no special handling.

### Printout

A print stylesheet. Saving as PDF goes through the browser's own Print dialog, so no PDF library is needed. A4, roughly 10 cards per page.

- **Header, every page:** "GLOW Student Logins (School Id: `<school id>`)".
- **Instruction line, every page:** "Students should enter the school id and their own student id at `<surveys link>` (the deployment's `/[locale]/surveys` URL). The school and student ids must be the same each year the survey is completed."
- **Cards:** two columns, dashed border (so they can be cut out). Each card has two columns:
  - left: name; ID (hyperlegible mono font); "Parental consent" with a real empty tick box;
  - right: a QR code that opens the deployment's `/[locale]/surveys#school=<school>&uid=<uid>` page.
- **Footer, every page:** the alphabet `0-9A-Z` in the ID font; the generation date; **PLEASE DO NOT SEND THIS DOCUMENT TO WRC**.

Nothing persists after leaving the page: no localStorage and no server copy. Closing the tab without saving wastes one prefix, which is harmless.

Approved mockup: `.superpowers/brainstorm/21654-1797510552/content/form-v5.html` (local only).

## Student landing page: `/[locale]/surveys`

Public: no login. Students reach it from a QR code, or type the URL and enter both IDs.

- Reads `school` and `uid` from the URL **fragment** (`#school=…&uid=…`), never the query string, so the IDs aren't sent to the dashboard host or written to its access logs. *(My call.)*
- If either ID is missing, or fails the check-character test in the browser (same MOD 37,36 code as generation), it shows a form to enter or correct them, with errors tied to each field.
- Calls a public API endpoint with the **school ID only** (e.g. `GET /schools/{odk_school_id}/surveys`). The API returns the list of questionnaires that school should fill in: a title and a base Enketo public URL for each. The browser appends the `uid`/`school` prefill parameters itself, so the student ID never reaches the GLOW API.
- An unknown school ID gets a plain "We don't recognise this school ID; check it with your teacher" message.
- **Which forms count as "relevant":** for now, a per-deployment ordered list of form IDs in config. The API resolves each one to its Enketo public link through ODK Central, using the credentials it already holds. Per-school routing (different forms or versions per school) is future work, and this endpoint is where it will go. *(Config shape, and caching of the resolved links, are the builder's call.)*
- **Non-goal:** showing which surveys a student has already completed. That would need the API to look up a student ID.

## Schools: created by admins, unknown schools dropped

- Admins create schools up front, through the CLI or the admin page. The API generates `odk_school_id` (above). `glow-api schools sync`, glow-init seeding and `seed_demo` stop creating schools from submission data.
- At both ingest points, submissions whose (uppercased) `school` matches no school are **dropped** from the analytic data and the counts.
- Dropped submissions are tallied by purported school ID. Admins see the total count and each purported ID with its count in a section of the admin page. A new admin-only endpoint backs it. School IDs aren't personal data, but student IDs are never shown.
- **Existing data is reset**, not migrated: beta and demo schools and submissions are wiped and re-seeded with generated, valid IDs. The deploy notes must say so.

## ODK form changes

- `uid` and `school` become required, with a constraint that validates the MOD 37,36 check character after folding case (`translate` lower to upper). Length is 6 or more for `uid` and exactly 6 for `school`.
- XPath 1.0 has no loops. The check is unrolled over a fixed maximum length (builder's call, at least 9 characters), mapping each character to a number with `string-length(substring-before(alphabet, c))`.
- **This is the riskiest piece.** The first task of the plan is a spike proving the constraint works in both Enketo (web) and ODK Collect before anything depends on it.
- Applies to every form under `odk-forms/` that has `uid`/`school`.

## API: key students on (school, uid)

The API currently treats `uid` as globally unique (`nunique` on `uid`, wave joins on `uid` + `period_id`). Prefixes are per school, so two schools can issue the same ID.

The fix: at the two points where submissions enter the API (the main data load and the live-counts store in `counts_store.py`), uppercase `uid` and `school`, then rewrite `uid` as `"<school>:<uid>"`. Everything downstream (counts, suppression, wave joins, pseudonymised export) keeps keying on `uid` unchanged. Export pseudonyms change as a result, which is acceptable in beta.

Uppercasing on ingest (my call) stops case variants of the same typed ID splitting one student, both here and in school scoping (`df["school"] == school.odk_school_id`).

## Ingest validation

*(My call.)* The API does not check the check character at ingest. The ODK constraint is the gate. Submissions from old form versions or legacy data are accepted as they are: uppercased and namespaced, never dropped. Counts stay honest about what was submitted.

## Known exposure

The landing page keeps IDs in the URL fragment, so the dashboard host never receives them. The Enketo links do carry them in the query string, so they appear in the ODK nginx/Caddy access logs before the student submits. This is judged equivalent to "entered in ODK", since the same server receives the submission, but it is recorded here so it is a conscious choice.

## Project constraints (from AGENTS.md)

- TDD: tests written and seen failing first. Regression test before any bug fix.
- SemVer beta rules: new API surface means a patch bump; breaking changes mean a minor bump. Removing admin-typed `odk_school_id` and the export pseudonym change are breaking, so this is a minor bump.
- Dashboard: every string goes through i18n (printout included); `/[locale]/` routes; semantic HTML and native elements (`<details>`, `<dialog>`); no gradients; animations gated on reduced motion.
- Storybook stories with interaction tests for new components. MSW handlers must exactly match the new prefix endpoint.
- Tests use accessible selectors only.
- Update glow-dummies, the demo seed, `api/tests/mock_odk.py` and fixtures so generated data uses valid checked IDs.
- Ruff-formatted. `npx tsc`, `npm run test` and `npm run build` are clean.

## Left to the builder

Endpoint path and response shape details, school ID length, maximum unrolled length in the XPath check, card count per page, QR library (prefer a small existing one), exact help-text wording (it must cover every point above), component structure.

## Addendum (2026-12-17, after final review)

Decisions taken by the product owner after the first build:

- **School IDs are 4 characters: 3 random + 1 check.** Student IDs are at least 6, so the two can never be confused (a swapped field fails ODK's length check rather than landing as an unknown school). 46,656 possible school IDs is ample.
- **Prefixes are capped** so a student ID never exceeds the ODK maximum of 9 characters (prefix at most 4). Reserving past the cap fails cleanly.
- **`/surveys` lists every configured survey**, always. A survey whose link can't be produced right now shows "This link is currently unavailable" with a retry, instead of being hidden or failing the whole page.
- **Links load per survey, asynchronously.** The survey list comes back immediately (form IDs and best-known titles, no ODK call). The page then asks the API for each survey's link separately, so a slow or not-yet-ready form doesn't hold up the others. Successful links are cached; failures are cached briefly so a broken form isn't re-queried on every view.
- *(My call, keeps the API's ODK account at Project Viewer.)* glowctl creates the "GLOW students" public link tokens with the admin account at form sync, without waiting for Enketo, and records `{title, token}` per form. The API assembles each URL on demand from the form's `enketoId` (readable by a Viewer). Install no longer polls Enketo.
- The link endpoint also takes the school ID and refuses unknown schools, so links are no easier to obtain than before.
- Demo seeding creates only the planned demo schools; submissions with any other school code are dropped like any unknown school.
