/**
 * Switches for every flow on the public site that collects user data.
 *
 * As of 2026-07-30 the ONLY form that captures anything is the newsletter
 * (footer + slide-out menu → /api/newsletter). Everything else is switched off
 * here rather than deleted, so each flow can be turned back on from one place
 * without re-deriving where its UI lived.
 *
 * The explicit `: boolean` annotations are deliberate — they stop TypeScript
 * from narrowing these to literal `false` and flagging the still-present
 * enabled branches as dead code.
 */

/**
 * Fan accounts — sign-up AND sign-in (Firebase Auth). Off means:
 *  - no sign-up form on the Fight Nights hub or any event page
 *  - no sign-in entry point in the navbar or slide-out menu
 *  - Fight Nights renders read-only: cards and leaderboards are visible,
 *    picks/props/polls cannot be submitted
 * The admin portal has its own gate (app/admin/admin-auth-gate.tsx) and is
 * unaffected by this flag.
 */
export const FAN_ACCOUNTS_ENABLED: boolean =
  // On since the c434-txmx move (FB-1): fans sign up and sign in on TXMX's own
  // Firebase project, apart from staff. Turning fan accounts off again is this
  // one line.
  true

/**
 * Black Card memberships. Off since 2026-12-28: no new members are taken
 * (TSK-187). Off means:
 *  - /checkout sends visitors to the home page, and is out of the sitemap
 *  - no "Get the Black Card" link in the slide-out menu
 *  - the server refuses to start a subscription, whatever keys are set
 * Turning it on again also needs the Stripe keys (lib/stripe.ts) and Stripe's
 * addresses in the security header (next.config.ts).
 */
export const MEMBERSHIPS_OPEN: boolean = false

/**
 * Name + email gate in front of the Rise of a Champion photo gallery.
 * Off means the gallery is open to everyone and nothing is captured.
 */
export const GALLERY_EMAIL_GATE_ENABLED: boolean = false
