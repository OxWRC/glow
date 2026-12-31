# Dashboard rewrite: SvelteKit → React (Vite SPA)

## Problem

The dashboard (`dashboard/`) is a SvelteKit 5 app. Future dashboard work will
mostly be done with AI assistance, and React is far better-trodden ground for
that than Svelte 5 — more training coverage, fewer rune-reactivity mistakes,
better long-term maintainability by whoever (human or AI) touches it next.

The app is not actually using SvelteKit's SSR: both `src/routes/+layout.ts`
and `src/routes/[locale]/+layout.ts` set `export const ssr = false`. The node
server (`adapter-node`, `node build`) today does exactly three things: a
locale-prefix redirect (`hooks.server.ts`), serving the built client bundle,
and exposing `PUBLIC_*` env vars at request time via `$env/dynamic/public`.
There is no server-rendered data path to preserve, which is what makes this a
mechanical translation rather than an architecture change.

Separately, there's a possible future want: packaging the same dashboard as a
standalone phone app via Capacitor. Capacitor wraps a built static web bundle
(HTML/CSS/JS) in a native WebView shell — it's framework-agnostic, but it
needs a client-rendered SPA build (`output: 'export'`-style static assets),
not a per-request server. That rules out Next.js: this design's earlier draft
leaned on `middleware.ts` and a Server Component injecting request-time env,
both of which require a live server and are unavailable under static export.
A plain SPA has no such conflict and keeps that door open for free.

## Goal

Replace `dashboard/` with a React SPA (Vite + React Router) that is
behavior-identical from the user's perspective, verified by the existing
Playwright smoke test passing against it near-unchanged. Deployment stays one
Docker image per environment (dev/CI/prod), env-configured at container start
rather than baked at build time — same property the current
`$env/dynamic/public` setup gives, achieved without a framework server.

## Non-goals

- **No Capacitor work now.** Choosing a Vite/React SPA keeps native packaging
  viable later at zero extra cost, but nobody's building the Capacitor shell,
  wiring `@capacitor/browser` for OAuth, or handling native storage in this
  pass. Explicitly deferred, not an oversight.
- **No auth model change.** Token/identity stay in `localStorage`/
  `sessionStorage` exactly as `authStore` and the Cognito PKCE callback do it
  today. Moving to httpOnly cookies is a separate, API-touching project.
- **No incremental/strangler migration.** One branch, big-bang, delete
  `dashboard/src` wholesale once the React version passes. Running two
  frameworks/build systems/Storybooks side by side is not worth it for an app
  this size (~3000 lines total).
- **No i18n library adoption.** `lib/i18n` is a small, framework-agnostic
  lookup table (not tied to Svelte) — port it as-is, don't reach for
  `react-i18next` or similar.
- **No SSR/meta-framework of any kind.** Confirmed unneeded given `ssr = false`
  today, and actively in tension with the Capacitor option above.

## Architecture

New Vite + React app, replacing `dashboard/` in place (same repo location,
same `dashboard` service name in compose files).

- **Routing**: React Router (`createBrowserRouter`), mirroring the current
  structure: `/:locale` (main dashboard), `/:locale/admin`, `/:locale/login`,
  `/:locale/auth/callback`, with a shared layout route for the top bar/nav.
- **Locale redirect**: `hooks.server.ts`'s server-side default-locale redirect
  becomes a client-side check in the router's root/index route (redirect to
  `/en/...` on first paint if no locale segment present). A brief flash
  before redirect is an acceptable trade for an internal dashboard tool — no
  server-side hook to replace it with in a static SPA.
- **State**: one `AuthContext` (React Context + `useReducer` or plain
  `useState`) replacing `stores.ts`'s `authStore` plus its three derived
  stores (`isAuthenticated`, `isAdmin`, `currentSchools`) as memoized
  selectors/hooks off the same context. `columnsStore` becomes local
  component state or a second small context, whichever the port turns out to
  need — it's 1 line of state, not worth deciding ahead of the code.
- **API layer**: `lib/api.ts` (590 lines) ports near-verbatim — it's plain
  `fetch` + error handling, nothing Svelte-specific.
- **Charts**: `lib/chartUtils.ts` (788 lines, chart.js config builders) ports
  near-verbatim — same chart.js core underneath. Swap the `svelte-chartjs`
  wrapper component for `react-chartjs-2`.
- **Runtime env** (`PUBLIC_API_BASE`, `PUBLIC_COGNITO_DOMAIN`,
  `PUBLIC_COGNITO_CLIENT_ID`, `PUBLIC_COGNITO_REGION`, `PUBLIC_DEV_AUTH_BYPASS`):
  Vite inlines `import.meta.env.*` at build time, same problem Next.js would
  have had. Fix: build emits static `dist/`; the serving container's
  entrypoint script templates a small `config.json` (or a
  `window.__ENV__ = {...}` script tag, `index.html` sourced) from the same
  `PUBLIC_*` container env vars `compose.yml`/`compose.override.yml`/
  `compose.test.yml`/`activate-stack.sh` already set, at container *start*,
  before the static server starts serving. The app fetches/reads it before
  rendering. No framework involvement, no new dependency, same
  one-image-many-environments property as today.
- **Mocks/tests infra**: `lib/mocks/*` (MSW handlers, `contractExamplesData.ts`,
  `handlersFromExamples.ts`, `generate-examples.mjs`) is framework-agnostic —
  ports free, no changes needed beyond import paths. MSW, Storybook, and
  Vitest all work at least as well on plain Vite as on either meta-framework.

## Deployment changes

- **Serving**: swap the SvelteKit `adapter-node` process for a lightweight
  static server inside the container — nginx (with a `try_files ... /index.html`
  rule for SPA deep-link/refresh support, since `deploy/aws/terraform/networking.tf`
  puts the ALB straight onto this container's target group with no
  CloudFront/static-host layer in front — the container itself must handle
  SPA fallback) or a minimal Node static server (e.g. `sirv-cli`) if staying
  in Node end-to-end is preferred. Either way, `Dockerfile`'s final stage
  changes from `CMD ["node", "build"]` to serving `dist/` plus the
  env-templating entrypoint step described above.
- `.github/workflows/dashboard-check.yml`: replace `svelte-kit sync && svelte-check`
  with `tsc --noEmit`/`eslint`, update the Storybook build step.
- `.storybook/main.ts`: `@storybook/sveltekit` → `@storybook/react-vite`,
  `addon-svelte-csf` dropped. The 2 existing stories (`ChartCard`, `DataTable`)
  get rewritten in CSF3 React format. Chromatic visual baselines reset as a
  result — expected, not a regression to chase.
- `compose.override.yml`'s `.dashboard_node_modules` named volume mount needs
  clearing (`docker volume rm`) when switching, or stale Svelte
  `node_modules` will produce confusing dev-env errors that look like code
  bugs.
- `compose.yml` / `compose.override.yml` / `compose.test.yml`: no changes to
  env var names/values — they still land as container env vars, just
  consumed by the entrypoint templating step instead of `$env/dynamic/public`.

## Auth / Cognito callback

Port `auth/callback/+page.svelte`'s logic verbatim into a route component,
preserving exact ordering: verify `state` against `sessionStorage`'s
`oauth_state` *before* checking the `error` query param (Cognito echoes state
back on both success and error redirects — the current code has a comment
warning about this; don't lose it), then exchange `code` + PKCE `verifier`
for tokens, call `/me`, `authStore.setIdentity` equivalent, redirect.

**Known when we get there (not now):** `PUBLIC_API_BASE` is protocol-relative
(`//api.${DOMAIN_NAME}`), which resolves against the page origin — fine under
`https://`, breaks under Capacitor's `capacitor://localhost` origin. Likewise
the hosted-UI redirect via `window.location.origin` needs `@capacitor/browser`
plus a custom URL scheme on native. Both are Capacitor-migration problems, not
this rewrite's problem — noted so they don't get "discovered" as a surprise
later.

## Testing / acceptance gate

`dashboard/tests/smoke.spec.ts` asserts on `getByRole`/`getByLabel` (headings,
buttons, checkboxes by accessible name) and generically on `canvas` — not on
Svelte-specific DOM/selectors. It should run against the React app with
little to no modification. Treat "smoke spec green against the React app" as
the concrete go/no-go gate for the rewrite, not a vague "looks right."

Additional verification:
- `docker compose build dashboard` boots and serves correctly, including a
  hard refresh on a deep route (`/en/admin`) to confirm SPA fallback works.
- Manual pass through login (dev-bypass and real Cognito hosted-UI redirect),
  running a query as each of admin/WRC/school-scoped roles, and the admin
  user-management screen.
- Storybook stories render for `ChartCard` and `DataTable`.

## Risks / known limitations

- **Chart visual parity.** `chartUtils.ts` is the single largest and most
  intricate file (788 lines). Port it first, and spot-check rendered charts
  against the current Svelte app for a few query shapes before trusting the
  rest of the port.
- **Storybook/Chromatic baseline reset.** Expected side effect of switching
  Storybook frameworks, not a bug to fix.
- **SPA deep-link fallback** depends on the serving container's own config
  (nginx `try_files` or equivalent) since there's no CDN/static-host layer
  doing it — get this right in the Dockerfile, not assumed.
- **`.dashboard_node_modules` volume staleness** during the dev-environment
  switchover (see Deployment changes) — a one-time gotcha, not an ongoing
  risk.
