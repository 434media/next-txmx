import { NextResponse } from "next/server"
import { checkBotId } from "botid/server"
import { isEmailShape } from "../../../lib/email-shape"
import { FAN_ACCOUNTS_ENABLED } from "../../../lib/feature-flags"

/**
 * The bot check and server-side address check in front of fan sign-up (SP-7).
 *
 * The sign-up form calls this before it creates the Firebase Auth account (lib/auth-context.tsx), so a bot driving
 * the page, or a malformed address, is refused before any account exists. BotID protects the path
 * (instrumentation-client.ts).
 *
 * What it does not cover: account creation itself is the browser calling Firebase Auth, so a script that calls
 * Firebase Auth directly skips this check. Closing that needs a Firebase Auth setting (reCAPTCHA protection for
 * email and password sign-up) or server-side account creation; see the pull request.
 */
export async function POST(request: Request) {
  if (!FAN_ACCOUNTS_ENABLED) {
    return NextResponse.json({ error: "Fan accounts are closed" }, { status: 410 })
  }
  const verification = await checkBotId()
  if (verification.isBot) {
    return NextResponse.json({ error: "Access denied" }, { status: 403 })
  }
  const length = Number(request.headers.get("content-length") ?? 0)
  if (length > 2048) {
    return NextResponse.json({ error: "Request too large" }, { status: 413 })
  }
  const body = (await request.json().catch(() => null)) as { email?: unknown } | null
  const email = typeof body?.email === "string" ? body.email.trim() : ""
  if (!isEmailShape(email)) {
    return NextResponse.json({ error: "A valid email is required" }, { status: 400 })
  }
  return NextResponse.json({ ok: true })
}
