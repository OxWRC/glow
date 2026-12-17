import { useEffect, useMemo, useState } from "react";
import { getUnknownSchools, type UnknownSchools } from "../api";
import { createI18n, type Locale } from "../i18n";
import { IdText } from "./IdText";

const TH =
  "px-6 py-3 text-left font-semibold text-gray-600 uppercase tracking-wider text-xs";

export function UnknownSchoolsPanel({
  token,
  locale,
}: {
  token: string;
  locale: Locale;
}) {
  const t = useMemo(() => createI18n(locale).t, [locale]);
  const [data, setData] = useState<UnknownSchools | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  useEffect(() => {
    getUnknownSchools(token).then(setData, (e: unknown) =>
      setLoadError(e instanceof Error ? e.message : String(e)),
    );
  }, [token]);

  return (
    <section
      id="unknown-schools"
      aria-labelledby="unknown-schools-heading"
      className="space-y-4"
    >
      <div>
        <h2 id="unknown-schools-heading" className="text-lg font-semibold">
          {t("unknownSchools.title")}
        </h2>
        <p className="text-gray-500 mt-1">{t("unknownSchools.subtitle")}</p>
      </div>

      {data === null ? (
        loadError ? (
          <p
            role="alert"
            className="card bg-red-50 border-red-200 text-red-700"
          >
            {t("unknownSchools.loadFailed", { error: loadError })}
          </p>
        ) : (
          <p className="card text-gray-400">{t("unknownSchools.loading")}</p>
        )
      ) : data.total === 0 ? (
        <p className="card text-gray-400">{t("unknownSchools.none")}</p>
      ) : (
        <>
          <p>{t("unknownSchools.total", { count: data.total })}</p>
          <div className="card p-0 overflow-x-auto">
            <table className="min-w-full divide-y divide-gray-200 text-sm">
              <thead className="bg-gray-50">
                <tr>
                  <th scope="col" className={TH}>
                    {t("unknownSchools.schoolId")}
                  </th>
                  <th scope="col" className={TH}>
                    {t("unknownSchools.count")}
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100 bg-white">
                {data.schools.map((s) => (
                  <tr key={s.odk_school_id}>
                    <td className="px-6 py-4">
                      {s.odk_school_id ? (
                        <IdText value={s.odk_school_id} />
                      ) : (
                        t("unknownSchools.blank")
                      )}
                    </td>
                    <td className="px-6 py-4">{s.count}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </section>
  );
}
