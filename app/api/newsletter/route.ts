import { NextResponse } from "next/server"
import { addPendingMember } from "../../../lib/server/mailchimp-newsletter"
import { firestore } from "../../../lib/firebase-admin"
import { checkBotId } from "botid/server"
import { isEmailShape } from "../../../lib/email-shape"

/**
 * Newsletter signup capture. System of record is the `txmx` Firestore DB
 * (`newsletterSignups`, deduped by normalized email).
 */
export async function POST(request: Request) {
  try {
    const verification = await checkBotId()
    if (verification.isBot) {
      return NextResponse.json({ error: "Access denied" }, { status: 403 })
    }

    const { email } = await request.json()
    // The address's shape, checked on the server (SP-7): one "@", a dotted domain, no spaces, 254 characters at most.
    if (typeof email !== "string" || !isEmailShape(email.trim())) {
      return NextResponse.json({ error: "A valid email is required" }, { status: 400 })
    }

    const normalized = email.trim().toLowerCase()
    const ref = firestore.collection("newsletterSignups").doc(normalized)
    const now = new Date().toISOString()
    const snap = await ref.get()

    if (snap.exists) {
      // Already subscribed — refresh the timestamp without clobbering createdAt.
      await ref.set({ email: normalized, source: "txmx", updatedAt: now }, { merge: true })
    } else {
      await ref.set({ email: normalized, source: "txmx", createdAt: now, updatedAt: now })
    }

    // Double opt-in (SP-7): the address joins the Mailchimp audience as pending, and Mailchimp emails a confirmation
    // link. `confirm` tells the form to ask the visitor to click it. Firestore stays the site's own record.
    const mailchimp = await addPendingMember(normalized)
    if (mailchimp === "failed") {
      return NextResponse.json({ error: "We couldn't add you right now. Try again in a moment." }, { status: 502 })
    }

    return NextResponse.json(
      { message: "Newsletter subscription successful", confirm: mailchimp === "pending" },
      { status: 200 },
    )
  } catch (error) {
    console.error("Error subscribing to newsletter:", error)
    return NextResponse.json(
      { error: "An error occurred while subscribing to the newsletter" },
      { status: 500 },
    )
  }
}

// Handle other HTTP methods
export async function GET() {
  return NextResponse.json({ error: "Method not allowed" }, { status: 405 })
}
