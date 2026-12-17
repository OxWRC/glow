// API base and OIDC config come from runtime env (see runtimeConfig.ts),
// injected via window.__ENV__ or Vite's import.meta.env fallback.
import { getRuntimeConfig } from "../runtimeConfig";
import { getOidcEndpoints } from "./oidc";

const config = getRuntimeConfig();
const API_BASE = config.apiBase;

// OIDC provider config (see compose.yml's dashboard.environment). Endpoints
// are discovered from the issuer; see oidc.ts.
export const OIDC_ISSUER = config.oidcIssuer;
export const OIDC_CLIENT_ID = config.oidcClientId;

// Demo mode (local dev and demo deployments): shows the role-picker login
// instead of redirecting to the OIDC provider. Mirrors the api service's
// GLOW_DEMO_MODE.
export const DEMO_MODE = config.demoMode;

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    public detail?: string,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

/**
 * Get a user-friendly error message based on the HTTP status code.
 */
function getFriendlyErrorMessage(status: number, detail?: string): string {
  if (status >= 500) {
    return "The server encountered an error. Please try again later or contact support if the problem persists.";
  }

  if (status === 400) {
    return detail
      ? `Your request could not be processed: ${detail}`
      : "Your request could not be processed. Please check your input and try again.";
  }

  if (status === 401) {
    return "You are not authenticated. Please log in and try again.";
  }

  if (status === 403) {
    return detail
      ? `Access denied: ${detail}`
      : "You do not have permission to access this resource.";
  }

  if (status === 404) {
    return "The requested resource was not found.";
  }

  // For other client errors (4xx)
  if (status >= 400 && status < 500) {
    return detail || "There was a problem with your request. Please try again.";
  }

  return detail || "An unexpected error occurred. Please try again.";
}

async function apiFetch<T>(
  path: string,
  options: RequestInit = {},
): Promise<T> {
  const res = await fetch(`${API_BASE}${path}`, options);

  if (!res.ok) {
    // Try to parse JSON error details
    let errorDetail: string | undefined;
    let rawBody: string | undefined;

    try {
      const contentType = res.headers.get("content-type");
      if (contentType?.includes("application/json")) {
        rawBody = await res.text();
        const body = JSON.parse(rawBody) as { detail?: string };
        errorDetail = body.detail;
      } else {
        // Non-JSON response
        rawBody = await res.text();
        errorDetail = rawBody;
      }
    } catch (parseError) {
      // JSON parsing failed
      console.error(`Failed to parse error response from ${path}:`, {
        status: res.status,
        statusText: res.statusText,
        rawBody,
        parseError:
          parseError instanceof Error ? parseError.message : String(parseError),
      });

      errorDetail = "The server returned an invalid response.";
    }

    const friendlyMessage = getFriendlyErrorMessage(res.status, errorDetail);

    // Log detailed error information for debugging
    console.error(`API Error [${res.status}] ${path}:`, {
      status: res.status,
      statusText: res.statusText,
      detail: errorDetail,
      friendlyMessage,
    });

    throw new ApiError(res.status, friendlyMessage, errorDetail);
  }

  // Parse successful response
  try {
    const data = await res.json();
    return data as T;
  } catch (parseError) {
    console.error(`Failed to parse successful response from ${path}:`, {
      status: res.status,
      parseError:
        parseError instanceof Error ? parseError.message : String(parseError),
    });

    // Throw a user-friendly error that matches the server error pattern
    throw new Error(
      "The server encountered an error processing your request. The response format was invalid.",
    );
  }
}

function authHeaders(token: string): HeadersInit {
  return { Authorization: `Bearer ${token}` };
}

// ─── Types ───────────────────────────────────────────────────────────────────

export interface Token {
  access_token: string;
  token_type: string;
}

export interface QueryFilter {
  column: string;
  op: "eq" | "ne" | "in" | "gt" | "lt" | "gte" | "lte";
  value: string | number | (string | number)[];
}

export interface QueryOptionItem {
  value: string;
  values?: string[];
  scope?: "shared" | "focus_only";
}

export interface VariableMetadata {
  min?: number;
  max?: number;
}

export interface QueryOptions {
  variables: string[];
  waves: string[];
  aggregations: QueryOptionItem[];
  filters: QueryOptionItem[];
  metadata: Record<string, VariableMetadata>;
}

export type ApiKeyStatus = "unclaimed" | "active" | "expired" | "revoked";

export interface ApiKey {
  id: number;
  email: string | null;
  name: string | null;
  notes: string | null;
  status: ApiKeyStatus;
  short_code: string | null;
  created_by: string | null;
  created_at: string;
  claimed_at: string | null;
  expires_at: string | null;
  revoked_at: string | null;
  last_used_at: string | null;
  use_count: number;
}

export interface ApiKeyCreate {
  email: string;
  name?: string | null;
  notes?: string | null;
  expires_in_days?: number | null;
}

export interface ApiKeyClaimed {
  key: string;
  expires_at: string | null;
}

export interface Vintage {
  prefix: string;
  created_at: string;
  dataset_version: string;
  row_count: number;
  created_by_username: string | null;
}

export interface AuditEvent {
  id: number;
  ts: string;
  actor: string;
  action: string;
  status_code: number | null;
  details: Record<string, unknown> | null;
}

/** WHO / WHAT are case-insensitive substrings; since/until are ISO instants. */
export interface AuditFilters {
  who?: string;
  what?: string;
  since?: string;
  until?: string;
  limit?: number;
  /** Next page: the id of the last event already shown. */
  before_id?: number;
}

export interface User {
  id: number;
  username: string;
  school_ids: number[];
  school_names: string[];
  is_active: boolean;
  is_admin: boolean;
  email: string | null;
}

export interface UserCreate {
  email: string;
  school_ids: number[];
  is_admin?: boolean;
}

export interface UserUpdate {
  school_ids?: number[];
  is_active?: boolean;
  is_admin?: boolean;
}

// ─── Auth ────────────────────────────────────────────────────────────────────

/**
 * Demo-mode login (only reachable when the API has GLOW_DEMO_MODE on).
 * Mints a local HS256 token for the given role without a real OIDC provider.
 */
export async function demoLogin(
  role: "admin" | "school",
  schoolId?: number,
): Promise<Token> {
  return apiFetch<Token>("/demo/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ role, school_id: schoolId ?? null }),
  });
}

export interface DemoSchool {
  id: number;
  name: string;
}

export interface DemoInfo {
  schools: DemoSchool[];
}

/** Demo-mode only: public list of seeded schools (for login hints). */
export async function demoInfo(): Promise<DemoInfo> {
  return apiFetch<DemoInfo>("/demo/info");
}

/** Demo-mode only: wipe and reseed the demo data. */
export async function demoReset(): Promise<void> {
  // 204 No Content, so apiFetch (which parses JSON) doesn't apply.
  const res = await fetch(`${API_BASE}/demo/reset`, { method: "POST" });
  if (!res.ok) throw new ApiError(res.status, "Demo reset failed");
}

/**
 * Token response from the OIDC provider's token_endpoint (not our API -
 * apiFetch/API_BASE don't apply here). The API verifies the ID token (`aud`,
 * `email` and friends are ID-token claims), so callers must send `id_token`
 * as the bearer token to our API, not `access_token`.
 */
export interface OidcTokens {
  id_token: string;
  access_token: string;
  token_type: string;
  expires_in: number;
}

export async function exchangeCodeForToken(
  code: string,
  redirectUri: string,
  codeVerifier: string,
): Promise<OidcTokens> {
  const body = new URLSearchParams({
    grant_type: "authorization_code",
    client_id: OIDC_CLIENT_ID,
    code,
    redirect_uri: redirectUri,
    code_verifier: codeVerifier,
  });
  const { token_endpoint } = await getOidcEndpoints(OIDC_ISSUER);
  const res = await fetch(token_endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: body.toString(),
  });
  if (!res.ok) {
    let detail: string | undefined;
    try {
      const j = (await res.json()) as {
        error?: string;
        error_description?: string;
      };
      detail = j.error_description ?? j.error;
    } catch {
      // ignore - fall through to generic message below
    }
    throw new ApiError(
      res.status,
      detail ?? "Failed to exchange authorization code",
      detail,
    );
  }
  return res.json() as Promise<OidcTokens>;
}

export async function getMe(token: string): Promise<User> {
  return apiFetch<User>("/admin/me", { headers: authHeaders(token) });
}

// ─── New /me Endpoint ────────────────────────────────────────────────────────

export interface SchoolSummary {
  id: number;
  name: string;
}

export interface MeAnonymous {
  kind: "anonymous";
}

export interface MeAuthenticated {
  kind: "authenticated";
  id: number;
  username: string;
  is_admin: boolean;
  schools: SchoolSummary[];
}

/** Valid token, but the person is not a pre-registered GLOW user. */
export interface MeNoAccess {
  kind: "no_access";
}

export type MeResponse = MeAnonymous | MeAuthenticated | MeNoAccess;

/**
 * Get current user identity (works for both anonymous and authenticated users).
 * Returns anonymous response if no token provided or token is invalid.
 */
export async function me(token?: string): Promise<MeResponse> {
  const options: RequestInit = token ? { headers: authHeaders(token) } : {};
  try {
    return await apiFetch<MeResponse>("/me", options);
  } catch (error) {
    if (
      error instanceof ApiError &&
      error.status === 403 &&
      error.detail === "no_access"
    ) {
      return { kind: "no_access" };
    }
    // If authentication fails, return anonymous
    if (
      error instanceof ApiError &&
      (error.status === 401 || error.status === 403)
    ) {
      return { kind: "anonymous" };
    }
    throw error;
  }
}

// ─── New /dimensions Endpoint ────────────────────────────────────────────────

export interface DimensionDefinition {
  key: string;
  type: "string" | "number";
}

export interface VariableDefinition {
  key: string;
  raw_key?: string | null;
  form_id?: string | null;
}

export interface DimensionsResponse {
  school_id?: number;
  variables: VariableDefinition[];
  dimensions: DimensionDefinition[];
}

/**
 * Get available variables and dimensions for querying.
 * - No school_id: returns dataset-level dimensions (public, no auth required)
 * - With school_id: returns school-specific dimensions (requires auth for that school)
 */
export async function getDimensions(params: {
  school_id?: number;
  token?: string;
}): Promise<DimensionsResponse> {
  const { school_id, token } = params;
  const queryParams = school_id ? `?school_id=${school_id}` : "";
  const options: RequestInit = token ? { headers: authHeaders(token) } : {};

  return apiFetch<DimensionsResponse>(`/dimensions${queryParams}`, options);
}

// ─── Publication status ──────────────────────────────────────────────────────

export interface VintageStatus {
  available: boolean;
  created_at: string | null;
}

/**
 * Whether any data has been published (a vintage cut) yet. Public. Checked
 * before /dimensions or /query, which both 503 until there is one.
 */
export async function getVintageStatus(): Promise<VintageStatus> {
  return apiFetch<VintageStatus>("/query/vintage");
}

/** Distinct students per period; null where below the minimum to show. */
export type PeriodCounts = Record<string, number | null>;

/**
 * Live (unpublished) collection counts. School-scoped with a school_id
 * (requires auth for that school), dataset-wide without.
 */
export async function getQueryCounts(params: {
  school_id?: number;
  token?: string;
}): Promise<PeriodCounts> {
  const { school_id, token } = params;
  const queryParams = school_id ? `?school_id=${school_id}` : "";
  const options: RequestInit = token ? { headers: authHeaders(token) } : {};
  const body = await apiFetch<{ counts: PeriodCounts }>(
    `/query/counts${queryParams}`,
    options,
  );
  return body.counts;
}

// ─── Data ────────────────────────────────────────────────────────────────────

// Legacy /data endpoints removed - use query_options from /schools instead

// ─── Queries ─────────────────────────────────────────────────────────────────

// Legacy /query/catalog endpoint removed - use query_options from /schools instead

// ─── Health ───────────────────────────────────────────────────────────────────

export interface HealthResponse {
  status: string;
  version: string;
}

/** Returns the API health status including version info. */
export async function checkHealth(): Promise<HealthResponse | null> {
  try {
    const res = await fetch(`${API_BASE}/health`, {
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) return null;
    return res.json() as Promise<HealthResponse>;
  } catch {
    return null;
  }
}

// ─── Admin ───────────────────────────────────────────────────────────────────

export async function listUsers(token: string): Promise<User[]> {
  return apiFetch<User[]>("/admin/users", { headers: authHeaders(token) });
}

export async function createUser(
  token: string,
  data: UserCreate,
): Promise<User> {
  return apiFetch<User>("/admin/users", {
    method: "POST",
    headers: { ...authHeaders(token), "Content-Type": "application/json" },
    body: JSON.stringify(data),
  });
}

export async function updateUser(
  token: string,
  id: number,
  data: UserUpdate,
): Promise<User> {
  return apiFetch<User>(`/admin/users/${id}`, {
    method: "PUT",
    headers: { ...authHeaders(token), "Content-Type": "application/json" },
    body: JSON.stringify(data),
  });
}

export async function listApiKeys(token: string): Promise<ApiKey[]> {
  return apiFetch<ApiKey[]>("/admin/api-keys", { headers: authHeaders(token) });
}

export async function createApiKey(
  token: string,
  data: ApiKeyCreate,
): Promise<ApiKey> {
  return apiFetch<ApiKey>("/admin/api-keys", {
    method: "POST",
    headers: { ...authHeaders(token), "Content-Type": "application/json" },
    body: JSON.stringify(data),
  });
}

export async function regenerateApiKey(
  token: string,
  id: number,
): Promise<ApiKey> {
  return apiFetch<ApiKey>(`/admin/api-keys/${id}/regenerate`, {
    method: "POST",
    headers: authHeaders(token),
  });
}

/** Unauthenticated: the one-time claim token from the emailed link is the
 * credential. Returns the raw key - the only time it is ever shown. */
export async function claimApiKey(claimToken: string): Promise<ApiKeyClaimed> {
  return apiFetch<ApiKeyClaimed>("/api-keys/claim", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ token: claimToken }),
  });
}

/** Absolute URL, for showing users the curl that revokes their own key. */
export const API_KEY_SELF_URL = `${API_BASE}/api-keys/self`;

export async function revokeApiKey(token: string, id: number): Promise<void> {
  const res = await fetch(`${API_BASE}/admin/api-keys/${id}`, {
    method: "DELETE",
    headers: authHeaders(token),
  });
  if (!res.ok) throw new ApiError(res.status, "Failed to revoke API key");
}

export const API_KEY_ENDPOINTS = {
  export: "/export",
  counts: "/export/counts",
  raw: "/demo/export/raw",
} as const;
export type ApiKeyEndpoint = keyof typeof API_KEY_ENDPOINTS;

export function apiKeyEndpointUrl(endpoint: ApiKeyEndpoint): string {
  return `${API_BASE}${API_KEY_ENDPOINTS[endpoint]}`;
}

export interface ApiKeyTryResult {
  status: number;
  statusText: string;
  ms: number;
  body: string;
}

/** Raw call for the key tester: unlike apiFetch, non-2xx is a result to
 * show, not an error to throw. */
export async function tryApiKey(
  key: string,
  endpoint: ApiKeyEndpoint,
): Promise<ApiKeyTryResult> {
  const started = performance.now();
  const res = await fetch(apiKeyEndpointUrl(endpoint), {
    headers: { "X-API-Key": key },
  });
  const text = await res.text();
  let body = text;
  try {
    body = JSON.stringify(JSON.parse(text), null, 2);
  } catch {
    // not JSON - show as-is
  }
  return {
    status: res.status,
    statusText: res.statusText,
    ms: Math.round(performance.now() - started),
    body,
  };
}

export async function fetchWithApiKey(
  key: string,
  endpoint: ApiKeyEndpoint,
): Promise<unknown> {
  return apiFetch<unknown>(API_KEY_ENDPOINTS[endpoint], {
    headers: { "X-API-Key": key },
  });
}

export async function listVintages(token: string): Promise<Vintage[]> {
  return apiFetch<Vintage[]>("/admin/vintages", {
    headers: authHeaders(token),
  });
}

export interface UnknownSchools {
  total: number;
  schools: { odk_school_id: string; count: number }[];
}

export async function getUnknownSchools(
  token: string,
): Promise<UnknownSchools> {
  return apiFetch<UnknownSchools>("/admin/unknown-schools", {
    headers: authHeaders(token),
  });
}

function auditQuery(filters: AuditFilters): string {
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(filters)) {
    if (v !== undefined && v !== "") params.set(k, String(v));
  }
  const qs = params.toString();
  return qs ? `?${qs}` : "";
}

export async function listAuditEvents(
  token: string,
  filters: AuditFilters = {},
): Promise<AuditEvent[]> {
  return apiFetch<AuditEvent[]>(`/admin/audit${auditQuery(filters)}`, {
    headers: authHeaders(token),
  });
}

/** Every event matching the filters (no paging), as a JSON Lines file. */
export async function exportAuditEvents(
  token: string,
  filters: AuditFilters = {},
): Promise<Blob> {
  const res = await fetch(
    `${API_BASE}/admin/audit/export${auditQuery(filters)}`,
    { headers: authHeaders(token) },
  );
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { detail?: string };
    throw new ApiError(
      res.status,
      getFriendlyErrorMessage(res.status, body.detail),
      body.detail,
    );
  }
  return res.blob();
}

export async function cutVintage(token: string): Promise<Vintage> {
  return apiFetch<Vintage>("/admin/vintages", {
    method: "POST",
    headers: authHeaders(token),
  });
}

export async function deleteUser(token: string, id: number): Promise<void> {
  const res = await fetch(`${API_BASE}/admin/users/${id}`, {
    method: "DELETE",
    headers: authHeaders(token),
  });
  if (!res.ok && res.status !== 204) {
    try {
      const j = (await res.json()) as { detail?: string };
      throw new ApiError(res.status, j.detail ?? res.statusText);
    } catch (parseError) {
      // If JSON parsing fails, throw a generic delete error
      if (parseError instanceof ApiError) throw parseError;
      throw new ApiError(res.status, "Failed to delete user");
    }
  }
}

// ─── Safe Query (with blanket suppression) ──────────────────────────────────

export interface School {
  id: number;
  name: string;
  size: string | null;
  category: string | null;
  /** Generated school ID, read-only; admins give it to the school. */
  odk_school_id: string | null;
  geographical_neighbor_ids: number[];
  statistical_neighbor_ids: number[];
  query_options?: QueryOptions;
}

export interface QueryRequest {
  school_id: number;
  variable: string;
  waves: string[];
  aggregations: string[];
  filters: Record<string, (string | number)[]>;
  include_neighbors?: boolean;
  neighbor_type?: "geographical" | "statistical";
}

export interface QueryResultForWave {
  suppressed: boolean;
  suppression_message: string | null;
  results: Record<string, unknown>[] | null;
}

export interface QueryResult {
  school_id: number;
  results: Record<string, QueryResultForWave>;
}

export interface QueryResponse {
  focus_school: QueryResult;
  neighbors: QueryResult[];
  variable: string;
  waves: string[];
  aggregations: string[];
  filters: Record<string, (string | number)[]>;
}

export async function listSchools(token: string): Promise<School[]> {
  return apiFetch<School[]>("/schools", { headers: authHeaders(token) });
}

export async function query(
  token: string,
  request: QueryRequest,
): Promise<QueryResponse> {
  return apiFetch<QueryResponse>("/query", {
    method: "POST",
    headers: { ...authHeaders(token), "Content-Type": "application/json" },
    body: JSON.stringify(request),
  });
}

// ─── New Period-Based GET /query Endpoint ────────────────────────────────────

export interface CanonicalQuery {
  school_id?: number;
  variables: string[];
  dimensions: string[];
  variable_prefixes: string[];
}

export interface PeriodSliceCell {
  mean?: number;
  n: number;
  [key: string]: unknown; // Dynamic coordinate fields
}

export interface PeriodSlice {
  suppressed: boolean;
  suppression_reason?: "small-n" | "incompatible-version";
  notes?: "values-rescaled"[];
  question_versions?: Record<string, number>;
  cells?: PeriodSliceCell[];
}

export interface VariableSlice {
  variable: string;
  periods: Record<string, PeriodSlice>; // period_id -> PeriodSlice
}

export interface NewQueryResponse {
  query: CanonicalQuery;
  dimensions: string[];
  periods: string[]; // Observed period IDs in chronological order
  variables: VariableSlice[];
}

export interface QueryParams {
  v?: string[]; // Variable names (repeatable)
  d?: string[]; // Dimension names (repeatable)
  variable_prefix?: string[]; // Variable prefixes (repeatable)
  school_id?: number; // Optional school ID for school-scoped query
  token?: string; // Optional token (required for school-scoped queries)
}

/**
 * Execute a new period-oriented multi-variable query.
 *
 * This endpoint supports:
 * - Dataset-scoped queries (no school_id, anonymous access OK)
 * - School-scoped queries (with school_id, requires authorization)
 * - Variable selection via 'v' params or 'variable_prefix' params
 * - Dimension selection via 'd' params
 * - Period-organized results with independent suppression per period
 * - ETag-based caching with If-None-Match support
 */
export async function queryPeriodBased(
  params: QueryParams,
): Promise<NewQueryResponse> {
  const { v = [], d = [], variable_prefix = [], school_id, token } = params;

  // Build query string with repeated parameters
  const queryParts: string[] = [];
  v.forEach((variable) => queryParts.push(`v=${encodeURIComponent(variable)}`));
  d.forEach((dimension) =>
    queryParts.push(`d=${encodeURIComponent(dimension)}`),
  );
  variable_prefix.forEach((prefix) =>
    queryParts.push(`variable_prefix=${encodeURIComponent(prefix)}`),
  );
  if (school_id !== undefined) {
    queryParts.push(`school_id=${school_id}`);
  }

  const queryString = queryParts.length > 0 ? `?${queryParts.join("&")}` : "";
  const options: RequestInit = token ? { headers: authHeaders(token) } : {};

  return apiFetch<NewQueryResponse>(`/query${queryString}`, options);
}

// ─── Student logins ──────────────────────────────────────────────────────────

export interface StudentIdPrefix {
  prefix: string;
  odk_school_id: string;
}

/** Why reserving a student ID prefix failed; `at` feeds the support code. */
export class PrefixError extends Error {
  at = new Date();
  constructor(
    public kind: "network" | "session" | "forbidden" | "server",
    public status?: number,
  ) {
    super(`prefix-fetch ${status ?? kind}`);
    this.name = "PrefixError";
  }
}

export async function reserveStudentIdPrefix(
  schoolId: number,
  token: string,
): Promise<StudentIdPrefix> {
  try {
    return await apiFetch<StudentIdPrefix>(
      `/schools/${schoolId}/student-id-prefixes`,
      { method: "POST", headers: authHeaders(token) },
    );
  } catch (e) {
    if (e instanceof ApiError)
      throw new PrefixError(
        e.status === 401
          ? "session"
          : e.status === 403
            ? "forbidden"
            : "server",
        e.status,
      );
    // fetch rejects with TypeError when the server cannot be reached
    if (e instanceof TypeError) throw new PrefixError("network");
    throw new PrefixError("server");
  }
}

// ─── Public surveys ──────────────────────────────────────────────────────────

export interface Survey {
  form_id: string;
  title: string;
}

export interface SurveyListResponse {
  school: string;
  surveys: Survey[];
}

export interface SurveyLink extends Survey {
  url: string;
}

/** Unauthenticated. Sends only the school ID: student IDs never reach the API. */
export async function getSurveys(school: string): Promise<SurveyListResponse> {
  return apiFetch<SurveyListResponse>(
    `/surveys?school=${encodeURIComponent(school)}`,
  );
}

/** Unauthenticated; school ID and form ID only, like getSurveys. */
export async function getSurveyLink(
  formId: string,
  school: string,
): Promise<SurveyLink> {
  return apiFetch<SurveyLink>(
    `/surveys/${encodeURIComponent(formId)}/link?school=${encodeURIComponent(school)}`,
  );
}
