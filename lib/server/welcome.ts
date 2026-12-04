import 'server-only'

/**
 * The sign-up welcome (SP-7). The send itself lives on 434media.com, in one place for every owned brand: suppression,
 * one welcome per address, the signed unsubscribe link and the postal address (next-434media lib/welcome-email.ts,
 * POST /api/public/welcome). This site holds no mail key for it, only WELCOME_EMAIL_API_KEY, which opens nothing but
 * that one send.
 *
 * Call with after() once the sign-up is stored, so the visitor never waits on it. Never throws: a missed welcome is
 * logged and never fails the sign-up. The key is never logged.
 */

const WELCOME_URL = process.env.WELCOME_EMAIL_URL || 'https://www.434media.com/api/public/welcome'

/** "txmx" is a newsletter sign-up; "txmxfan" is a new fan account, worded as an account. */
export async function requestWelcome(email: string, brand: 'txmx' | 'txmxfan'): Promise<void> {
  const key = process.env.WELCOME_EMAIL_API_KEY
  if (!key) {
    console.warn('WELCOME_EMAIL_API_KEY is not set; no welcome sent')
    return
  }
  try {
    const res = await fetch(WELCOME_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-api-key': key },
      body: JSON.stringify({ email, brand }),
      signal: AbortSignal.timeout(10_000),
    })
    if (!res.ok) console.error(`Welcome request returned ${res.status}`)
  } catch (err) {
    console.error('Welcome request failed:', err instanceof Error ? err.name : 'unknown')
  }
}
