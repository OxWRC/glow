// ISO 7064 MOD 37,36 (hybrid). Mirrors api/src/glow_api/check_digit.py exactly;
// src/lib/checkDigitVectors.json is a copy of the shared test vectors.
export const ALPHABET = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";

function run(values: number[]): { p: number; s: number } {
  let p = 36;
  let s = 36;
  for (const v of values) {
    s = (p + v) % 36 || 36;
    p = (s * 2) % 37;
  }
  return { p, s };
}

export function checkChar(payload: string): string {
  const { p } = run([...payload].map((c) => ALPHABET.indexOf(c)));
  return ALPHABET[(37 - p) % 36];
}

// Trim, accept only ASCII [0-9A-Za-z], then uppercase. Returns "" if not ASCII
// alphanumeric: toUpperCase alone folds non-ASCII ("ß" -> "SS", "ﬀ" -> "FF").
export function normaliseId(raw: string): string {
  const t = raw.trim();
  return /^[0-9A-Za-z]*$/.test(t) ? t.toUpperCase() : "";
}

export function isValid(code: string): boolean {
  const c = normaliseId(code);
  if (c.length < 2) return false;
  return run([...c].map((ch) => ALPHABET.indexOf(ch))).s === 1;
}

const defaultRand = (n: number) => crypto.getRandomValues(new Uint32Array(n));
const LIMIT = 36 * Math.floor(2 ** 32 / 36);

function randomChar(rand: (n: number) => Uint32Array): string {
  for (;;) {
    const v = rand(1)[0];
    if (v < LIMIT) return ALPHABET[v % 36];
  }
}

export function generateStudentIds(
  prefix: string,
  count: number,
  rand: (n: number) => Uint32Array = defaultRand,
): string[] {
  if (count > 36 ** 4) throw new RangeError("count exceeds ID space");
  const bodies = new Set<string>();
  while (bodies.size < count) {
    let body = "";
    for (let i = 0; i < 4; i++) body += randomChar(rand);
    bodies.add(body);
  }
  return [...bodies].map((b) => prefix + b + checkChar(prefix + b));
}
