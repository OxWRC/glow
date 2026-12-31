import { useEffect, useMemo, useState } from "react";
import type { FormEvent } from "react";
import { useLocation, useNavigate, useParams } from "react-router-dom";
import {
  getSurveyLink,
  getSurveys,
  listSchools,
  ApiError,
  type Survey,
} from "../lib/api";
import { useAuth } from "../auth/AuthContext";
import { availableLocales, createI18n, type Locale } from "../lib/i18n";
import { IdInput, IdText } from "../lib/components/IdText";
import { isValid, normaliseId } from "../lib/studentIds";

export function parseSurveyFragment(hash: string): {
  school?: string;
  uid?: string;
} {
  const p = new URLSearchParams(hash.replace(/^#/, ""));
  return {
    ...(p.has("school") && { school: p.get("school")! }),
    ...(p.has("uid") && { uid: p.get("uid")! }),
  };
}

/** `url` already carries `?st=…`, so only fall back to `?` if it has none. */
export function withPrefill(url: string, school: string, uid: string): string {
  const q = `${encodeURIComponent("d[/data/uid]")}=${encodeURIComponent(uid)}&${encodeURIComponent("d[/data/school]")}=${encodeURIComponent(school)}`;
  return `${url}${url.includes("?") ? "&" : "?"}${q}`;
}

/** Check character plus the lengths the ODK forms enforce. */
const ID_LENGTHS = { school: [4, 4], uid: [6, 9] } as const;
function idOk(v: string, name: keyof typeof ID_LENGTHS): boolean {
  const [min, max] = ID_LENGTHS[name];
  return v.length >= min && v.length <= max && isValid(v);
}

type Result =
  | { key: string; kind: "ok"; surveys: Survey[] }
  | { key: string; kind: "unknown" | "unavailable" };

export function SurveysPage() {
  // Keyed on the fragment: a new QR scan (shared tablet) must never keep the
  // previous student's IDs.
  const { hash } = useLocation();
  return <Surveys key={hash} hash={hash} />;
}

function Surveys({ hash }: { hash: string }) {
  const { locale: localeParam } = useParams<{ locale: string }>();
  const locale: Locale = availableLocales.includes(localeParam as Locale)
    ? (localeParam as Locale)
    : "en";
  const { t } = useMemo(() => createI18n(locale), [locale]);
  const navigate = useNavigate();

  const initial = useMemo(() => parseSurveyFragment(hash), [hash]);
  const [school, setSchool] = useState(initial.school ?? "");
  const [uid, setUid] = useState(initial.uid ?? "");
  // What was last submitted (or arrived in the fragment); errors show only after this.
  const [attempt, setAttempt] = useState<{
    school: string;
    uid: string;
  } | null>(
    initial.school !== undefined || initial.uid !== undefined
      ? { school: initial.school ?? "", uid: initial.uid ?? "" }
      : null,
  );
  const [result, setResult] = useState<Result | null>(null);
  const [retries, setRetries] = useState(0);

  // Signed-in staff get their schools' IDs as suggestions. The page stays
  // public: no token, or a failed (e.g. expired) one, just means no list.
  const { token } = useAuth();
  const [mySchools, setMySchools] = useState<{ id: string; name: string }[]>(
    [],
  );
  useEffect(() => {
    if (!token) return;
    let stale = false;
    listSchools(token)
      .then(
        (all) =>
          !stale &&
          setMySchools(
            all.flatMap((x) =>
              x.odk_school_id ? [{ id: x.odk_school_id, name: x.name }] : [],
            ),
          ),
      )
      .catch(() => {});
    return () => {
      stale = true;
    };
  }, [token]);
  // Browsers filter a datalist on its values, so each value carries the name
  // too (type either); choosing one puts just the ID in the field.
  const suggestion = (x: { id: string; name: string }) => `${x.id} — ${x.name}`;
  const pickSchool = (v: string) =>
    mySchools.find((x) => suggestion(x) === v)?.id ?? v;

  const s = attempt ? normaliseId(attempt.school) : "";
  const u = attempt ? normaliseId(attempt.uid) : "";
  const errorOf = (v: string, name: "school" | "uid") =>
    !attempt
      ? null
      : v === ""
        ? t(`surveys.error.${name}Required`)
        : idOk(v, name)
          ? null
          : t(`surveys.error.${name}Invalid`);
  const schoolError = errorOf(s, "school");
  const uidError = errorOf(u, "uid");
  const ready = attempt !== null && !schoolError && !uidError;
  const key = `${s}|${retries}`;

  useEffect(() => {
    if (!ready) return;
    let stale = false;
    getSurveys(s)
      .then((r) => !stale && setResult({ key, kind: "ok", surveys: r.surveys }))
      .catch(
        (e) =>
          !stale &&
          setResult({
            key,
            kind:
              e instanceof ApiError && e.status === 404
                ? "unknown"
                : "unavailable",
          }),
      );
    return () => {
      stale = true;
    };
    // key covers s and retries; ready gates the fetch.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, key]);

  useEffect(() => {
    document.title = t("surveys.title");
  }, [t]);

  function submit(e: FormEvent) {
    e.preventDefault();
    const next = { school: normaliseId(school), uid: normaliseId(uid) };
    setSchool(next.school);
    setUid(next.uid);
    setAttempt(next);
    if (idOk(next.school, "school") && idOk(next.uid, "uid")) {
      // Fragment, not query: it is never sent to a server. Through the router
      // so the remount (key) starts from the same IDs.
      navigate({ hash: `#${new URLSearchParams(next)}` }, { replace: true });
    }
  }

  const current = ready && result?.key === key ? result : null;

  return (
    <div className="mx-auto max-w-xl p-6">
      <h1 className="text-2xl font-bold">{t("surveys.title")}</h1>
      {ready ? (
        <>
          <p className="mt-4">
            {t("surveys.schoolId")}: <IdText value={s} />
            <br />
            {t("surveys.studentId")}: <IdText value={u} />
          </p>
          {current === null && <p className="mt-4">{t("surveys.loading")}</p>}
          {current?.kind === "ok" && (
            <ul aria-label={t("surveys.list")} className="mt-4 space-y-3">
              {current.surveys.map((x) => (
                <SurveyRow
                  key={x.form_id}
                  survey={x}
                  school={s}
                  uid={u}
                  t={t}
                />
              ))}
            </ul>
          )}
          {current?.kind === "unknown" && (
            <p role="alert" className="mt-4">
              {t("surveys.unknownSchool")}
            </p>
          )}
          {current?.kind === "unavailable" && (
            <div role="alert" className="mt-4">
              <p>{t("surveys.unavailable")}</p>
              <button
                type="button"
                className="btn-secondary mt-2"
                onClick={() => setRetries((n) => n + 1)}
              >
                {t("surveys.retry")}
              </button>
            </div>
          )}
          <p className="mt-6">
            <button
              type="button"
              className="btn-secondary"
              onClick={() => {
                // Fields keep the IDs, so changing one is easy; the fragment
                // stays until the next submit (clearing it remounts empty).
                setAttempt(null);
                setResult(null);
              }}
            >
              {t("surveys.change")}
            </button>
          </p>
        </>
      ) : (
        <form onSubmit={submit} noValidate className="mt-4 space-y-4">
          <p>{t("surveys.intro")}</p>
          {(
            [
              ["school", "schoolId", school, setSchool, schoolError],
              ["uid", "studentId", uid, setUid, uidError],
            ] as const
          ).map(([id, label, value, set, error]) => (
            <div key={id}>
              <label htmlFor={`surveys-${id}`} className="block font-semibold">
                {t(`surveys.${label}`)}
              </label>
              <IdInput
                id={`surveys-${id}`}
                value={value}
                onChange={(e) => set(pickSchool(e.target.value))}
                aria-invalid={error ? true : undefined}
                aria-describedby={error ? `surveys-${id}-error` : undefined}
                list={
                  id === "school" && mySchools.length > 0
                    ? "surveys-school-options"
                    : undefined
                }
                className="mt-1 w-full rounded-md border border-gray-300 p-2"
              />
              {error && (
                <p
                  id={`surveys-${id}-error`}
                  className="mt-1 text-sm text-red-700"
                >
                  {error}
                </p>
              )}
            </div>
          ))}
          {mySchools.length > 0 && (
            <datalist
              id="surveys-school-options"
              aria-label={t("surveys.yourSchools")}
            >
              {mySchools.map((x) => (
                <option key={x.id} value={suggestion(x)} />
              ))}
            </datalist>
          )}
          <button type="submit" className="btn-primary">
            {t("surveys.submit")}
          </button>
        </form>
      )}
    </div>
  );
}

/** One survey: fetches its own link so a slow or broken form holds up no other. */
function SurveyRow({
  survey,
  school,
  uid,
  t,
}: {
  survey: Survey;
  school: string;
  uid: string;
  t: ReturnType<typeof createI18n>["t"];
}) {
  const [tries, setTries] = useState(0);
  // url null = unavailable; tagged with the try so a retry shows loading again.
  const [link, setLink] = useState<{
    tries: number;
    title: string;
    url: string | null;
  } | null>(null);

  useEffect(() => {
    let stale = false;
    getSurveyLink(survey.form_id, school)
      .then((r) => !stale && setLink({ tries, title: r.title, url: r.url }))
      .catch(
        () => !stale && setLink({ tries, title: survey.title, url: null }),
      );
    return () => {
      stale = true;
    };
  }, [survey, school, tries]);

  const current = link?.tries === tries ? link : null;
  const title = current?.title ?? survey.title;
  return (
    <li className="flex items-center justify-between gap-4 rounded-md border border-gray-200 bg-white p-4">
      <span className="font-semibold">{title}</span>
      <div aria-live="polite">
        {current === null ? (
          <span>{t("surveys.linkLoading")}</span>
        ) : current.url !== null ? (
          <a
            className="btn-primary"
            href={withPrefill(current.url, school, uid)}
            aria-label={t("surveys.startNamed", { title })}
          >
            {t("surveys.start")}
          </a>
        ) : (
          <span className="flex items-center gap-2">
            <span>{t("surveys.linkUnavailable")}</span>
            <span>{t("surveys.linkUnavailableHint")}</span>
            <button
              type="button"
              className="btn-secondary"
              aria-label={t("surveys.retryNamed", { title })}
              onClick={() => setTries((n) => n + 1)}
            >
              {t("surveys.retry")}
            </button>
          </span>
        )}
      </div>
    </li>
  );
}
