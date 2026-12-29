import { NextRequest, NextResponse } from "next/server"
import { auth } from "../../../../lib/firebase-admin"
import { getStripe } from "../../../../lib/stripe"
import { FAN_ACCOUNTS_ENABLED, MEMBERSHIPS_OPEN } from "../../../../lib/feature-flags"
import { getUserByUid, updateUserSubscription } from "../../../../lib/server/users"

export async function POST(request: NextRequest) {
  // Memberships are closed and Stripe is retired: checkout and the billing
  // portal are gone, not temporarily failing.
  const stripe = getStripe()
  if (!MEMBERSHIPS_OPEN || !FAN_ACCOUNTS_ENABLED || !stripe) {
    return NextResponse.json({ error: "Memberships are closed" }, { status: 410 })
  }

  const authHeader = request.headers.get("Authorization")
  if (!authHeader?.startsWith("Bearer ")) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  }

  const token = authHeader.slice(7)

  try {
    const decoded = await auth.verifyIdToken(token)
    const user = await getUserByUid(decoded.uid)

    if (!user) {
      return NextResponse.json({ error: "User not found" }, { status: 404 })
    }

    // If user already has an active subscription, redirect to billing portal
    if (user.subscriptionStatus === "active" && user.stripeCustomerId) {
      const portalSession = await stripe.billingPortal.sessions.create({
        customer: user.stripeCustomerId,
        return_url: `${request.nextUrl.origin}/leaderboard`,
      })
      return NextResponse.json({ url: portalSession.url })
    }

    // Create or reuse Stripe customer
    let customerId = user.stripeCustomerId
    if (!customerId) {
      const customer = await stripe.customers.create({
        email: user.email || undefined,
        name: user.displayName || undefined,
        metadata: { firebaseUid: decoded.uid },
      })
      customerId = customer.id
      await updateUserSubscription(decoded.uid, {
        subscriptionStatus: user.subscriptionStatus,
        stripeCustomerId: customerId,
      })
    }

    // Create checkout session for $14.99/mo subscription
    const session = await stripe.checkout.sessions.create({
      customer: customerId,
      mode: "subscription",
      line_items: [
        {
          price_data: {
            currency: "usd",
            product_data: {
              name: "TXMX Black Card",
              description:
                "Monthly subscription — Prop Picks, Leaderboard, Rewards Store, and full TXMX economy access.",
            },
            unit_amount: 1499,
            recurring: { interval: "month" },
          },
          quantity: 1,
        },
      ],
      success_url: `${request.nextUrl.origin}/leaderboard?subscribed=true`,
      cancel_url: `${request.nextUrl.origin}/leaderboard`,
      subscription_data: {
        metadata: { firebaseUid: decoded.uid },
      },
      metadata: { firebaseUid: decoded.uid },
    })

    return NextResponse.json({ url: session.url })
  } catch (error) {
    console.error("Stripe subscribe error:", error)
    return NextResponse.json(
      { error: "Failed to create checkout session" },
      { status: 500 }
    )
  }
}
