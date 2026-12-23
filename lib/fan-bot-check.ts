import { initializeRecaptchaConfig } from "firebase/auth"
import { auth } from "./firebase-client"

/**
 * Gets Google's bot check (reCAPTCHA) ready for a fan's email sign-up or sign-in (TSK-54).
 *
 * Creating an account is the browser calling Firebase Auth, so a script can skip /api/fan-signup. Firebase Auth can
 * ask for a reCAPTCHA token on the call itself. The setting is on the fan project in Firebase; this only makes the
 * page ready to send the token. While the setting is off, this does nothing a fan can see.
 *
 * Two rules:
 *  - Fans only. It uses the fan sign-in (`auth`), never the staff one.
 *  - It never stops a fan by itself. Once the Firebase SDK knows the check is on, it refuses to sign in when Google's
 *    script cannot load, even in watch-only mode. So the SDK is told only after Google's address has answered. If a
 *    blocker stops it, the call goes out without a token and Firebase decides.
 */
const GOOGLE_SCRIPT = "https://www.google.com/recaptcha/enterprise.js"
const WAIT_MS = 4000

let started = false

async function googleAnswers(): Promise<boolean> {
  try {
    await fetch(GOOGLE_SCRIPT, { mode: "no-cors", signal: AbortSignal.timeout(WAIT_MS) })
    return true
  } catch {
    return false
  }
}

/** Call when a fan starts to use a sign-in form. Safe to call again; it runs once. */
export async function prepareFanBotCheck(): Promise<void> {
  if (started) return
  started = true
  if (!(await googleAnswers())) {
    started = false
    return
  }
  try {
    await initializeRecaptchaConfig(auth)
  } catch {
    // The check is off ("recaptchaKey undefined"), or Google did not answer. Sign-in carries on without a token.
  }
}

export const BOT_CHECK_MESSAGE =
  "The security check didn't go through. Turn off any ad blocker for this page, then try again."

/** A sign-in that Google's bot check refused, or whose script could not load ("internal-error" from the SDK). */
export function isBotCheckError(err: unknown): boolean {
  return err instanceof Error && /recaptcha|captcha-check-failed|auth\/internal-error/i.test(err.message)
}
