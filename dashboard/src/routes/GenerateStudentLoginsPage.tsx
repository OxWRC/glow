import { useMemo, useRef, useState } from "react";
import { useParams } from "react-router-dom";
import { useAuth } from "../auth/AuthContext";
import { PrefixError, reserveStudentIdPrefix } from "../lib/api";
import { createI18n, availableLocales, type Locale } from "../lib/i18n";
import { generateStudentIds } from "../lib/studentIds";
import { LoginSheet, type LoginStudent } from "../lib/components/LoginSheet";
import { PrefixErrorAlert } from "../lib/components/PrefixErrorAlert";
import { StudentListEditor } from "../lib/components/StudentListEditor";

const HELP_KEYS = ["add", "save", "give", "nextYear"] as const;
const HELP_NOTES = ["noCopy", "lostBefore", "lostAfter"] as const;

export function GenerateStudentLoginsPage() {
  const { locale: localeParam } = useParams<{ locale: string }>();
  const locale: Locale = availableLocales.includes(localeParam as Locale)
    ? (localeParam as Locale)
    : "en";
  const { t } = useMemo(() => createI18n(locale), [locale]);
  const { token, identity } = useAuth();

  const [names, setNames] = useState<string[]>([]);
  const [schoolId, setSchoolId] = useState<number | null>(null);
  const confirm = useRef<HTMLDialogElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<PrefixError | null>(null);
  // Kept in memory only: names and IDs must never reach storage or the API.
  const [sheet, setSheet] = useState<{
    schoolId: string;
    students: LoginStudent[];
    generatedAt: Date;
  } | null>(null);

  if (
    identity?.kind !== "authenticated" ||
    identity.is_admin ||
    !token ||
    identity.schools.length === 0
  )
    return (
      <main className="mx-auto max-w-3xl p-6">
        <h1 className="text-2xl font-bold">{t("studentLogins.title")}</h1>
        <p className="mt-4">{t("studentLogins.notAllowed")}</p>
      </main>
    );

  const schools = identity.schools;
  const chosen = schoolId ?? schools[0].id;
  const listed = names.filter((n) => n.trim());

  async function generate() {
    setBusy(true);
    try {
      const { prefix, odk_school_id } = await reserveStudentIdPrefix(
        chosen,
        token!,
      );
      const ids = generateStudentIds(prefix, listed.length);
      setError(null);
      setSheet({
        schoolId: odk_school_id,
        students: listed.map((name, i) => ({ name, id: ids[i] })),
        generatedAt: new Date(),
      });
    } catch (e) {
      setError(e instanceof PrefixError ? e : new PrefixError("server"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="mx-auto max-w-3xl p-6">
      {sheet ? (
        <>
          <div className="print:hidden mb-4">
            <button
              type="button"
              className="btn-secondary"
              onClick={() => confirm.current?.showModal()}
            >
              {t("studentLogins.startOver")}
            </button>
          </div>
          <dialog
            ref={confirm}
            aria-labelledby="start-over-title"
            className="m-auto max-w-md rounded p-4"
          >
            <h2 id="start-over-title" className="font-bold">
              {t("studentLogins.startOverTitle")}
            </h2>
            <p className="my-2">{t("studentLogins.startOverWarning")}</p>
            <div className="flex gap-2">
              <button
                type="button"
                className="btn-primary"
                onClick={() => {
                  confirm.current?.close();
                  setSheet(null);
                }}
              >
                {t("studentLogins.startOverConfirm")}
              </button>
              <button
                type="button"
                className="btn-secondary"
                onClick={() => confirm.current?.close()}
              >
                {t("studentLogins.startOverCancel")}
              </button>
            </div>
          </dialog>
          <LoginSheet
            {...sheet}
            surveysUrl={`${window.location.origin}/${locale}/surveys`}
            locale={locale}
          />
        </>
      ) : (
        <div>
          <h1 className="text-2xl font-bold">{t("studentLogins.title")}</h1>
          <details open className="my-4 text-sm">
            <summary className="cursor-pointer font-bold">
              {t("studentLogins.help.title")}
            </summary>
            <ol className="my-2 list-decimal pl-5">
              {HELP_KEYS.map((k) => (
                <li key={k}>{t(`studentLogins.help.${k}`)}</li>
              ))}
            </ol>
            {HELP_NOTES.map((k) => (
              <p key={k} className="my-1">
                {t(`studentLogins.help.${k}`)}
              </p>
            ))}
          </details>
          <form
            className="flex flex-col gap-4"
            onSubmit={(e) => {
              e.preventDefault();
              void generate();
            }}
          >
            <div>
              <label
                htmlFor="student-school"
                className="block text-sm font-semibold"
              >
                {t("studentLogins.school")}
              </label>
              {schools.length > 1 ? (
                <select
                  id="student-school"
                  value={chosen}
                  onChange={(e) => setSchoolId(Number(e.target.value))}
                  className="rounded border border-gray-300 p-1"
                >
                  {schools.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </select>
              ) : (
                <output id="student-school">{schools[0].name}</output>
              )}
            </div>
            <StudentListEditor
              names={names}
              onChange={setNames}
              locale={locale}
            />
            {error && (
              <PrefixErrorAlert
                error={error}
                onRetry={() => void generate()}
                locale={locale}
                busy={busy}
              />
            )}
            <button
              type="submit"
              className="btn-primary self-start"
              disabled={listed.length === 0 || busy}
            >
              {busy
                ? t("studentLogins.generating")
                : t("studentLogins.generate")}
            </button>
          </form>
        </div>
      )}
    </main>
  );
}
