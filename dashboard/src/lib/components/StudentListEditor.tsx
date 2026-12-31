import { useMemo, useState } from "react";
import { createI18n, type Locale } from "../i18n";

export function parseNameList(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((n) => n.trim())
    .filter(Boolean);
}

/** Paste a list of names, then edit or remove each one. */
export function StudentListEditor({
  names,
  onChange,
  locale = "en",
}: {
  names: string[];
  onChange: (names: string[]) => void;
  locale?: Locale;
}) {
  const { t } = useMemo(() => createI18n(locale), [locale]);
  const [paste, setPaste] = useState("");
  return (
    <div className="flex flex-col gap-4">
      <div>
        <label htmlFor="student-paste" className="block text-sm font-semibold">
          {t("studentLogins.pasteLabel")}
        </label>
        <textarea
          id="student-paste"
          rows={5}
          value={paste}
          onChange={(e) => setPaste(e.target.value)}
          className="w-full rounded border border-gray-300 p-2"
        />
        <button
          type="button"
          className="btn-secondary btn-sm mt-1"
          onClick={() => {
            onChange([...names, ...parseNameList(paste)]);
            setPaste("");
          }}
        >
          {t("studentLogins.addNames")}
        </button>
      </div>
      <div>
        <h2 className="text-sm font-semibold">
          {t("studentLogins.students", { count: names.length })}
        </h2>
        <ul className="mt-1 flex flex-col gap-1">
          {names.map((name, i) => (
            <li key={i} className="flex gap-2">
              <input
                aria-label={t("studentLogins.studentName", { n: i + 1 })}
                value={name}
                onChange={(e) =>
                  onChange(names.map((n, j) => (j === i ? e.target.value : n)))
                }
                className="flex-1 rounded border border-gray-300 p-1"
              />
              <button
                type="button"
                className="btn-secondary btn-sm"
                aria-label={t("studentLogins.removeName", { name })}
                onClick={() => onChange(names.filter((_, j) => j !== i))}
              >
                {t("studentLogins.remove")}
              </button>
            </li>
          ))}
        </ul>
        <button
          type="button"
          className="btn-secondary btn-sm mt-2"
          onClick={() => onChange([...names, ""])}
        >
          {t("studentLogins.addStudent")}
        </button>
      </div>
    </div>
  );
}
