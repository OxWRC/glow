import { useMemo } from "react";
import qrcode from "qrcode-generator";
import { formatDateTime } from "../formatDateTime";
import { createI18n, type Locale } from "../i18n";
import { ALPHABET } from "../studentIds";
import { IdText } from "./IdText";

export type LoginStudent = { name: string; id: string };

export function qrPayload(surveysUrl: string, schoolId: string, id: string) {
  return `${surveysUrl}#school=${schoolId}&uid=${id}`;
}

function Qr({ value, label }: { value: string; label: string }) {
  const { path, size } = useMemo(() => {
    const qr = qrcode(0, "M");
    qr.addData(value);
    qr.make();
    const n = qr.getModuleCount();
    let d = "";
    for (let r = 0; r < n; r++)
      for (let c = 0; c < n; c++)
        if (qr.isDark(r, c)) d += `M${c} ${r}h1v1h-1z`;
    return { path: d, size: n };
  }, [value]);
  // 4-module quiet zone inside the viewBox so the code never touches the card border.
  const vb = size + 8;
  return (
    <svg
      role="img"
      aria-label={label}
      data-qr-value={value}
      viewBox={`-4 -4 ${vb} ${vb}`}
      shapeRendering="crispEdges"
      className="login-qr"
    >
      <rect x="-4" y="-4" width={vb} height={vb} fill="#fff" />
      <path d={path} fill="#000" />
    </svg>
  );
}

/** Printable A4 sheet of student logins. Nothing is stored; IDs stay in memory. */
export function LoginSheet({
  schoolId,
  students,
  surveysUrl,
  generatedAt,
  locale = "en",
}: {
  schoolId: string;
  students: LoginStudent[];
  surveysUrl: string;
  generatedAt: Date;
  locale?: Locale;
}) {
  const { t } = useMemo(() => createI18n(locale), [locale]);
  const [before, after] = t("loginSheet.instructions", {
    link: "\u0000",
  }).split("\u0000");
  return (
    <div className="login-sheet">
      <button
        type="button"
        className="login-print-button mb-4 rounded bg-brand-600 px-4 py-2 text-white hover:bg-brand-700"
        onClick={() => window.print()}
      >
        {t("loginSheet.print")}
      </button>
      {/* thead/tfoot repeat on every printed page; position:fixed does not in Firefox */}
      <table className="login-table">
        <thead>
          <tr>
            <td>
              <header>
                <h1 className="login-title">
                  {t("loginSheet.title", { schoolId: "\u0000" })
                    .split("\u0000")
                    .flatMap((part, i) =>
                      i === 0
                        ? [part]
                        : [<IdText key="id" value={schoolId} />, part],
                    )}
                </h1>
                <p className="login-instructions">
                  {before}
                  <a href={surveysUrl}>{surveysUrl}</a>
                  {after}
                </p>
              </header>
            </td>
          </tr>
        </thead>
        <tfoot>
          <tr>
            <td>
              <footer className="login-footer">
                <p className="login-alphabet">
                  <IdText value={ALPHABET} />
                </p>
                <p className="login-footer-row">
                  <span>
                    {t("loginSheet.generated", {
                      date: formatDateTime(
                        generatedAt.toISOString(),
                        locale,
                        undefined,
                        true,
                      ),
                    })}
                  </span>
                  <strong>{t("loginSheet.warning")}</strong>
                </p>
              </footer>
            </td>
          </tr>
        </tfoot>
        <tbody>
          <tr>
            <td>
              <ul className="login-grid" aria-label={t("loginSheet.cards")}>
                {students.map((s) => (
                  <li key={s.id} className="login-card">
                    <div className="login-card-text">
                      <span className="login-name">{s.name}</span>
                      <span className="login-id">
                        <IdText value={s.id} />
                      </span>
                      <span className="login-consent">
                        {t("loginSheet.consent")}
                        <span className="login-box" aria-hidden="true" />
                      </span>
                    </div>
                    <Qr
                      value={qrPayload(surveysUrl, schoolId, s.id)}
                      label={t("loginSheet.qrLabel", { name: s.name })}
                    />
                  </li>
                ))}
              </ul>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
  );
}
