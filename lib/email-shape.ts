/**
 * Whether a string has the shape of one email address, checked on the server in linear time (SP-7): one "@" with
 * something before it, a dot inside the domain, no whitespace, 254 characters at most. A regex like
 * /^[^\s@]+@[^\s@]+\.[^\s@]+$/ backtracks polynomially on long hostile input (CodeQL js/polynomial-redos).
 * Same rule as next-434media lib/email-shape.ts.
 */
export function isEmailShape(value: string): boolean {
  if (value.length > 254 || /\s/.test(value)) return false
  const at = value.indexOf('@')
  if (at < 1 || at !== value.lastIndexOf('@')) return false
  return value.slice(at + 1).slice(1, -1).includes('.')
}
