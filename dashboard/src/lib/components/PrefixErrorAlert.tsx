import { useMemo } from "react";
import { createI18n, type Locale } from "../i18n";
import type { PrefixError } from "../api";

/** Cause-specific, transparent failure notice with retry and a support code. */
export function PrefixErrorAlert({
  error,
  onRetry,
  locale = "en",
  busy = false,
}: {
  error: PrefixError;
  onRetry: () => void;
  locale?: Locale;
  busy?: boolean;
}) {
  const { t } = useMemo(() => createI18n(locale), [locale]);
  const time = error.at.toTimeString().slice(0, 8);
  return (
    <div
      role="alert"
      className="print:hidden rounded-md border-2 border-red-700 bg-red-50 p-3 text-sm text-gray-900"
    >
      <p>
        <strong>{t("studentLogins.error.title")}</strong>{" "}
        {t(`studentLogins.error.${error.kind}`)} {t("studentLogins.error.kept")}{" "}
        {t("studentLogins.error.support")}{" "}
        <code>{`prefix-fetch ${error.status ?? "network"} · ${time}`}</code>
      </p>
      {error.kind === "session" && (
        <p className="mt-1">
          {/* Same tab: AuthContext reads the token once, so a sign-in in
              another tab would not reach this page's Try again. */}
          {t("studentLogins.error.signInFirst")}{" "}
          <a className="underline" href={`/${locale}/login`}>
            {t("studentLogins.error.signIn")}
          </a>
        </p>
      )}
      <button
        type="button"
        className="btn-secondary btn-sm mt-2"
        disabled={busy}
        onClick={onRetry}
      >
        {t("studentLogins.error.retry")}
      </button>
    </div>
  );
}
