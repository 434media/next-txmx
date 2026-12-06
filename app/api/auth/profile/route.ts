import { NextRequest, NextResponse } from "next/server"
import { auth } from "../../../../lib/firebase-admin"
import { getOrCreateUser } from "../../../actions/users"
import { FAN_ACCOUNTS_ENABLED } from "../../../../lib/feature-flags"

export async function GET(request: NextRequest) {
  // Fan accounts are closed: don't create or read fan profiles.
  if (!FAN_ACCOUNTS_ENABLED) {
    return NextResponse.json({ error: "Fan accounts are closed" }, { status: 410 })
  }

  const authHeader = request.headers.get("Authorization")
  if (!authHeader?.startsWith("Bearer ")) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  }

  const token = authHeader.slice(7)

  try {
    const decoded = await auth.verifyIdToken(token)
    // `decoded.name` / `decoded.picture` are standard Firebase profile fields
    // populated when the user signed in via a provider (Google) or after an
    // updateProfile() call. Walk-in guests sign in with a custom token whose
    // claims include `displayName` — fall through to that so their name lands
    // on the users doc on this very first call (instead of waiting for a
    // backfill on the next getOrCreateUser write).
    const customDisplayName =
      typeof decoded.displayName === "string" ? decoded.displayName : null
    // getOrCreateUser re-verifies the token and takes uid/email/photo from it.
    const user = await getOrCreateUser(token, decoded.name || customDisplayName || null)

    return NextResponse.json({
      uid: user.uid,
      email: user.email,
      displayName: user.displayName,
      photoURL: user.photoURL,
      subscriptionStatus: user.subscriptionStatus,
      gymPledge: user.gymPledge,
      gymPledgeLockedUntil: user.gymPledgeLockedUntil,
      skillPoints: user.skillPoints,
      txCredits: user.txCredits,
      loyaltyPoints: user.loyaltyPoints,
      rank: user.rank,
      isVerified: user.isVerified ?? false,
      legacyRank: user.legacyRank ?? null,
    })
  } catch {
    return NextResponse.json({ error: "Invalid token" }, { status: 401 })
  }
}
