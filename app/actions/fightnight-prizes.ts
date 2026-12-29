'use server'

import { firestore } from '../../lib/firebase-admin'
import { requireAdmin } from '../../lib/admin-auth'
import { getFightNight } from './fightnight'
import { getPrizesWithEmails } from '../../lib/server/fan-emails'
import { placeFinishers, type PrizeTie } from '../../lib/prize-places'
import type { FightNightStanding } from './fightnight-standings'
import { staffAuth } from '../../lib/firebase-admin'
import { isAllowlistedAdmin, parseAdminEmails } from '../../lib/admin-allowlist'
import { sendEventWinnerEmailsBatch, type EventEmailContext } from './email'

export type PrizeStatus = 'pending' | 'claimed' | 'forfeited'

export interface FightNightPrize {
  id: string
  fightNightId: string
  userId: string
  position: number
  prizeLabel: string
  displayName: string | null
  /**
   * LEGACY on stored docs: no longer written. Filled in server-side from
   * users/{uid} by lib/server/fan-emails.ts for admin and email senders.
   */
  email?: string | null
  pointsEarned: number
  status: PrizeStatus
  notes: string
  awardedAt: string
  claimedAt: string | null
  resolvedBy: string | null
}

function prizesCol(fightNightId: string) {
  return firestore.collection('fightNights').doc(fightNightId).collection('prizes')
}

export interface AwardResult {
  awarded: number
  /** Earlier awards this one replaced */
  cleared: number
  /** Ties for a prize place. When there are any, nothing was awarded. */
  ties: PrizeTie[]
}

/**
 * Award the top N on the board, replacing the awards made before, in one step.
 *
 * Fans level on points for a prize place are never placed silently: the ties
 * come back, nothing is written, and staff call again with `tieOrder`, the user
 * ids in the order they chose. A winner who keeps the same place keeps their
 * record, so a prize already claimed stays claimed.
 */
export async function awardTopFinishers(
  fightNightId: string,
  opts: {
    topN: number
    prizeLabel: string
    tieOrder?: string[]
  }
): Promise<AwardResult> {
  await requireAdmin()
  const none: AwardResult = { awarded: 0, cleared: 0, ties: [] }
  if (!fightNightId || !(await getFightNight(fightNightId))) return none

  const prizesRef = prizesCol(fightNightId)
  const board = firestore
    .collection('fightNights')
    .doc(fightNightId)
    .collection('standings')
    .orderBy('points', 'desc')

  return firestore.runTransaction(async (tx) => {
    const [boardSnap, earlier] = await Promise.all([tx.get(board), tx.get(prizesRef)])
    const { winners, ties } = placeFinishers(
      boardSnap.docs.map((d) => d.data() as FightNightStanding),
      opts.topN,
      opts.tieOrder
    )
    if (ties.length > 0) return { ...none, ties }

    const now = new Date().toISOString()
    const kept = new Set<string>()
    for (const { position, fan } of winners) {
      const current = {
        prizeLabel: opts.prizeLabel,
        displayName: fan.displayName,
        pointsEarned: fan.points,
      }
      const same = earlier.docs.find(
        (d) => d.get('userId') === fan.userId && d.get('position') === position
      )
      if (same) {
        kept.add(same.id)
        if (same.get('status') === 'pending') tx.update(same.ref, current)
      } else {
        tx.set(prizesRef.doc(), {
          ...current,
          fightNightId,
          userId: fan.userId,
          position,
          status: 'pending',
          notes: '',
          awardedAt: now,
          claimedAt: null,
          resolvedBy: null,
        } satisfies Omit<FightNightPrize, 'id'>)
      }
    }
    const replaced = earlier.docs.filter((d) => !kept.has(d.id))
    for (const d of replaced) tx.delete(d.ref)
    return { awarded: winners.length, cleared: replaced.length, ties }
  })
}

/**
 * The prize records, for staff: emails blanked. The public page shows winners
 * through getPrizeWinners (lib/server/fightnight-public.ts).
 */
export async function getPrizes(fightNightId: string): Promise<FightNightPrize[]> {
  await requireAdmin()
  if (!fightNightId) return []
  const snap = await prizesCol(fightNightId).orderBy('position', 'asc').get()
  return snap.docs.map((d) => ({ id: d.id, ...d.data(), email: null }) as FightNightPrize)
}

/**
 * Prizes with winners' emails, for the admin prize panel. The caller sends its
 * Firebase ID token; only a verified email on ADMIN_EMAILS gets emails back
 * (same rule as lib/admin-allowlist.ts). Anyone else gets null, and the panel
 * falls back to getPrizes (staff session, emails blank).
 */
export async function getPrizesForAdmin(
  fightNightId: string,
  idToken: string
): Promise<FightNightPrize[] | null> {
  if (!fightNightId || typeof idToken !== 'string' || !idToken) return null
  let claims
  try {
    // Public-key verification only: checkRevoked calls the Firebase Auth admin
    // API, which this project's service account may not use
    // (auth/insufficient-permission).
    // Admin tokens come from the staff sign-in (lib/firebase-admin.ts).
    claims = await staffAuth.verifyIdToken(idToken)
  } catch (err) {
    console.error('[getPrizesForAdmin] verifyIdToken failed:', (err as { code?: string })?.code ?? 'unknown')
    return null
  }
  if (!isAllowlistedAdmin(claims, parseAdminEmails(process.env.ADMIN_EMAILS))) return null
  return getPrizesWithEmails(fightNightId)
}

export async function markPrizeClaimed(
  fightNightId: string,
  prizeId: string,
  adminUid: string,
  notes = ''
): Promise<void> {
  await requireAdmin()
  await prizesCol(fightNightId).doc(prizeId).update({
    status: 'claimed' as PrizeStatus,
    claimedAt: new Date().toISOString(),
    resolvedBy: adminUid,
    notes,
  })
}

export async function markPrizeForfeited(
  fightNightId: string,
  prizeId: string,
  adminUid: string,
  reason = ''
): Promise<void> {
  await requireAdmin()
  await prizesCol(fightNightId).doc(prizeId).update({
    status: 'forfeited' as PrizeStatus,
    claimedAt: null,
    resolvedBy: adminUid,
    notes: reason,
  })
}

/**
 * Send winner emails for the pending prizes of a fight night. Uses the
 * existing email templates (sendEventWinnerEmailsBatch). Idempotency is the
 * caller's responsibility — don't tap the admin button twice.
 */
export async function notifyFightNightWinners(
  fightNightId: string,
  claimInstructions: string
): Promise<{
  sent: number
  skipped: number
  errors: number
  results: Array<{
    displayName: string | null
    email: string | null
    status: 'sent' | 'skipped' | 'error'
  }>
}> {
  await requireAdmin()
  const fightNight = await getFightNight(fightNightId)
  if (!fightNight) return { sent: 0, skipped: 0, errors: 0, results: [] }

  const prizes = await getPrizesWithEmails(fightNightId)
  const pending = prizes.filter((p) => p.status === 'pending')
  if (pending.length === 0) return { sent: 0, skipped: 0, errors: 0, results: [] }

  const ctx: EventEmailContext = {
    // The public page is /fight-nights/{slug}; fall back to the doc id if a
    // slug hasn't been backfilled. ("events/*" paths now 301-redirect.)
    eventId: fightNight.slug || fightNight.id,
    eventName: fightNight.title || 'Fight Night',
    venue: fightNight.venue,
    city: fightNight.city,
    date: fightNight.date,
    promoter: fightNight.subtitle || 'TXMX Boxing',
    urlPath: 'fight-nights',
  }
  const winners = pending.map((p) => ({
    userId: p.userId,
    displayName: p.displayName,
    email: p.email ?? null,
    position: p.position,
    spEarned: p.pointsEarned,
    prizeLabel: p.prizeLabel,
    claimInstructions,
  }))

  return sendEventWinnerEmailsBatch(ctx, winners)
}
