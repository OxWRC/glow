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

function assertAlphabet(s: string): void {
  if (!/^[0-9A-Z]*$/.test(s)) throw new RangeError("not in ALPHABET");
}

export function checkChar(payload: string): string {
  assertAlphabet(payload);
  const { p } = run([...payload].map((c) => ALPHABET.indexOf(c)));
  return ALPHABET[(37 - p) % 36];
}

// Trim and uppercase ASCII letters only (toUpperCase alone folds "ß" -> "SS").
// Everything else is preserved so callers can tell empty from invalid.
export function normaliseId(raw: string): string {
  return raw.trim().replace(/[a-z]/g, (c) => c.toUpperCase());
}

export function isValid(code: string): boolean {
  const c = normaliseId(code);
  if (c.length < 2 || !/^[0-9A-Z]+$/.test(c)) return false;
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
  assertAlphabet(prefix);
  if (count > 36 ** 4) throw new RangeError("count exceeds ID space");
  const bodies = new Set<string>();
  while (bodies.size < count) {
    let body = "";
    for (let i = 0; i < 4; i++) body += randomChar(rand);
    bodies.add(body);
  }
  return [...bodies].map((b) => prefix + b + checkChar(prefix + b));
}
