# Dashboard React Rewrite Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the SvelteKit dashboard at `dashboard/` with a behavior-identical Vite + React SPA, verified by the existing Playwright smoke test passing against it.

**Architecture:** Big-bang rewrite in place. New Vite/React/TypeScript/Tailwind toolchain; `lib/api.ts`, `lib/chartUtils.ts`, `lib/csvUtils.ts`, `lib/i18n`, and `lib/mocks/*` port near-verbatim (framework-agnostic logic); Svelte stores/components/pages get 1:1 React equivalents (Context instead of stores, function components instead of `.svelte` files, React Router instead of file-based routing). Runtime env config moves from SvelteKit's `$env/dynamic/public` to a container-entrypoint script templating a static `config.json`, read by the app before render.

**Tech Stack:** Vite, React 18, TypeScript, React Router, Tailwind CSS (existing config/`app.css` ported verbatim), chart.js + react-chartjs-2, MSW, Storybook (`@storybook/react-vite`), Vitest, Playwright (existing `tests/smoke.spec.ts`), nginx (serving container).

**Spec:** `docs/superpowers/specs/2026-09-15-dashboard-react-rewrite-design.md`

## Global Constraints

- No Capacitor/Ionic work this pass — plain React SPA only, DaisyUI not used.
- No auth-model change — token/identity stay in `localStorage`/`sessionStorage` exactly as today (see Task 8).
- Big-bang: delete the old `dashboard/src` (Svelte) tree and Svelte-specific config wholesale once the new app passes the smoke test (Task 19). No incremental/strangler period.
- Port `dashboard/src/app.css` verbatim (Tailwind + the existing `.btn`/`.card`/`.badge`/`.input` component classes) — no new CSS framework.
- No i18n library — port `lib/i18n` as-is (still returns `"en"` for everything; not this rewrite's job to simplify).
- Preserve exact ordering/behavior of: the OAuth callback's state-before-error check (Task 12), the Cognito hosted-UI logout SSO-cookie-busting redirect (Task 11), suppressed-cell chart/CSV handling (Task 6).
- Two deliberate deviations from "faithful port," both approved/justified, not to be re-litigated mid-implementation:
  1. **Self-delete guard fix** (Task 15): compare against the real authenticated identity's `id`, not the dead `AuthState.user` field. User-approved.
  2. **Drop confirmed-dead code**: `AuthState.user`/`authStore.login()` (nothing in real app routes calls `.login()` — only Storybook mocks did, and those get rewritten to call `setIdentity` like the real app does — Task 8), `columnsStore` (declared, never imported anywhere — Task 8), and `api.ts`'s `createSchool`/`updateSchool`/`deleteSchool` (unused, and their URL paths have a doubled-slash bug — Task 5).
- ESLint gets real TypeScript/React linting (`typescript-eslint` + `eslint-plugin-react-hooks` recommended configs) in Task 1, rather than porting forward the current `eslint.config.js`'s accidental blind spot (it currently ignores all `.svelte`/`.ts` files, so nothing is actually linted today except plain `.js`). This directly serves the rewrite's purpose (AI-assisted maintainability) and is dev-tooling only — no app behavior change.

---

### Task 1: Scaffold Vite + React + TypeScript + Tailwind toolchain

**Files:**
- Create: `dashboard/package.json` (new — replaces the SvelteKit one)
- Create: `dashboard/vite.config.ts`
- Create: `dashboard/tsconfig.json`, `dashboard/tsconfig.node.json`
- Create: `dashboard/index.html`
- Create: `dashboard/src/main.tsx`
- Create: `dashboard/src/App.tsx` (placeholder root component for now)
- Create: `dashboard/tailwind.config.js` (adapted from existing)
- Modify: `dashboard/postcss.config.js` (no changes needed, confirm it still applies)
- Create: `dashboard/eslint.config.js`
- Delete: nothing yet — old `dashboard/src` stays in place until Task 19; the new files above live alongside it for now (`package.json`/`vite.config.ts`/etc. are shared filenames, so this task **replaces** those specific files immediately, accepting that `npm run dev`/`build` for the old SvelteKit app stops working from this task onward — that's expected, the rewrite has started).

**Interfaces:**
- Produces: a working `npm run dev` (Vite dev server on port 3000, proxying `/api` → `http://api:8000`), `npm run build` (outputs `dashboard/dist/`), `npm run test` (Vitest), `npm run lint` (ESLint), `npm run check` (`tsc --noEmit`).

- [x] **Step 1: Read existing config for reference**

Read `dashboard/package.json`, `dashboard/vite.config.ts` (old), `dashboard/svelte.config.js`, `dashboard/tailwind.config.js` (old), `dashboard/tsconfig.json` (old), `dashboard/playwright.config.ts` — note the existing dev dependencies' versions (Storybook `^10.4.0`, Playwright `^1.60.0`, `msw ^2.14.6`, `tailwindcss ^3.4.17`, `typescript ^5.7.3`, `vite ^6.4.2`, `vitest ^4.1.6`) so equivalent versions are used for the React toolchain.

- [x] **Step 2: Write `dashboard/package.json`**

```json
{
  "name": "glow-dashboard",
  "version": "0.1.0",
  "private": true,
  "type": "module",
  "scripts": {
    "dev": "vite",
    "build": "vite build",
    "preview": "vite preview",
    "test": "vitest --run",
    "check": "tsc --noEmit",
    "lint": "prettier --check . && eslint .",
    "format": "prettier --write .",
    "storybook": "storybook dev -p 6006",
    "build-storybook": "storybook build",
    "generate:examples": "node scripts/generate-examples.mjs",
    "test:e2e": "playwright test"
  },
  "dependencies": {
    "react": "^18.3.1",
    "react-dom": "^18.3.1",
    "react-router-dom": "^6.28.0",
    "chart.js": "^4.4.7",
    "react-chartjs-2": "^5.2.0"
  },
  "devDependencies": {
    "@playwright/test": "^1.60.0",
    "@storybook/addon-a11y": "^10.4.0",
    "@storybook/addon-docs": "^10.4.0",
    "@storybook/addon-vitest": "^10.4.0",
    "@storybook/react-vite": "^10.4.0",
    "@testing-library/react": "^16.0.1",
    "@types/react": "^18.3.12",
    "@types/react-dom": "^18.3.1",
    "@vitejs/plugin-react": "^4.3.4",
    "@vitest/browser-playwright": "^4.1.6",
    "@vitest/coverage-v8": "^4.1.6",
    "autoprefixer": "^10.4.20",
    "eslint": "^9.18.0",
    "eslint-config-prettier": "^10.0.1",
    "eslint-plugin-react-hooks": "^5.1.0",
    "eslint-plugin-react-refresh": "^0.4.16",
    "eslint-plugin-storybook": "^10.4.0",
    "globals": "^15.14.0",
    "msw": "^2.14.6",
    "msw-storybook-addon": "^2.0.7",
    "playwright": "^1.60.0",
    "postcss": "^8.5.2",
    "prettier": "^3.4.2",
    "storybook": "^10.4.0",
    "tailwindcss": "^3.4.17",
    "typescript": "^5.7.3",
    "typescript-eslint": "^8.19.0",
    "vite": "^6.4.2",
    "vitest": "^4.1.6"
  },
  "msw": {
    "workerDirectory": ["public"]
  }
}
```

- [x] **Step 3: Write `dashboard/index.html`**

```html
<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>Glow Dashboard</title>
  </head>
  <body>
    <div id="root"></div>
    <script type="module" src="/src/main.tsx"></script>
  </body>
</html>
```

- [x] **Step 4: Write `dashboard/vite.config.ts`**

```ts
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  server: {
    port: 3000,
    proxy: {
      "/api": {
        target: "http://api:8000",
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/api/, ""),
      },
    },
  },
});
```

(Storybook's own Vitest project wiring is added in Task 17 alongside the Storybook config, not here — keep this file minimal until then.)

- [x] **Step 5: Write `dashboard/tsconfig.json`**

```json
{
  "compilerOptions": {
    "target": "ES2022",
    "useDefineForClassFields": true,
    "lib": ["ES2022", "DOM", "DOM.Iterable"],
    "module": "ESNext",
    "skipLibCheck": true,
    "moduleResolution": "bundler",
    "allowImportingTsExtensions": true,
    "resolveJsonModule": true,
    "isolatedModules": true,
    "noEmit": true,
    "jsx": "react-jsx",
    "strict": true,
    "noUnusedLocals": true,
    "noUnusedParameters": true,
    "noFallthroughCasesInSwitch": true
  },
  "include": ["src"],
  "exclude": ["**/*.stories.tsx"],
  "references": [{ "path": "./tsconfig.node.json" }]
}
```

```json
// dashboard/tsconfig.node.json
{
  "compilerOptions": {
    "composite": true,
    "skipLibCheck": true,
    "module": "ESNext",
    "moduleResolution": "bundler",
    "allowSyntheticDefaultImports": true
  },
  "include": ["vite.config.ts", "playwright.config.ts"]
}
```

- [x] **Step 6: Write `dashboard/tailwind.config.js`**

Read the existing `dashboard/tailwind.config.js` first and carry forward its `theme.extend.colors` (`brand`, `brand-teal`, `brand-orange`) unchanged. Only the `content` globs change:

```js
/** @type {import('tailwindcss').Config} */
export default {
  content: ["./index.html", "./src/**/*.{js,ts,jsx,tsx}"],
  theme: {
    extend: {
      // ... carry forward brand/brand-teal/brand-orange from the existing config verbatim
    },
  },
  plugins: [],
};
```

- [x] **Step 7: Write `dashboard/eslint.config.js`**

```js
import js from "@eslint/js";
import tseslint from "typescript-eslint";
import reactHooks from "eslint-plugin-react-hooks";
import reactRefresh from "eslint-plugin-react-refresh";
import storybook from "eslint-plugin-storybook";
import globals from "globals";

export default tseslint.config(
  { ignores: ["dist", "storybook-static", ".storybook-cache"] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ["**/*.{ts,tsx}"],
    languageOptions: {
      ecmaVersion: 2022,
      globals: globals.browser,
    },
    plugins: {
      "react-hooks": reactHooks,
      "react-refresh": reactRefresh,
    },
    rules: {
      ...reactHooks.configs.recommended.rules,
      "react-refresh/only-export-components": [
        "warn",
        { allowConstantExport: true },
      ],
    },
  },
  ...storybook.configs["flat/recommended"],
);
```

- [x] **Step 8: Write placeholder `dashboard/src/main.tsx` and `dashboard/src/App.tsx`**

```tsx
// src/main.tsx
import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
```

```tsx
// src/App.tsx
export default function App() {
  return <div>Dashboard scaffold OK</div>;
}
```

- [x] **Step 9: Install and verify the toolchain**

Run: `cd dashboard && rm -rf node_modules package-lock.json && npm install`
Then: `npm run build` — expected: succeeds, produces `dashboard/dist/index.html`.
Then: `npm run check` — expected: no type errors.
Then: `npm run lint` — expected: no errors (may show 0 files linted for `.tsx` until later tasks add real ones — that's fine, confirms the config loads without crashing).

- [x] **Step 10: Commit**

```bash
git add dashboard/package.json dashboard/package-lock.json dashboard/vite.config.ts dashboard/tsconfig.json dashboard/tsconfig.node.json dashboard/index.html dashboard/tailwind.config.js dashboard/eslint.config.js dashboard/src/main.tsx dashboard/src/App.tsx
git commit -m "chore(dashboard): scaffold Vite+React+TS toolchain"
```

---

### Task 2: Runtime env config (`window.__ENV__` reader)

**Files:**
- Create: `dashboard/src/runtimeConfig.ts`
- Test: `dashboard/src/runtimeConfig.test.ts`

**Interfaces:**
- Produces: `getRuntimeConfig(): RuntimeConfig` where
  ```ts
  interface RuntimeConfig {
    apiBase: string;
    cognitoDomain: string;
    cognitoClientId: string;
    devAuthBypass: boolean;
  }
  ```
  Later tasks (`api.ts` in Task 5, `LoginPage`/`AuthCallbackPage` in Tasks 12/13) call this instead of reading `import.meta.env`/`env.PUBLIC_*` directly.

This replaces SvelteKit's `$env/dynamic/public`. In production, `index.html` (or a small script it loads) sets `window.__ENV__` from container-templated JSON before this module runs — that templating is wired in Task 18. For local `npm run dev` (no container, no templated script), fall back to Vite's own `import.meta.env.VITE_*` vars so development still works without Docker.

- [x] **Step 1: Write the failing test**

```ts
// src/runtimeConfig.test.ts
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { getRuntimeConfig } from "./runtimeConfig";

describe("getRuntimeConfig", () => {
  afterEach(() => {
    delete (window as any).__ENV__;
  });

  it("reads values from window.__ENV__ when present", () => {
    (window as any).__ENV__ = {
      PUBLIC_API_BASE: "https://api.example.com",
      PUBLIC_COGNITO_DOMAIN: "example.auth.us-east-1.amazoncognito.com",
      PUBLIC_COGNITO_CLIENT_ID: "client123",
      PUBLIC_DEV_AUTH_BYPASS: "false",
    };
    expect(getRuntimeConfig()).toEqual({
      apiBase: "https://api.example.com",
      cognitoDomain: "example.auth.us-east-1.amazoncognito.com",
      cognitoClientId: "client123",
      devAuthBypass: false,
    });
  });

  it("defaults apiBase to /api and devAuthBypass to false when window.__ENV__ is absent", () => {
    const config = getRuntimeConfig();
    expect(config.apiBase).toBe("/api");
    expect(config.devAuthBypass).toBe(false);
  });
});
```

- [x] **Step 2: Run test to verify it fails**

Run: `npx vitest run src/runtimeConfig.test.ts`
Expected: FAIL — `runtimeConfig.ts` does not exist yet.

- [x] **Step 3: Write `dashboard/src/runtimeConfig.ts`**

```ts
export interface RuntimeConfig {
  apiBase: string;
  cognitoDomain: string;
  cognitoClientId: string;
  devAuthBypass: boolean;
}

declare global {
  interface Window {
    __ENV__?: Record<string, string>;
  }
}

export function getRuntimeConfig(): RuntimeConfig {
  const injected = window.__ENV__ ?? {};
  return {
    apiBase:
      injected.PUBLIC_API_BASE ?? import.meta.env.VITE_PUBLIC_API_BASE ?? "/api",
    cognitoDomain:
      injected.PUBLIC_COGNITO_DOMAIN ??
      import.meta.env.VITE_PUBLIC_COGNITO_DOMAIN ??
      "",
    cognitoClientId:
      injected.PUBLIC_COGNITO_CLIENT_ID ??
      import.meta.env.VITE_PUBLIC_COGNITO_CLIENT_ID ??
      "",
    devAuthBypass:
      (injected.PUBLIC_DEV_AUTH_BYPASS ??
        import.meta.env.VITE_PUBLIC_DEV_AUTH_BYPASS ??
        "false") === "true",
  };
}
```

- [x] **Step 4: Run test to verify it passes**

Run: `npx vitest run src/runtimeConfig.test.ts`
Expected: PASS (2 tests)

- [x] **Step 5: Commit**

```bash
git add dashboard/src/runtimeConfig.ts dashboard/src/runtimeConfig.test.ts
git commit -m "feat(dashboard): add runtime env config reader"
```

---

### Task 3: Port `lib/csvUtils.ts`

**Files:**
- Create: `dashboard/src/lib/csvUtils.ts`
- Reference: `dashboard/src/lib/csvUtils.ts` on the **old** Svelte tree (46 lines) — read it in full before writing; do not guess at its contents.

**Interfaces:**
- Produces: `parseCSV(csv: string): { headers: string[]; rows: (string | number)[][] }`, `csvToObjects(csv: string): Record<string, string | number>[]`, `downloadCSV(filename: string, csv: string): void` — same three exports, same signatures, same behavior (naive comma/newline split, no quote-escaping, numeric-looking cells auto-coerced to `number`, `Blob` + synthetic `<a download>` click for the download).

This file is pure TypeScript with zero Svelte dependency — port verbatim, no logic changes.

- [x] **Step 1: Read the old file**

Read `dashboard/src/lib/csvUtils.ts` (the pre-rewrite Svelte-tree copy — since Task 1 already overwrote `package.json`/`vite.config.ts`/etc., but the old `src/lib/` tree is untouched until Task 19, this file is still there to read).

- [x] **Step 2: Write `dashboard/src/lib/csvUtils.ts`**

Copy the three functions exactly as read. No import changes needed (this file has no imports).

- [x] **Step 3: Verify**

Run: `npx tsc --noEmit` — expected: no errors referencing this file.

- [x] **Step 4: Commit**

```bash
git add dashboard/src/lib/csvUtils.ts
git commit -m "feat(dashboard): port csvUtils"
```

---

### Task 4: Port contract-examples mocks (`contractExamples.ts`, `mocks/*`, `generate-examples.mjs`)

**Files:**
- Create: `dashboard/src/lib/contractExamples.ts`
- Create: `dashboard/src/lib/mocks/contractExamplesData.ts` (generated, not hand-written)
- Create: `dashboard/src/lib/mocks/handlersFromExamples.ts`
- Create: `dashboard/src/lib/mocks/storyHelpers.ts`
- Create: `dashboard/src/lib/mocks/contractExamples.test.ts`
- Create: `dashboard/scripts/generate-examples.mjs`
- Delete: nothing yet (old tree untouched until Task 19); **do not port** `dashboard/src/lib/mocks/handlers.ts` — confirmed-dead deprecation shim (see Global Constraints), but first verify nothing imports it (Step 1).

**Interfaces:**
- Produces: `getExample(id: string)`, `getAllExamples()` (from `contractExamples.ts` — read the old file to get its exact exports, it wasn't in the earlier catalog and must be read directly), `createHandlersFromExamples(config?: ApiResponseConfig): RequestHandler[]`, `handlers` (default instantiation), `behaviorHandlers.loading`/`.malformedJson`, `withApiResponses(config)`, `withLoadingState()`, `withMalformedJson()`.

All of this is framework-agnostic (confirmed in research) — port verbatim except import paths and the two path constants in `generate-examples.mjs`.

- [x] **Step 1: Confirm `handlers.ts` has no real consumers**

Run: `rtk proxy grep -rn "from ['\"].*mocks/handlers['\"]" dashboard/src` (old tree) — for each hit, check whether it imports `mockUser`/`mockSchools`/`mockAdminUser` etc. Any such re-export needs its import source changed to `contractExamples.ts`/`handlersFromExamples.ts` directly in the file that uses it (this will matter in Task 16 when `DashboardExamples.stories.tsx` is ported). Note findings for Task 16; do not port `handlers.ts` itself.

- [x] **Step 2: Read and port `contractExamples.ts`**

Read `dashboard/src/lib/contractExamples.ts` (old tree) in full — get its exact exports and logic (a thin lookup wrapper around `contractExamplesData`, per the earlier research). Port verbatim into `dashboard/src/lib/contractExamples.ts`.

- [x] **Step 3: Port `generate-examples.mjs` and run it**

Read `dashboard/scripts/generate-examples.mjs` (old tree). Port it to `dashboard/scripts/generate-examples.mjs`, updating only `OUTPUT_FILE` if the new path (`dashboard/src/lib/mocks/contractExamplesData.ts`) differs from the old one — it shouldn't, since the directory layout is unchanged for `lib/mocks/`.

Run: `node dashboard/scripts/generate-examples.mjs` — expected: writes `dashboard/src/lib/mocks/contractExamplesData.ts`.

- [x] **Step 4: Port `handlersFromExamples.ts` and `storyHelpers.ts`**

Read both from the old tree, port verbatim (they're framework-agnostic per research — only import paths might need adjusting, and shouldn't since the relative structure is the same).

- [x] **Step 5: Port `contractExamples.test.ts` and run it**

Read the old test file, port verbatim into `dashboard/src/lib/mocks/contractExamples.test.ts`.

Run: `npx vitest run src/lib/mocks/contractExamples.test.ts`
Expected: PASS (this is a pre-existing test being ported, not new — it should pass immediately once `contractExamples.ts`/`contractExamplesData.ts` exist correctly).

- [x] **Step 6: Commit**

```bash
git add dashboard/src/lib/contractExamples.ts dashboard/src/lib/mocks/ dashboard/scripts/generate-examples.mjs
git commit -m "feat(dashboard): port contract-examples mocks and generator script"
```

---

### Task 5: Port `lib/api.ts`

**Files:**
- Create: `dashboard/src/lib/api.ts`
- Reference: `dashboard/src/lib/api.ts` (old tree, 590 lines) — read in full.

**Interfaces:**
- Produces (exact names/signatures from the earlier research pass — copy these, don't re-derive): `ApiError`, `Token`, `QueryFilter`, `QueryOptionItem`, `VariableMetadata`, `QueryOptions`, `User`, `UserCreate`, `UserUpdate`, `devLogin(role, schoolId?)`, `CognitoTokens`, `exchangeCodeForToken(code, redirectUri, codeVerifier)`, `getMe(token)`, `SchoolSummary`, `MeAnonymous`, `MeAuthenticated`, `MeResponse`, `me(token?)`, `DimensionDefinition`, `VariableDefinition`, `DimensionsResponse`, `getDimensions({school_id?, token?})`, `HealthResponse`, `checkHealth()`, `listUsers(token)`, `createUser(token, UserCreate)`, `updateUser(token, id, UserUpdate)`, `deleteUser(token, id)`, `School`, `listSchools(token)`, `QueryRequest`, `QueryResultForWave`, `QueryResult`, `QueryResponse`, `query(token, QueryRequest)`, `CanonicalQuery`, `PeriodSliceCell`, `PeriodSlice`, `VariableSlice`, `NewQueryResponse`, `QueryParams`, `queryPeriodBased(params)`.
- **Do not port**: `createSchool`, `updateSchool`, `deleteSchool` (dead code, doubled-slash bug, no callers — see Global Constraints).
- Consumes: `getRuntimeConfig()` from Task 2, in place of the old `env.PUBLIC_*` reads.

- [x] **Step 1: Read the old file in full**

Read `dashboard/src/lib/api.ts` (old tree) end to end — all 590 lines. This is required; do not port from the earlier research summary alone, it omits exact implementation bodies for `apiFetch`, `getFriendlyErrorMessage`, and every function body.

- [x] **Step 2: Write `dashboard/src/lib/api.ts`**

Port the entire file verbatim, with exactly these changes:
1. Replace the top-of-file env reads:
   ```ts
   // old:
   import { env } from "$env/dynamic/public";
   const API_BASE = env.PUBLIC_API_BASE ?? "/api";
   export const COGNITO_DOMAIN = env.PUBLIC_COGNITO_DOMAIN ?? "";
   export const COGNITO_CLIENT_ID = env.PUBLIC_COGNITO_CLIENT_ID ?? "";
   export const DEV_AUTH_BYPASS = env.PUBLIC_DEV_AUTH_BYPASS === "true";
   ```
   ```ts
   // new:
   import { getRuntimeConfig } from "../runtimeConfig";
   const config = getRuntimeConfig();
   const API_BASE = config.apiBase;
   export const COGNITO_DOMAIN = config.cognitoDomain;
   export const COGNITO_CLIENT_ID = config.cognitoClientId;
   export const DEV_AUTH_BYPASS = config.devAuthBypass;
   ```
2. Omit `createSchool`/`updateSchool`/`deleteSchool` entirely (per Global Constraints — confirm via grep in Step 3 below that nothing needs them).
3. Everything else — every type, every function body, every error-handling branch, the Cognito token-exchange logic (including the comment about needing to send `id_token` not `access_token`) — copied character-for-character. No behavior changes.

- [x] **Step 3: Confirm the dropped functions truly have no callers**

Run: `rtk proxy grep -rn "createSchool\|updateSchool\|deleteSchool" dashboard/src` (old tree, excluding `api.ts` itself) — expected: no hits. If any hit turns up, stop and re-include the function (don't drop something that's actually used).

- [x] **Step 4: Verify**

Run: `npx tsc --noEmit` — expected: no errors.
Run: `npx vitest run` — expected: existing ported tests (Task 4's `contractExamples.test.ts`) still pass.

- [x] **Step 5: Commit**

```bash
git add dashboard/src/lib/api.ts
git commit -m "feat(dashboard): port api client, drop dead school-CRUD functions"
```

---

### Task 6: Port `lib/chartUtils.ts`

**Files:**
- Create: `dashboard/src/lib/chartUtils.ts`
- Reference: `dashboard/src/lib/chartUtils.ts` (old tree, 788 lines) — read in full.

**Interfaces:**
- Produces (exact names from research): `PALETTE`, `GREY`, `ChartDataset`, `ChartJsData`, `ChartOutput`, `ChartLabelOptions`, `frequencyToChartData`, `frequencyToLineData`, `meansToChartData`, `queryToChartData`, `queryToWaveChart`, `newQueryToChartData`, `newQueryToCSV`, `newQueryToCSVWithLabels`.
- Consumes: types from `./api` (Task 5) and `./csvUtils` (Task 3) — same imports as before, paths unchanged since directory layout is the same.

This file has zero framework dependency (confirmed) — port verbatim, no logic changes, including the known "take first cell" simplification in `newQueryToChartData` for multi-dimension periods (leave the comment in place, don't silently fix it) and the suppressed-cell-renders-as-`null` behavior.

- [x] **Step 1: Read the old file in full**

Read `dashboard/src/lib/chartUtils.ts` (old tree) end to end — all 788 lines. Required in full; the earlier research pass listed exports and flagged non-obvious logic but did not reproduce every line.

- [x] **Step 2: Write `dashboard/src/lib/chartUtils.ts`**

Copy verbatim. No changes at all — this file doesn't touch `env`/Svelte in any way.

- [x] **Step 3: Verify**

Run: `npx tsc --noEmit` — expected: no errors.

- [x] **Step 4: Commit**

```bash
git add dashboard/src/lib/chartUtils.ts
git commit -m "feat(dashboard): port chart config builders"
```

---

### Task 7: Port `lib/i18n`

**Files:**
- Create: `dashboard/src/lib/i18n/en.ts`
- Create: `dashboard/src/lib/i18n/index.ts`
- Reference: `dashboard/src/lib/i18n/index.ts` and `en.ts` (old tree) — read in full.

**Interfaces:**
- Produces: `type Locale`, `availableLocales: Locale[]`, `createI18n(activeLocale: Locale): { locale, t(key, params?), columnLabel(col), columnText(csv), chartFormatters: {...} }`, `useLocale(): [Locale, (l: Locale) => void]` (**new** — replaces the Svelte `locale` writable store and `initializeLocale()`/`setLocale()` free functions with a single hook, since there's exactly one place, the root layout, that needs to read/initialize it).

- [x] **Step 1: Read the old files in full**

Read `dashboard/src/lib/i18n/en.ts` and `dashboard/src/lib/i18n/index.ts` (old tree) in full, including the `buildBeeWellColumnLabels(beWellQuestionGroups)` generator and the `formatColumnLabel` branching logic (the 4-way branch: `__`-namespaced columns, direct dictionary hit, `baseline_`/`comparison`/`change_` phase prefix, fallback humanize).

- [x] **Step 2: Write `dashboard/src/lib/i18n/en.ts`**

Port verbatim — pure data + a pure builder function, zero Svelte dependency.

- [x] **Step 3: Write `dashboard/src/lib/i18n/index.ts`**

Port `Locale`, `availableLocales`, `createI18n`, `formatColumnLabel`, and all the `t`/`columnLabel`/`columnText`/`chartFormatters` logic verbatim. Replace the Svelte-store-based locale management with a hook:

```ts
import { useState, useCallback } from "react";

const LOCALE_STORAGE_KEY = "glow-dashboard-locale";

function resolveLocale(_value: string | null): Locale {
  return "en"; // unchanged from the old resolveLocale — always resolves to "en" today
}

export function useLocale(): [Locale, (value: string) => void] {
  const [locale, setLocaleState] = useState<Locale>(() => {
    const stored =
      typeof localStorage !== "undefined"
        ? localStorage.getItem(LOCALE_STORAGE_KEY)
        : null;
    return resolveLocale(stored ?? navigator.language);
  });

  const setLocale = useCallback((value: string) => {
    const resolved = resolveLocale(value);
    setLocaleState(resolved);
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(LOCALE_STORAGE_KEY, resolved);
    }
  }, []);

  return [locale, setLocale];
}
```

Drop the old `initializeLocale()`/module-level `locale` writable/`setLocale()` free function — `useLocale()` (called once in `Layout.tsx`, Task 11) replaces all three. Every other route/component that needs translations calls `createI18n(locale)` with the `locale` value passed down as a prop from `Layout`, matching how `data.locale` already flows down via SvelteKit's route params today — no new context needed for this alone since it's one value from one place.

- [x] **Step 4: Verify**

Run: `npx tsc --noEmit` — expected: no errors (will show unused-export warnings until Tasks 9-15 consume these — acceptable at this stage, `noUnusedLocals` only flags unused *locals*, not unused exports).

- [x] **Step 5: Commit**

```bash
git add dashboard/src/lib/i18n/
git commit -m "feat(dashboard): port i18n lookup/formatting logic"
```

---

### Task 8: `AuthContext` (replaces `stores.ts`)

**Files:**
- Create: `dashboard/src/auth/AuthContext.tsx`
- Test: `dashboard/src/auth/AuthContext.test.tsx`
- Reference: `dashboard/src/lib/stores.ts` (old tree, 78 lines) — read in full for the exact `localStorage` persistence shape, even though the API changes (see below).

**Interfaces:**
- Produces:
  ```ts
  interface AuthContextValue {
    token: string | null;
    identity: MeResponse | null;
    setIdentity(identity: MeResponse, token?: string): void;
    logout(): void;
  }
  function AuthProvider({ children }: { children: React.ReactNode }): JSX.Element;
  function useAuth(): AuthContextValue;
  function useIsAuthenticated(): boolean;
  function useIsAdmin(): boolean;
  function useCurrentSchools(): SchoolSummary[];
  ```
- Consumes: `MeResponse`, `SchoolSummary` types from `./lib/api` (Task 5).
- **Dropped vs. the old store** (see Global Constraints): `AuthState.user`/`.login()` (dead — nothing in real app flow calls `.login()`; every real login path calls `setIdentity`), `columnsStore` (confirmed unused anywhere in the app).

- [x] **Step 1: Read the old file**

Read `dashboard/src/lib/stores.ts` (old tree) in full — confirm the exact `localStorage` key (`"auth"`) and JSON shape persisted, and the malformed-JSON recovery behavior (catches parse errors, clears the key, starts fresh).

- [x] **Step 2: Write the failing test**

```tsx
// src/auth/AuthContext.test.tsx
import { describe, it, expect, beforeEach } from "vitest";
import { renderHook, act } from "@testing-library/react";
import { AuthProvider, useAuth, useIsAdmin, useCurrentSchools } from "./AuthContext";
import type { MeResponse } from "../lib/api";

const wrapper = ({ children }: { children: React.ReactNode }) => (
  <AuthProvider>{children}</AuthProvider>
);

describe("AuthContext", () => {
  beforeEach(() => localStorage.clear());

  it("starts anonymous with no persisted state", () => {
    const { result } = renderHook(() => useAuth(), { wrapper });
    expect(result.current.identity).toBeNull();
    expect(result.current.token).toBeNull();
  });

  it("setIdentity persists token+identity to localStorage and updates derived hooks", () => {
    const identity: MeResponse = {
      kind: "authenticated",
      id: 1,
      username: "admin",
      is_admin: true,
      schools: [{ id: 5, name: "Test School" }],
    };
    const { result } = renderHook(
      () => ({ auth: useAuth(), isAdmin: useIsAdmin(), schools: useCurrentSchools() }),
      { wrapper },
    );
    act(() => result.current.auth.setIdentity(identity, "tok123"));
    expect(result.current.isAdmin).toBe(true);
    expect(result.current.schools).toEqual([{ id: 5, name: "Test School" }]);
    expect(JSON.parse(localStorage.getItem("auth")!)).toMatchObject({
      token: "tok123",
      identity,
    });
  });

  it("logout clears identity/token and localStorage", () => {
    const { result } = renderHook(() => useAuth(), { wrapper });
    act(() => result.current.setIdentity({ kind: "anonymous" }, "tok"));
    act(() => result.current.logout());
    expect(result.current.identity).toEqual({ kind: "anonymous" });
    expect(result.current.token).toBeNull();
    expect(localStorage.getItem("auth")).toBeNull();
  });

  it("recovers from malformed localStorage JSON instead of throwing", () => {
    localStorage.setItem("auth", "{not json");
    const { result } = renderHook(() => useAuth(), { wrapper });
    expect(result.current.identity).toBeNull();
    expect(localStorage.getItem("auth")).toBeNull();
  });
});
```

- [x] **Step 3: Run test to verify it fails**

Run: `npx vitest run src/auth/AuthContext.test.tsx`
Expected: FAIL — `AuthContext.tsx` does not exist.

- [x] **Step 4: Write `dashboard/src/auth/AuthContext.tsx`**

```tsx
import { createContext, useContext, useState, useCallback, ReactNode } from "react";
import type { MeResponse, SchoolSummary } from "../lib/api";

interface AuthState {
  token: string | null;
  identity: MeResponse | null;
}

interface AuthContextValue extends AuthState {
  setIdentity(identity: MeResponse, token?: string): void;
  logout(): void;
}

const STORAGE_KEY = "auth";

function loadInitialState(): AuthState {
  const stored =
    typeof localStorage !== "undefined" ? localStorage.getItem(STORAGE_KEY) : null;
  if (!stored) return { token: null, identity: null };
  try {
    const parsed = JSON.parse(stored) as AuthState;
    return { token: parsed.token ?? null, identity: parsed.identity ?? null };
  } catch {
    if (typeof localStorage !== "undefined") localStorage.removeItem(STORAGE_KEY);
    return { token: null, identity: null };
  }
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<AuthState>(loadInitialState);

  const setIdentity = useCallback((identity: MeResponse, token?: string) => {
    setState((prev) => {
      const next: AuthState = {
        identity,
        token: identity.kind === "authenticated" ? (token ?? prev.token) : null,
      };
      localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
      return next;
    });
  }, []);

  const logout = useCallback(() => {
    setState({ token: null, identity: { kind: "anonymous" } });
    localStorage.removeItem(STORAGE_KEY);
  }, []);

  return (
    <AuthContext.Provider value={{ ...state, setIdentity, logout }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used within AuthProvider");
  return ctx;
}

export function useIsAuthenticated(): boolean {
  return useAuth().identity?.kind === "authenticated";
}

export function useIsAdmin(): boolean {
  const { identity } = useAuth();
  return identity?.kind === "authenticated" && identity.is_admin;
}

export function useCurrentSchools(): SchoolSummary[] {
  const { identity } = useAuth();
  return identity?.kind === "authenticated" ? identity.schools : [];
}
```

- [x] **Step 5: Run test to verify it passes**

Run: `npx vitest run src/auth/AuthContext.test.tsx`
Expected: PASS (4 tests)

- [x] **Step 6: Commit**

```bash
git add dashboard/src/auth/
git commit -m "feat(dashboard): add AuthContext replacing Svelte auth store"
```

---

### Task 9: `ChartCard` component + stories

**Files:**
- Create: `dashboard/src/lib/components/ChartCard.tsx`
- Create: `dashboard/src/lib/components/ChartCard.stories.tsx`
- Reference: `dashboard/src/lib/components/ChartCard.svelte` and `.stories.ts` (old tree) — read both in full.

**Interfaces:**
- Produces:
  ```ts
  interface ChartCardProps {
    title: string;
    type: "bar" | "line" | "horizontalBar";
    data: ChartJsData; // from ./lib/chartUtils
    options?: Record<string, unknown>;
    csv: string;
    suppressions?: Record<string, Record<number, string>>;
    filename?: string;
    noNeighborData?: boolean;
  }
  function ChartCard(props: ChartCardProps): JSX.Element;
  ```
- Consumes: `DataTable` (Task 10), `ChartJsData` (Task 6).

- [x] **Step 1: Read the old files in full**

Read `dashboard/src/lib/components/ChartCard.svelte` and `ChartCard.stories.ts` (old tree). Confirm defaults (`options = {}`, `suppressions = {}`, `filename = 'data'`, `noNeighborData = false`), the `showTable` toggle (default `true`), the download-CSV button gating (`csv` truthy), and the exact `chartOptions` merge order (`{responsive:true, maintainAspectRatio:false, indexAxis: type==='horizontalBar'?'y':'x', ...options}` — caller options spread **last**, can override).

- [x] **Step 2: Register chart.js components once, module-level**

Add to `dashboard/src/main.tsx` (before rendering, alongside the existing imports):

```ts
import {
  Chart as ChartJS,
  CategoryScale,
  LinearScale,
  BarElement,
  LineElement,
  PointElement,
  Title,
  Tooltip,
  Legend,
} from "chart.js";

ChartJS.register(
  CategoryScale,
  LinearScale,
  BarElement,
  LineElement,
  PointElement,
  Title,
  Tooltip,
  Legend,
);
```

- [x] **Step 3: Write `dashboard/src/lib/components/ChartCard.tsx`**

```tsx
import { useState } from "react";
import { Bar, Line } from "react-chartjs-2";
import type { ChartJsData } from "../chartUtils";
import { downloadCSV } from "../csvUtils";
import { DataTable } from "./DataTable";

interface ChartCardProps {
  title: string;
  type: "bar" | "line" | "horizontalBar";
  data: ChartJsData;
  options?: Record<string, unknown>;
  csv: string;
  suppressions?: Record<string, Record<number, string>>;
  filename?: string;
  noNeighborData?: boolean;
}

export function ChartCard({
  title,
  type,
  data,
  options = {},
  csv,
  suppressions = {},
  filename = "data",
  noNeighborData = false,
}: ChartCardProps) {
  const [showTable, setShowTable] = useState(true);
  const hasData = data.datasets.length > 0;
  const hasSuppressions = Object.keys(suppressions).length > 0;

  const chartOptions = {
    responsive: true,
    maintainAspectRatio: false,
    indexAxis: type === "horizontalBar" ? "y" : "x",
    ...options,
  };

  return (
    <div className="card">
      <div className="flex items-center justify-between mb-4">
        <h3>{title}</h3>
        <div className="flex gap-2">
          {hasData && (
            <button
              className="btn-secondary btn-sm"
              onClick={() => setShowTable((v) => !v)}
            >
              {showTable ? "Hide table" : "Show table"}
            </button>
          )}
          {csv && (
            <button
              className="btn-secondary btn-sm"
              onClick={() => downloadCSV(`${filename}.csv`, csv)}
            >
              Download CSV
            </button>
          )}
        </div>
      </div>

      {!hasData ? (
        <div className="text-gray-500">
          No data.
          {hasSuppressions && (
            <p className="text-sm mt-2">Some results were suppressed.</p>
          )}
        </div>
      ) : (
        <>
          <div style={{ height: "320px" }}>
            {type === "line" ? (
              <Line data={data} options={chartOptions} />
            ) : (
              <Bar data={data} options={chartOptions} />
            )}
          </div>
          {hasSuppressions && (
            <p className="text-sm text-gray-500 mt-2">
              Some results were suppressed.
            </p>
          )}
        </>
      )}

      {showTable && csv && <DataTable csv={csv} suppressions={suppressions} />}
    </div>
  );
}
```

Note: exact wording of the suppression notice and the no-data placeholder should be pulled from `i18n` in the real port — read the old `.svelte` file's template for the precise `i18n.t(...)` keys used (e.g. `chart.noData`, `chart.suppressedNotice` or whatever the actual keys are) and use those via `createI18n`, rather than the hardcoded English strings shown above (shown here only to keep this plan step self-contained — the actual implementer must check the old template for exact i18n key names and wire them the same way `DataTable`/other components do in Task 10 onward). `noNeighborData` prop: read the old template for what it actually changes (research didn't capture its effect in detail) and preserve that behavior.

- [x] **Step 4: Write `dashboard/src/lib/components/ChartCard.stories.tsx`**

Port all 8 stories (`SingleWave`, `MultipleWaves`, `SingleWaveAggregated`, `MultipleWavesAggregated`, `SingleWaveNoNeighbourData`, `MultipleWavesNoNeighbourData`, `FocusSchoolSuppression`, `SingleWaveWithTableOpen`) from the old `.stories.ts` file into CSF3 React format:

```tsx
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, within, userEvent } from "@storybook/test";
import { ChartCard } from "./ChartCard";

const meta = {
  title: "Components/ChartCard",
  component: ChartCard,
} satisfies Meta<typeof ChartCard>;

export default meta;
type Story = StoryObj<typeof meta>;

// Port each story's args and play function from the old file verbatim —
// the play function bodies (within/expect/userEvent calls) are already
// framework-agnostic and need no logic changes, only the import source.
```

Read the old `ChartCard.stories.ts` in full and port every story's `args` and `play` function body over — do not invent new test data, reuse exactly what's there.

- [x] **Step 5: Verify**

Run: `npx tsc --noEmit` — expected: no errors.
(Full Storybook test-runner verification happens in Task 17 once Storybook itself is configured — this task just needs the component and story file to type-check.)

- [x] **Step 6: Commit**

```bash
git add dashboard/src/lib/components/ChartCard.tsx dashboard/src/lib/components/ChartCard.stories.tsx dashboard/src/main.tsx
git commit -m "feat(dashboard): port ChartCard component and stories"
```

---

### Task 10: `DataTable` component + stories

**Files:**
- Create: `dashboard/src/lib/components/DataTable.tsx`
- Create: `dashboard/src/lib/components/DataTable.stories.tsx`
- Reference: `dashboard/src/lib/components/DataTable.svelte` and `.stories.ts` (old tree) — read both in full.

**Interfaces:**
- Produces:
  ```ts
  interface DataTableProps {
    csv: string;
    suppressions?: Record<string, Record<number, string>>;
  }
  function DataTable(props: DataTableProps): JSX.Element;
  ```
- Consumes: `parseCSV` (Task 3).

- [x] **Step 1: Read the old files in full**

Read `DataTable.svelte` and `.stories.ts`. Confirm: `isSuppressed(col, rowIdx)`, `displayValue` (`'—'` for suppressed/empty/null/undefined, else `String(value)`), sort state (`sortCol`, `sortDir`), `toggleSort` (same column toggles direction, new column resets to `'asc'`), and — important — **sorting operates on raw parsed values, not display values** (a suppressed cell's real underlying value is what gets sorted on, not `'—'`). Preserve this exactly, do not "fix" it.

- [x] **Step 2: Write `dashboard/src/lib/components/DataTable.tsx`**

```tsx
import { useMemo, useState } from "react";
import { parseCSV } from "../csvUtils";
import { createI18n } from "../i18n"; // locale threaded down from Layout — see note below

type SortDir = "asc" | "desc";

interface DataTableProps {
  csv: string;
  suppressions?: Record<string, Record<number, string>>;
}

export function DataTable({ csv, suppressions = {} }: DataTableProps) {
  const parsed = useMemo(() => parseCSV(csv), [csv]);
  const [sortCol, setSortCol] = useState<number | null>(null);
  const [sortDir, setSortDir] = useState<SortDir>("asc");

  const isSuppressed = (col: string, rowIdx: number) =>
    suppressions[col]?.[rowIdx] !== undefined;

  const displayValue = (value: string | number | undefined | null) =>
    value === undefined || value === null || value === ""
      ? "—"
      : String(value);

  const sortedRows = useMemo(() => {
    if (sortCol === null) return parsed.rows;
    const rows = [...parsed.rows];
    rows.sort((a, b) => {
      const av = a[sortCol];
      const bv = b[sortCol];
      const cmp =
        typeof av === "number" && typeof bv === "number"
          ? av - bv
          : String(av).localeCompare(String(bv));
      return sortDir === "asc" ? cmp : -cmp;
    });
    return rows;
  }, [parsed.rows, sortCol, sortDir]);

  const toggleSort = (colIdx: number) => {
    if (sortCol === colIdx) {
      setSortDir((d) => (d === "asc" ? "desc" : "asc"));
    } else {
      setSortCol(colIdx);
      setSortDir("asc");
    }
  };

  if (parsed.headers.length === 0) {
    return <p className="text-gray-500">No data.</p>; // replace with i18n.t('table.noData') — check exact key in old template
  }

  return (
    <table className="min-w-full text-sm">
      <thead>
        <tr>
          {parsed.headers.map((header, ci) => (
            <th
              key={header}
              onClick={() => toggleSort(ci)}
              className="cursor-pointer text-left px-2 py-1"
            >
              {header /* replace with i18n.columnLabel(header) */}
              {sortCol === ci && (sortDir === "asc" ? " ↑" : " ↓")}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {sortedRows.map((row, ri) => (
          <tr key={ri}>
            {row.map((value, ci) => (
              <td key={ci} className="px-2 py-1">
                {isSuppressed(parsed.headers[ci], ri) ? "—" : displayValue(value)}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}
```

Note: this step's snippet inlines placeholder English strings/omits `i18n.columnLabel`/`i18n.t` calls for brevity — the actual implementer must read the old `.svelte` template and wire `createI18n` the same way, passing `locale` down as a prop from wherever `DataTable` is rendered (`ChartCard`, which gets it from the page component, which gets it from `Layout`/route params — same prop-drilling chain as `data.locale` in the old SvelteKit version). Do not ship the hardcoded strings above as final.

- [x] **Step 3: Write `dashboard/src/lib/components/DataTable.stories.tsx`**

Port all 5 stories (`Simple`, `LargeTable`, `Empty`, `SingleRow`, `ManyColumns`) from the old file, same CSF3 conversion pattern as Task 9's Step 4.

- [x] **Step 4: Verify**

Run: `npx tsc --noEmit` — expected: no errors.

- [x] **Step 5: Commit**

```bash
git add dashboard/src/lib/components/DataTable.tsx dashboard/src/lib/components/DataTable.stories.tsx
git commit -m "feat(dashboard): port DataTable component and stories"
```

---

### Task 11: Router shell, `Layout`, error/404 page

**Files:**
- Create: `dashboard/src/routes/Layout.tsx`
- Create: `dashboard/src/routes/ErrorPage.tsx`
- Modify: `dashboard/src/App.tsx` (replace placeholder with real router)
- Reference: `dashboard/src/routes/[locale]/+layout.svelte` (234 lines) and `dashboard/src/routes/+error.svelte` (old tree) — read both in full.

**Interfaces:**
- Produces: `Layout` (renders `<Outlet/>`, top bar/nav, or nothing for `/login`/`/auth/callback` paths), `ErrorPage` (404 + generic error display).
- Consumes: `AuthProvider`/`useAuth`/`useIsAdmin`/`useIsAuthenticated` (Task 8), `useLocale`/`createI18n` (Task 7), `checkHealth` (Task 5), `COGNITO_DOMAIN`/`COGNITO_CLIENT_ID`/`DEV_AUTH_BYPASS` (Task 5).

- [x] **Step 1: Read the old files in full**

Read `[locale]/+layout.svelte` (234 lines) — the `bootstrapIdentity()` on-mount flow (`me(token)` → `authStore.setIdentity`, falling back to anonymous on error), the health polling (`checkHealth()` immediately + every 30s, cleared on unmount), the `logout()` branching (dev-bypass/no-Cognito-config → plain navigate; else redirect through Cognito's hosted `/logout` endpoint to bust the SSO cookie — **preserve this exact ordering and the comment explaining why**), the no-chrome condition (`pathname.endsWith('/login')` or `.includes('/auth/callback')`), and every nav element (brand link, Home/Admin links with active-state highlighting, health badge three-state logic, sign-in/sign-out, mobile hamburger menu). Also read `+error.svelte` (41 lines) for the 404/500 copy.

- [x] **Step 2: Write `dashboard/src/routes/Layout.tsx`**

```tsx
import { useEffect, useState } from "react";
import { Outlet, Link, useLocation, useParams, useNavigate } from "react-router-dom";
import {
  useAuth,
  useIsAdmin,
  useIsAuthenticated,
} from "../auth/AuthContext";
import { me, checkHealth, COGNITO_DOMAIN, COGNITO_CLIENT_ID, DEV_AUTH_BYPASS } from "../lib/api";
import { useLocale, createI18n } from "../lib/i18n";

export function Layout() {
  const { token, setIdentity, logout: clearAuth } = useAuth();
  const isAdmin = useIsAdmin();
  const isAuthenticated = useIsAuthenticated();
  const location = useLocation();
  const navigate = useNavigate();
  const [locale] = useLocale();
  const i18n = createI18n(locale);
  const [apiHealth, setApiHealth] = useState<"unknown" | "up" | "down">("unknown");
  const [apiVersion, setApiVersion] = useState<string | null>(null);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  useEffect(() => {
    async function bootstrapIdentity() {
      try {
        const identity = await me(token ?? undefined);
        setIdentity(identity, token ?? undefined);
      } catch {
        setIdentity({ kind: "anonymous" });
      }
    }
    bootstrapIdentity();

    async function pollHealth() {
      const health = await checkHealth();
      setApiHealth(health ? "up" : "down");
      setApiVersion(health?.version ?? null);
    }
    pollHealth();
    const interval = setInterval(pollHealth, 30_000);
    return () => clearInterval(interval);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function logout() {
    clearAuth();
    if (DEV_AUTH_BYPASS || !COGNITO_DOMAIN || !COGNITO_CLIENT_ID) {
      navigate(`/en/login`); // replace hardcoded locale with the actual :locale param
      return;
    }
    // Redirect through Cognito's hosted logout endpoint to bust its own SSO
    // cookie — otherwise the next /login load silently re-authenticates the
    // same user instead of showing a login screen.
    const logoutUri = `${window.location.origin}/en/login`;
    window.location.href = `https://${COGNITO_DOMAIN}/logout?client_id=${COGNITO_CLIENT_ID}&logout_uri=${encodeURIComponent(logoutUri)}`;
  }

  const noChrome =
    location.pathname.endsWith("/login") || location.pathname.includes("/auth/callback");

  if (noChrome) return <Outlet />;

  // Port the rest of the nav bar (brand link, Home/Admin active-state links,
  // health badge 3-state logic, sign-in/out, mobile hamburger menu) from the
  // old +layout.svelte template — every element listed there, same
  // conditions (isAdmin-gated Admin link, isAuthenticated-gated sign-out).

  return (
    <div>
      {/* nav bar goes here — see old template for exact markup */}
      <Outlet />
    </div>
  );
}
```

The `:locale` route param must replace every hardcoded `"en"` above — read how `useParams<{ locale: string }>()` is used elsewhere in this task's real implementation and thread it through consistently (this snippet hardcodes `"en"` only to keep the plan step's code short; the implementer must use the actual param).

- [x] **Step 3: Write `dashboard/src/routes/ErrorPage.tsx`**

Port the 404/generic-error display from `+error.svelte` — status code, "Page Not Found" (404) vs. "Something went wrong" (other), a "Home" link, and a "Reload Page" button (`window.location.reload()`). Since React Router's `errorElement` and a 404 catch-all route are two different mechanisms (SvelteKit's single file conflates them), make `ErrorPage` accept an optional `status`/`message` prop so it can serve both roles — used as the `errorElement` on the root route (Step 4) and directly as the element on a catch-all `path="*"` route.

- [x] **Step 4: Write `dashboard/src/App.tsx`**

```tsx
import { createBrowserRouter, RouterProvider, Navigate } from "react-router-dom";
import { AuthProvider } from "./auth/AuthContext";
import { Layout } from "./routes/Layout";
import { ErrorPage } from "./routes/ErrorPage";
// Tasks 12-15 add these:
import { LoginPage } from "./routes/LoginPage";
import { AuthCallbackPage } from "./routes/AuthCallbackPage";
import { DashboardPage } from "./routes/DashboardPage";
import { AdminPage } from "./routes/AdminPage";

const router = createBrowserRouter([
  { path: "/", element: <Navigate to="/en" replace /> },
  {
    path: "/:locale",
    element: <Layout />,
    errorElement: <ErrorPage />,
    children: [
      { index: true, element: <DashboardPage /> },
      { path: "admin", element: <AdminPage /> },
      { path: "login", element: <LoginPage /> },
      { path: "auth/callback", element: <AuthCallbackPage /> },
    ],
  },
  { path: "*", element: <ErrorPage status={404} /> },
]);

export default function App() {
  return (
    <AuthProvider>
      <RouterProvider router={router} />
    </AuthProvider>
  );
}
```

(The `/` → `/en` redirect above is the client-side replacement for the old `hooks.server.ts` locale-prefix redirect — a brief flash before redirect is expected and acceptable per the spec.)

- [x] **Step 5: Verify**

Run: `npx tsc --noEmit` — expected: errors only for the not-yet-created `LoginPage`/`AuthCallbackPage`/`DashboardPage`/`AdminPage` imports (Tasks 12-15) — confirms everything else type-checks.

- [x] **Step 6: Commit**

```bash
git add dashboard/src/routes/Layout.tsx dashboard/src/routes/ErrorPage.tsx dashboard/src/App.tsx
git commit -m "feat(dashboard): add router shell, Layout nav, error page"
```

---

### Task 12: `LoginPage`

**Files:**
- Create: `dashboard/src/routes/LoginPage.tsx`
- Reference: `dashboard/src/routes/[locale]/login/+page.svelte` (174 lines, old tree) — read in full.

**Interfaces:**
- Produces: `LoginPage(): JSX.Element` (route element, no props — reads `:locale` via `useParams`).
- Consumes: `devLogin`, `me`, `DEV_AUTH_BYPASS`, `COGNITO_DOMAIN`, `COGNITO_CLIENT_ID` (Task 5), `useAuth().setIdentity` (Task 8).

- [x] **Step 1: Read the old file in full**

Read `[locale]/login/+page.svelte` in full — the three module-scope PKCE helpers (`base64url`, `randomToken`, `generateCodeChallenge`), `redirectToCognito()` (guards on Cognito config, generates+stores verifier/state in `sessionStorage`, computes challenge, builds `redirectUri`, redirects via `window.location.href` to the hosted-UI `/oauth2/authorize` endpoint with the exact query params listed in research), the `onMount` auto-redirect (only when `!DEV_AUTH_BYPASS`), `loginAs(role)` (dev-bypass flow), and the three-way template branch (dev-bypass role picker / error banner / redirecting spinner).

- [x] **Step 2: Write `dashboard/src/routes/LoginPage.tsx`**

```tsx
import { useEffect, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { devLogin, me, DEV_AUTH_BYPASS, COGNITO_DOMAIN, COGNITO_CLIENT_ID } from "../lib/api";
import { useAuth } from "../auth/AuthContext";

function base64url(bytes: Uint8Array): string {
  let str = "";
  for (const b of bytes) str += String.fromCharCode(b);
  return btoa(str).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function randomToken(): string {
  // Shared by the PKCE verifier and the CSRF state param — both just need a
  // random, unguessable token.
  return base64url(crypto.getRandomValues(new Uint8Array(32)));
}

async function generateCodeChallenge(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return base64url(new Uint8Array(digest));
}

export function LoginPage() {
  const { locale = "en" } = useParams();
  const { setIdentity } = useAuth();
  const navigate = useNavigate();
  const [error, setError] = useState<string | null>(null);
  const [configError, setConfigError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [schoolIdInput, setSchoolIdInput] = useState("");

  async function redirectToCognito() {
    if (!COGNITO_DOMAIN || !COGNITO_CLIENT_ID) {
      setConfigError("Cognito is not configured."); // check old template for exact i18n key/copy
      return;
    }
    const verifier = randomToken();
    sessionStorage.setItem("pkce_code_verifier", verifier);
    const state = randomToken();
    sessionStorage.setItem("oauth_state", state);
    const challenge = await generateCodeChallenge(verifier);
    const redirectUri = `${window.location.origin}/${locale}/auth/callback`;
    const params = new URLSearchParams({
      client_id: COGNITO_CLIENT_ID,
      response_type: "code",
      scope: "openid email profile",
      redirect_uri: redirectUri,
      code_challenge: challenge,
      code_challenge_method: "S256",
      state,
    });
    window.location.href = `https://${COGNITO_DOMAIN}/oauth2/authorize?${params}`;
  }

  useEffect(() => {
    if (!DEV_AUTH_BYPASS) {
      redirectToCognito().catch((e) => setError(e instanceof Error ? e.message : String(e)));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function loginAs(role: "admin" | "wrc" | "school") {
    setLoading(true);
    setError(null);
    try {
      const schoolId =
        role === "school" && schoolIdInput ? Number(schoolIdInput) : undefined;
      const token = await devLogin(role, schoolId);
      const identity = await me(token.access_token);
      if (identity.kind !== "authenticated") {
        setError("Login failed."); // check old template for exact i18n key
        return;
      }
      setIdentity(identity, token.access_token);
      navigate(`/${locale}`);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Login failed.");
    } finally {
      setLoading(false);
    }
  }

  if (DEV_AUTH_BYPASS) {
    return (
      <div>
        {/* port the school-id input + Admin/WRC/School button grid from the
            old template verbatim, wiring onClick={() => loginAs("admin")} etc,
            disabled while loading, showing `error` in a banner if set */}
      </div>
    );
  }

  if (configError) return <div>{configError}</div>;
  if (error) return <div>{error}</div>;
  return <div>Redirecting to sign in…</div>;
}
```

- [x] **Step 3: Verify**

Run: `npx tsc --noEmit` — expected: no new errors from this file.

- [x] **Step 4: Commit**

```bash
git add dashboard/src/routes/LoginPage.tsx
git commit -m "feat(dashboard): port LoginPage (dev-bypass + Cognito redirect)"
```

---

### Task 13: `AuthCallbackPage`

**Files:**
- Create: `dashboard/src/routes/AuthCallbackPage.tsx`
- Reference: `dashboard/src/routes/[locale]/auth/callback/+page.svelte` (89 lines, already read in full earlier this session) — re-read if needed, but the exact logic is already known: verify `state` against `sessionStorage`'s `oauth_state` **before** checking the `error` query param (Cognito echoes state back on both success and error redirects), then exchange `code`+PKCE `verifier` for tokens, call `me(tokens.id_token)`, `setIdentity`, navigate to `/{locale}`.

**Interfaces:**
- Produces: `AuthCallbackPage(): JSX.Element`.
- Consumes: `exchangeCodeForToken`, `me` (Task 5), `useAuth().setIdentity` (Task 8).

- [x] **Step 1: Write `dashboard/src/routes/AuthCallbackPage.tsx`**

```tsx
import { useEffect, useState } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import { exchangeCodeForToken, me } from "../lib/api";
import { useAuth } from "../auth/AuthContext";

export function AuthCallbackPage() {
  const { locale = "en" } = useParams();
  const [searchParams] = useSearchParams();
  const { setIdentity } = useAuth();
  const navigate = useNavigate();
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    async function run() {
      // Verify state before anything else, including the error branch below —
      // Cognito echoes state back on both success and error redirects.
      const returnedState = searchParams.get("state");
      const expectedState = sessionStorage.getItem("oauth_state");
      sessionStorage.removeItem("oauth_state");
      if (!expectedState || returnedState !== expectedState) {
        setError("Login failed."); // check old template for exact i18n key
        return;
      }

      const oauthError = searchParams.get("error");
      if (oauthError) {
        setError(searchParams.get("error_description") ?? oauthError);
        return;
      }

      const code = searchParams.get("code");
      const verifier = sessionStorage.getItem("pkce_code_verifier");
      sessionStorage.removeItem("pkce_code_verifier");
      if (!code || !verifier) {
        setError("Login failed.");
        return;
      }

      try {
        const redirectUri = `${window.location.origin}/${locale}/auth/callback`;
        const tokens = await exchangeCodeForToken(code, redirectUri, verifier);
        const identity = await me(tokens.id_token);
        if (identity.kind !== "authenticated") {
          setError("Login failed.");
          return;
        }
        setIdentity(identity, tokens.id_token);
        navigate(`/${locale}`);
      } catch (e) {
        setError(e instanceof Error ? e.message : "Login failed.");
      }
    }
    run();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (error) {
    return (
      <div>
        <p>{error}</p>
        <a href={`/${locale}/login`}>Back to login</a>
      </div>
    );
  }
  return <div>Signing in…</div>;
}
```

Port the exact markup/styling (the spinner SVG, card layout, i18n keys) from the old `.svelte` file rather than the plain-text placeholders above.

- [x] **Step 2: Verify**

Run: `npx tsc --noEmit` — expected: no new errors.

- [x] **Step 3: Commit**

```bash
git add dashboard/src/routes/AuthCallbackPage.tsx
git commit -m "feat(dashboard): port AuthCallbackPage, preserving state-before-error check order"
```

---

### Task 14: `DashboardPage` (main "Explore Data" screen)

**Files:**
- Create: `dashboard/src/routes/DashboardPage.tsx`
- Reference: `dashboard/src/routes/[locale]/+page.svelte` (405 lines, old tree) — read in full.

**Interfaces:**
- Produces: `DashboardPage(): JSX.Element`.
- Consumes: `me`, `getDimensions`, `queryPeriodBased` (Task 5), `newQueryToChartData`, `newQueryToCSVWithLabels` (Task 6), `useAuth`, `useCurrentSchools` (Task 8), `ChartCard` (Task 9), `createI18n`/`useLocale` (Task 7).

- [x] **Step 1: Read the old file in full**

Read `[locale]/+page.svelte` (405 lines) in full. Port these pieces of state/logic exactly:
- On-mount: `me(token)` → populate `schools`/pre-select `selectedSchoolId` (prefer `currentSchools[0].id`, fall back to `schools[0].id`); fetch `dimensions` (with or without `school_id` depending on auth state); auto-select first variable as default.
- Effect that refetches `dimensions` on `selectedSchoolId` change (only once not loading, and authenticated): filters `selectedVariables` to only those still present, re-selects first if empty, clears `queryResult`.
- `toggleVariable`/`toggleDimension` array toggles.
- `executeQuery()`: guards on empty `selectedVariables`, else calls `queryPeriodBased`.
- Derived `chartData`/`chartCSV`/`chartType` via `newQueryToChartData`/`newQueryToCSVWithLabels` (both called with `i18n.chartFormatters`).
- The "all data suppressed" guard: `queryResult.variables.every(v => queryResult.periods.every(p => v.periods[p]?.suppressed))`.
- `queryNotes` derived (rescaled-values note, multiple-question-versions note).
- The exact template priority order (loading skeleton → error card → 3-col grid with sidebar [school select if authenticated+has schools, variables checklist, dimensions checklist, Run Query button] + results area [query error / all-suppressed card / ChartCard / loading text / placeholder prompt] → 3 partner-logo links row).
- The page-scoped `<style>` block's `h1`/`h2`/`.card` overrides that intentionally differ from `app.css`'s global versions — port as a CSS module or scoped class names, preserving the visual discrepancy rather than unifying it.

- [x] **Step 2: Write `dashboard/src/routes/DashboardPage.tsx`**

Translate the above into a function component using `useState`/`useEffect`/`useMemo` in place of Svelte's `$state`/`$effect`/`$derived` runes, one-for-one: every `$state` becomes a `useState`, every `$derived` becomes a `useMemo`, every `$effect` becomes a `useEffect` with the equivalent dependency array (the reactive dependencies Svelte infers automatically must be listed explicitly in React's dependency array — read the old file's effect bodies carefully to determine what they actually depend on, don't guess).

(No further inline code given here — this is the largest single porting task in the plan and its correctness depends entirely on faithfully reading the 405-line source, which the implementing agent must do directly rather than work from a paraphrase.)

- [x] **Step 3: Verify**

Run: `npx tsc --noEmit` — expected: no new errors.

- [x] **Step 4: Commit**

```bash
git add dashboard/src/routes/DashboardPage.tsx
git commit -m "feat(dashboard): port main Explore Data dashboard page"
```

---

### Task 15: `AdminPage` (User Management), with self-delete fix

**Files:**
- Create: `dashboard/src/routes/AdminPage.tsx`
- Reference: `dashboard/src/routes/[locale]/admin/+page.svelte` (326 lines, old tree) — read in full.

**Interfaces:**
- Produces: `AdminPage(): JSX.Element`.
- Consumes: `listUsers`, `createUser`, `updateUser`, `deleteUser`, `listSchools` (Task 5), `useAuth` (Task 8) — specifically `identity.kind === "authenticated" ? identity.id : undefined` for the self-delete comparison (see Global Constraints — **this is the approved fix**, replacing the old dead `$authStore.user?.id` check).

- [x] **Step 1: Read the old file in full**

Read `[locale]/admin/+page.svelte` (326 lines) in full. Port: the `!isAdmin` redirect guard, `schoolsPromise`/`usersPromise` data loading (React: plain `useEffect` fetches into state, with a `reloadUsers()` callback that just re-runs the fetch — **do not replicate the Svelte "derived promise keyed on a counter" pattern**, a direct refetch function is simpler and equivalent, consistent with the spec's YAGNI stance), modal state (`modalMode`, `editingUser`, native `<dialog>` refs — **keep using the native `<dialog>` element** via a `ref` + `showModal()`/`close()` in effects, not a modal library), `openCreate`/`openEdit`/`closeModal`, the `deleteTarget`-driven dialog open/close effect, `handleSubmit` (create vs. edit branching, username immutable on edit), `confirmDelete`, and the full table/dialog markup (columns, badges, form fields).

- [x] **Step 2: Write `dashboard/src/routes/AdminPage.tsx`**

Port per Step 1, with this one deliberate behavior change from the original:

```tsx
// old (dead — $authStore.user is always null in real app flow):
// {#if user.id !== $authStore.user?.id}

// new — compare against the actual authenticated identity:
const { identity } = useAuth();
const currentUserId = identity?.kind === "authenticated" ? identity.id : undefined;
// ...
{user.id !== currentUserId && <button onClick={() => setDeleteTarget(user)}>Delete</button>}
```

Everything else (CRUD flows, form fields, dialogs, table columns, badges) ports as a faithful 1:1 translation of the Svelte logic into React state/effects.

- [x] **Step 3: Verify**

Run: `npx tsc --noEmit` — expected: no new errors.

- [x] **Step 4: Manual check of the fix**

Run the dev server (`npm run dev`, needs Task 18's Docker/compose wiring or a standalone API to talk to — if not yet available, defer this specific manual check to Task 19's full-stack verification, but note it here so it isn't forgotten): log in as an admin user via dev-bypass, confirm the delete button is now correctly hidden for your own row and shown for others.

- [x] **Step 5: Commit**

```bash
git add dashboard/src/routes/AdminPage.tsx
git commit -m "feat(dashboard): port AdminPage, fix self-delete guard to use real identity"
```

---

### Task 16: `DashboardExamples` full-page Storybook stories

**Files:**
- Create: `dashboard/src/stories/pages/DashboardExamples.stories.tsx`
- Reference: `dashboard/src/stories/pages/DashboardExamples.stories.ts` (old tree, ~460+ lines) — read in full.

**Interfaces:**
- Consumes: `DashboardPage` (Task 14), `withApiResponses` (Task 4), `useAuth`'s `setIdentity` (Task 8) — replaces the old `authStore.login(token, user)` priming call (recall: `.login()` is dropped per Global Constraints, and it was never how the real app authenticates anyway — the old stories were already inconsistent with real app flow here). Use `setIdentity({kind:"authenticated", ...}, token)` in each story's decorator instead, matching how the real app actually authenticates.

- [x] **Step 1: Read the old file in full**

Read `DashboardExamples.stories.ts` in full — every story variant, its `withApiResponses` config, and exactly what user/school data each `mockUser`/`mockAdminUser`/`noSchoolsUser` variant represents (from Task 4's Step 1 findings on where these are imported from — likely `contractExamples.ts` directly per that step's note, not the dropped `handlers.ts`).

- [x] **Step 2: Write `dashboard/src/stories/pages/DashboardExamples.stories.tsx`**

Port every story: same `title`, same MSW `parameters.msw` config via `withApiResponses`, same `play` function assertions (framework-agnostic, port verbatim). Replace each `decorators: [...]` entry's `authStore.login(...)` call with a decorator that wraps the story in `<AuthProvider>` and calls `setIdentity(...)` (via a small helper component or `useEffect` in a wrapper, since decorators can't call hooks directly — use a wrapper component pattern: `decorators: [(Story) => { const PrimedAuth = () => { const { setIdentity } = useAuth(); useEffect(() => setIdentity(mockIdentity, "mock-jwt-token"), []); return <Story />; }; return <AuthProvider><PrimedAuth /></AuthProvider>; }]`).

- [x] **Step 3: Verify**

Run: `npx tsc --noEmit` — expected: no new errors.

- [x] **Step 4: Commit**

```bash
git add dashboard/src/stories/pages/DashboardExamples.stories.tsx
git commit -m "feat(dashboard): port full-page dashboard Storybook stories"
```

---

### Task 17: Storybook + Vitest project wiring

**Files:**
- Create: `dashboard/.storybook/main.ts`
- Create: `dashboard/.storybook/preview.ts`
- Modify: `dashboard/vite.config.ts` (add the Storybook/Vitest `projects` split)
- Reference: `dashboard/.storybook/main.ts` and `preview.ts` (old tree) — read both in full.

**Interfaces:**
- Produces: `npm run storybook` (dev server), `npm run build-storybook`, and a Vitest "storybook" project that runs story `play` functions as tests via `@vitest/browser-playwright`.

- [x] **Step 1: Read the old config files**

Read `dashboard/.storybook/main.ts` and `preview.ts` (old tree) — note the `@storybook/sveltekit` framework entry, `addon-svelte-csf`, and any MSW/a11y addon wiring (`msw-storybook-addon`, `@storybook/addon-a11y`, `@storybook/addon-docs`) to carry forward.

- [x] **Step 2: Write `dashboard/.storybook/main.ts`**

```ts
import type { StorybookConfig } from "@storybook/react-vite";

const config: StorybookConfig = {
  stories: ["../src/**/*.stories.@(ts|tsx)"],
  addons: ["@storybook/addon-a11y", "@storybook/addon-docs"],
  framework: {
    name: "@storybook/react-vite",
    options: {},
  },
};
export default config;
```

- [x] **Step 3: Write `dashboard/.storybook/preview.ts`**

Port the old `preview.ts`'s MSW addon initialization (`initialize()` from `msw-storybook-addon`, the `loaders`/`parameters.msw` wiring) verbatim — it's framework-agnostic.

- [x] **Step 4: Add the Vitest/Storybook project split to `vite.config.ts`**

```ts
// add to dashboard/vite.config.ts, alongside the existing config from Task 1
import { storybookTest } from "@storybook/addon-vitest/vitest-plugin";

// inside defineConfig(...):
test: {
  projects: [
    {
      test: {
        name: "unit",
        include: ["src/**/*.{test,spec}.{ts,tsx}"],
        environment: "jsdom",
      },
    },
    {
      plugins: [storybookTest({ configDir: ".storybook" })],
      test: {
        name: "storybook",
        browser: {
          enabled: true,
          provider: "playwright",
          instances: [{ browser: "chromium" }],
        },
      },
    },
  ],
},
```

(Read the old `vite.config.ts`'s equivalent block for the exact options it used and match them rather than inventing new ones — the research pass confirmed this pattern exists there, but exact option names should come from the source file, not this plan.)

- [x] **Step 5: Verify**

Run: `npx vitest run --project=storybook`
Expected: PASS for every story's `play` function across `ChartCard`, `DataTable`, and `DashboardExamples` stories (Tasks 9, 10, 16). This is the first point in the plan where those `play`-function assertions actually execute — investigate and fix any failures here before moving on, don't defer them to Task 19.

- [x] **Step 6: Commit**

```bash
git add dashboard/.storybook/ dashboard/vite.config.ts
git commit -m "feat(dashboard): wire up Storybook (react-vite) and story test project"
```

---

### Task 18: Dockerfile, entrypoint env templating, CI workflow, compose healthcheck

**Files:**
- Modify: `dashboard/Dockerfile`
- Create: `dashboard/docker/entrypoint.sh`
- Create: `dashboard/docker/config.json.template`
- Modify: `dashboard/src/runtimeConfig.ts` (add a fetch-based path for reading the templated `config.json`, alongside the `window.__ENV__` path from Task 2 — see Step 1)
- Modify: `.github/workflows/dashboard-check.yml`
- Modify: `compose.yml` (dashboard healthcheck only)
- Reference: `.github/workflows/dashboard-check.yml`, `compose.yml`/`compose.override.yml`/`compose.test.yml` dashboard blocks (already read in full this session).

**Interfaces:**
- Produces: a static-file-serving Docker image (nginx) that templates `/config.json` from container env vars at startup, with SPA fallback for client-side routing.

- [x] **Step 1: Decide and implement the config delivery mechanism**

Simplest option consistent with "no new dependency": serve a static `/config.json` fetched once before the app renders, rather than an inline `<script>`. Update `dashboard/src/runtimeConfig.ts` (Task 2) to fetch it:

```ts
// add alongside the existing getRuntimeConfig() from Task 2:
let cached: RuntimeConfig | null = null;

export async function loadRuntimeConfig(): Promise<RuntimeConfig> {
  if (cached) return cached;
  try {
    const res = await fetch("/config.json");
    if (res.ok) {
      const injected = (await res.json()) as Record<string, string>;
      window.__ENV__ = injected;
    }
  } catch {
    // no config.json (e.g. local `npm run dev`) — getRuntimeConfig() falls
    // back to import.meta.env.VITE_* per Task 2.
  }
  cached = getRuntimeConfig();
  return cached;
}
```

Update `dashboard/src/main.tsx` to await this before rendering:

```tsx
import { loadRuntimeConfig } from "./runtimeConfig";

loadRuntimeConfig().then(() => {
  ReactDOM.createRoot(document.getElementById("root")!).render(
    <React.StrictMode>
      <App />
    </React.StrictMode>,
  );
});
```

- [x] **Step 2: Write `dashboard/docker/config.json.template`**

```json
{
  "PUBLIC_API_BASE": "${PUBLIC_API_BASE}",
  "PUBLIC_COGNITO_DOMAIN": "${PUBLIC_COGNITO_DOMAIN}",
  "PUBLIC_COGNITO_CLIENT_ID": "${PUBLIC_COGNITO_CLIENT_ID}",
  "PUBLIC_DEV_AUTH_BYPASS": "${PUBLIC_DEV_AUTH_BYPASS}"
}
```

(`PUBLIC_COGNITO_REGION` is read in `compose.yml` but wasn't found consumed anywhere in `api.ts`/routes during research — check via `grep -rn PUBLIC_COGNITO_REGION dashboard/src` on the **old** tree before dropping it; if genuinely unused, omit it here too; if used, add it to this template and to `runtimeConfig.ts`.)

- [x] **Step 3: Write `dashboard/docker/entrypoint.sh`**

```sh
#!/bin/sh
set -eu
envsubst < /usr/share/nginx/html/config.json.template > /usr/share/nginx/html/config.json
rm /usr/share/nginx/html/config.json.template
exec nginx -g 'daemon off;'
```

- [x] **Step 4: Write `dashboard/nginx.conf`**

```nginx
server {
  listen 3000;
  root /usr/share/nginx/html;
  index index.html;
  location / {
    try_files $uri /index.html;
  }
}
```

- [x] **Step 5: Rewrite `dashboard/Dockerfile`**

```dockerfile
FROM node:22-bookworm-slim AS deps
WORKDIR /app
COPY package*.json ./
RUN npm ci --include=optional

FROM deps AS dev
WORKDIR /app
COPY . .
EXPOSE 3000
CMD ["npm", "run", "dev", "--", "--host", "0.0.0.0", "--port", "3000"]

FROM deps AS builder
WORKDIR /app
COPY . .
RUN npm run build

FROM nginx:1.27-alpine
RUN apk add --no-cache gettext # provides envsubst
COPY --from=builder /app/dist /usr/share/nginx/html
COPY dashboard/docker/config.json.template /usr/share/nginx/html/config.json.template
COPY dashboard/nginx.conf /etc/nginx/conf.d/default.conf
COPY dashboard/docker/entrypoint.sh /entrypoint.sh
RUN chmod +x /entrypoint.sh
EXPOSE 3000
ENTRYPOINT ["/entrypoint.sh"]
```

(The `dev` target is unaffected — still Node running Vite's dev server directly, matching how `compose.override.yml` uses it today; only the production stage changes from Node/`adapter-node` to nginx.)

- [x] **Step 6: Fix the compose healthcheck**

Read `compose.yml`'s `dashboard` service block (already known: `healthcheck` runs `node -e "fetch(...)"` against `http://127.0.0.1:3000/en/login`). Replace with a check that works against nginx (no Node runtime in the final image now):

```yaml
healthcheck:
  test: ["CMD", "wget", "--spider", "-q", "http://127.0.0.1:3000/en/login"]
  # (same interval/timeout/retries as before — read the existing block and keep those unchanged)
```

- [x] **Step 7: Update `.github/workflows/dashboard-check.yml`**

Read the existing file (already known: `npm ci` → `npm run generate:examples` → `npm run check` → `npx vitest run` → `npm run build`, inside `mcr.microsoft.com/playwright:v${version}-noble`). Change only the `npm run check` step's meaning (now `tsc --noEmit`, same script name, no workflow YAML change needed there) — verify the rest of the steps still make sense as-is (they should, `generate:examples`/`vitest run`/`build` script names are unchanged).

- [x] **Step 8: Verify**

Run: `cd dashboard && docker build -t glow-dashboard-test .` (production target, default) — expected: succeeds.
Run: `docker run --rm -e PUBLIC_API_BASE=http://test-api:8000 -e PUBLIC_DEV_AUTH_BYPASS=true -p 3000:3000 glow-dashboard-test`, then `curl http://127.0.0.1:3000/config.json` — expected: JSON body with `PUBLIC_API_BASE` substituted to `http://test-api:8000`.
Run: `curl http://127.0.0.1:3000/en/admin` (a deep, non-root route) — expected: HTTP 200 serving `index.html` content (confirms `try_files` SPA fallback works), not a 404.

- [x] **Step 9: Commit**

```bash
git add dashboard/Dockerfile dashboard/docker/ dashboard/nginx.conf dashboard/src/runtimeConfig.ts dashboard/src/main.tsx .github/workflows/dashboard-check.yml compose.yml
git commit -m "feat(dashboard): switch serving to nginx with runtime env templating"
```

---

### Task 19: Playwright smoke test, full-stack verification, delete old Svelte tree

**Files:**
- Modify: `dashboard/tests/smoke.spec.ts` (only if the verification step below finds a needed tweak — expected to need little to none, per the spec's acceptance-gate reasoning)
- Delete: every remaining file/directory from the old SvelteKit app not already superseded by Tasks 1-18: `dashboard/src/routes/[locale]/` (old `.svelte` files — the `.tsx` replacements live in `dashboard/src/routes/*.tsx` now, not nested under `[locale]/`), `dashboard/src/hooks.server.ts`, `dashboard/src/app.html`, `dashboard/src/hooks.client.ts`, `dashboard/svelte.config.js`, `dashboard/.svelte-kit/`, `dashboard/src/lib/stores.ts` (superseded by `auth/AuthContext.tsx`), `dashboard/src/lib/mocks/handlers.ts` (confirmed dead in Task 4), any leftover `.svelte`/`.stories.ts` files superseded by their `.tsx` equivalents, `dashboard/static/` (superseded by `dashboard/public/` — see Step 1).
- Move: `dashboard/static/img/*` → `dashboard/public/img/*`; regenerate `dashboard/public/mockServiceWorker.js` via `npx msw init public --save`.
- Move: `dashboard/src/app.css` stays (already ported verbatim per Global Constraints — just confirm it's imported once in `main.tsx`, replacing the old `+layout.svelte`'s top-of-file import).

**Interfaces:** none new — this task is integration/cleanup only.

- [x] **Step 1: Move static assets**

Run: `mkdir -p dashboard/public && cp -r dashboard/static/img dashboard/public/img && npx msw init dashboard/public --save` (run from repo root, or `cd dashboard && npx msw init public --save`).

- [x] **Step 2: Confirm `app.css` is wired in**

Add (if not already present from an earlier task) to `dashboard/src/main.tsx`: `import "./app.css";`

- [x] **Step 3: Read and port `dashboard/tests/smoke.spec.ts` — expect near-zero changes**

Read the existing `smoke.spec.ts` (already read in full earlier this session — it asserts via `getByRole`/`getByLabel`/generic `canvas` locator, not Svelte-specific selectors). Copy it unchanged into the new tree (it should already be at `dashboard/tests/smoke.spec.ts` and untouched by Tasks 1-18, since nothing in this plan modified `dashboard/tests/`). If any locator doesn't match the new markup once run (Step 5), fix the **markup** in the relevant Task 12-15 component first if the mismatch is a genuine port mistake, and only adjust the test if the old test was itself relying on Svelte-specific structure (it wasn't, per the earlier research pass — expect no test changes to be needed).

- [x] **Step 4: Full docker-compose stack build**

Run: `docker compose build dashboard` (and `dashboard` with `target: dev` per `compose.override.yml`, if that override is active in this environment) — expected: both build successfully.
Run: `docker volume rm <project>_dashboard_node_modules` (or the actual volume name from `compose.override.yml` — check via `docker volume ls`) if a dev environment was previously running against the old Svelte app, to clear the stale-`node_modules` gotcha flagged in the spec.

- [x] **Step 5: Run the smoke test against the full stack**

Bring up the stack per however this repo's other specs describe doing it for CI/local (check `scripts/smoke_compose.sh` if present, referenced in the earlier ODK spec context — the dashboard's own CI workflow doesn't run this e2e test, per Task 18's Step 7 finding, so this is run manually/via whatever mechanism `smoke_compose.sh` provides).

Run: `npx playwright test` from `dashboard/` against the running stack.
Expected: both tests in `smoke.spec.ts` (admin dev-bypass login + query + admin screen; school-scoped dev-bypass login + query) PASS.

This is the concrete go/no-go gate for the whole rewrite, per the spec. **Do not proceed to Step 6 (deleting the old tree) until this is green.** If it fails, fix the React app — do not weaken the test.

- [x] **Step 6: Manual verification pass**

- Log in via the real Cognito hosted-UI redirect path (not just dev-bypass) in an environment where Cognito is configured, confirming the PKCE round-trip and the state-before-error check work end to end.
- Confirm the Task 15 self-delete-guard fix: as an admin, your own row has no Delete button; other rows do.
- Confirm `docker run` (Task 18, Step 8) still passes with real `docker compose` env var wiring, not just the standalone `docker run` check.
- Storybook: `npm run storybook`, visually confirm `ChartCard`/`DataTable`/`DashboardExamples` stories render correctly (Chromatic baseline reset is expected here per the spec — not a regression to chase).

- [x] **Step 7: Delete the old SvelteKit tree**

```bash
cd dashboard
rm -rf src/routes/\[locale\] src/hooks.server.ts src/hooks.client.ts src/app.html svelte.config.js .svelte-kit src/lib/stores.ts src/lib/mocks/handlers.ts static storybook-static
git add -A
git status # review carefully before committing — confirm only expected deletions/additions
```

- [x] **Step 8: Final commit**

```bash
git commit -m "feat(dashboard): complete SvelteKit -> React rewrite, remove old Svelte tree

Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>"
```

---

## Self-Review Notes

- **Spec coverage:** every section of the design spec has a corresponding task — runtime env (Task 2, 18), routing/locale redirect (Task 11), state/Context (Task 8), API/chart/csv/i18n ports (Tasks 3, 5, 6, 7), auth/Cognito (Tasks 12, 13), components (Tasks 9, 10), pages (Tasks 11, 14, 15), mocks/Storybook (Tasks 4, 16, 17), deployment (Task 18), acceptance gate + cutover (Task 19).
- **Placeholder scan:** Tasks 9, 10, 12, 13, 14 include explicit notes to read the old template for exact i18n keys/copy rather than shipping the plan's inline English placeholder strings — flagged inline in each task rather than hidden, and Task 14 explicitly declines to fully inline 405 lines of logic, instead directing the implementer to the source file with a precise translation rule (state→useState, derived→useMemo, effect→useEffect) rather than leaving a vague "port this" instruction.
- **Type consistency:** `MeResponse`/`MeAnonymous`/`MeAuthenticated`/`SchoolSummary` (Task 5) are used identically in Tasks 8, 11, 12, 13, 15; `ChartJsData`/`ChartOutput` (Task 6) used identically in Tasks 9, 14; `RuntimeConfig` (Task 2) used identically in Tasks 5, 18.
- **Known open item carried into Task 18:** `PUBLIC_COGNITO_REGION` usage needs a quick grep-verify before deciding whether to carry it into the new runtime config — flagged explicitly in that task rather than silently assumed either way.
