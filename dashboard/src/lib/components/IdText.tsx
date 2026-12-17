import type { InputHTMLAttributes } from "react";

/** IDs are always English-locale, left-to-right, in the ID font. */
export function IdText({ value }: { value: string }) {
  return (
    <bdi lang="en" dir="ltr" className="font-id">
      {value}
    </bdi>
  );
}

export function IdInput({
  className = "",
  ...props
}: InputHTMLAttributes<HTMLInputElement>) {
  return (
    <input
      autoCapitalize="characters"
      autoComplete="off"
      spellCheck={false}
      {...props}
      lang="en"
      dir="ltr"
      className={`font-id ${className}`.trim()}
    />
  );
}
