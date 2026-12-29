'use server'

import { firestore } from '../../lib/firebase-admin'
import { uidFromIdToken } from '../../lib/fan-auth'
import { requireAdmin } from '../../lib/admin-auth'
import { getFightNight } from './fightnight'
import { incrementPicksMade } from '../../lib/server/fightnight-standings'
import { openPropsClosedByBell } from '../../lib/server/fightnight-bell'
import { reopenBout, settleBout } from '../../lib/server/fightnight-settlement'
import { sendPushToUsers } from './notifications'
import { MATCH_WIN_POINTS } from '../../lib/scoring'

// ── Types ────────────────────────────────────────────────

export type PickCorner = 'fighter1' | 'fighter2'

export interface FightNightPick {
  userId: string
  boutNumber: number
  pickedCorner: PickCorner
  /** Snapshot of the picked fighter's name at pick time (for display when standings change) */
  pickedFighterName: string
  settled: boolean
  won: boolean | null
  pointsAwarded: number
  createdAt: string
  /** Set when a pick is changed before the bout locks. */
  updatedAt?: string
  settledAt: string | null
}

function picksCol(fightNightId: string) {
  return firestore.collection('fightNights').doc(fightNightId).collection('picks')
}

function pickDocId(userId: string, boutNumber: number): string {
  return `${userId}_${boutNumber}`
}

/**
 * Public deep-link to a specific bout on the night's dedicated page. Uses the
 * slug when available and falls back to the fight night id (the [slug] route
 * resolves both), so push notifications land on /fight-nights/<slug>#bout-N.
 */
async function fightNightBoutPath(
  fightNightId: string,
  boutNumber: number
): Promise<string> {
  let slugOrId = fightNightId
  try {
    const fn = await getFightNight(fightNightId)
    if (fn?.slug) slugOrId = fn.slug
  } catch {
    // fall back to the id
  }
  return `/fight-nights/${slugOrId}#bout-${boutNumber}`
}

// ── Place a Pick ──────────────────────────────────────────

export async function placeFightNightPick(
  fightNightId: string,
  idToken: string,
  boutNumber: number,
  pickedCorner: PickCorner
): Promise<{ success: boolean; error?: string }> {
  // The picker is whoever the verified ID token says — never a client-sent uid.
  const userId = await uidFromIdToken(idToken)
  if (!userId) return { success: false, error: 'Not signed in' }
  if (!fightNightId) {
    return { success: false, error: 'Missing fightNightId' }
  }
  if (!boutNumber || boutNumber < 1) {
    return { success: false, error: 'Invalid bout number' }
  }
  if (pickedCorner !== 'fighter1' && pickedCorner !== 'fighter2') {
    return { success: false, error: 'Invalid corner' }
  }

  // Validate the fight night + bout
  const fightNight = await getFightNight(fightNightId)
  if (!fightNight) return { success: false, error: 'Fight night not found' }
  if (fightNight.status === 'completed') {
    return { success: false, error: 'This fight night has already ended' }
  }

  const boutRef = firestore
    .collection('fightNights')
    .doc(fightNightId)
    .collection('bouts')
    .doc(String(boutNumber))
  // One pick doc per user per bout (doc ID = `${userId}_${boutNumber}`).
  // First pick creates the doc; subsequent picks BEFORE the bout locks
  // are pick-swaps — overwrite the corner, keep createdAt, don't double-
  // count picksMade.
  const ref = picksCol(fightNightId).doc(pickDocId(userId, boutNumber))

  // One transaction, so a pick being saved while the bell rings is refused.
  const outcome = await firestore.runTransaction(
    async (tx): Promise<{ error: string } | { firstPick: boolean }> => {
      const boutSnap = await tx.get(boutRef)
      if (!boutSnap.exists) return { error: 'Bout not found' }
      const bout = boutSnap.data()!
      if (bout.status === 'completed' || bout.status === 'live') {
        return { error: 'This bout is locked' }
      }

      // Snapshot the picked fighter's name
      const pickedFighterName =
        pickedCorner === 'fighter1'
          ? (bout.fighter1Name as string) || ''
          : (bout.fighter2Name as string) || ''

      const existing = await tx.get(ref)
      const now = new Date().toISOString()
      if (existing.exists) {
        const prev = existing.data() as FightNightPick
        if (prev.settled) return { error: 'This pick is already settled' }
        // No-op when re-tapping the same corner.
        if (prev.pickedCorner !== pickedCorner) {
          tx.update(ref, { pickedCorner, pickedFighterName, updatedAt: now })
        }
        return { firstPick: false }
      }

      tx.set(ref, {
        userId,
        boutNumber,
        pickedCorner,
        pickedFighterName,
        settled: false,
        won: null,
        pointsAwarded: 0,
        createdAt: now,
        settledAt: null,
      } satisfies FightNightPick)
      return { firstPick: true }
    }
  )
  if ('error' in outcome) return { success: false, error: outcome.error }
  if (!outcome.firstPick) return { success: true }

  // Bump picksMade on standings only on first pick — swaps don't increment.
  try {
    const userSnap = await firestore.collection('users').doc(userId).get()
    const u = userSnap.exists ? userSnap.data() : null
    await incrementPicksMade(fightNightId, userId, {
      displayName: u?.displayName || null,
      photoURL: u?.photoURL || null,
    })
  } catch {
    // Non-critical
  }

  return { success: true }
}

// ── Read Picks ─────────────────────────────────────────────

export async function getUserPicks(
  fightNightId: string,
  userId: string
): Promise<FightNightPick[]> {
  await requireAdmin()
  if (!fightNightId || !userId) return []
  // Sort client-side rather than on Firestore so we don't need a
  // composite (userId, boutNumber) index. Per-user picks are bounded
  // by the bout count (~8/event), so the sort is effectively free.
  const snap = await picksCol(fightNightId)
    .where('userId', '==', userId)
    .get()
  const picks = snap.docs.map((d) => d.data() as FightNightPick)
  return picks.sort((a, b) => a.boutNumber - b.boutNumber)
}

/**
 * Every bout pick a user has placed across all fight nights, newest nights
 * first. Powers the fan card's all-time pick record. Iterates the (small)
 * fight-nights collection rather than a collectionGroup query, so it needs no
 * extra index and never collides with the legacy top-level `picks` collection.
 */
export async function getAllUserPicks(
  userId: string,
  max = 500
): Promise<FightNightPick[]> {
  await requireAdmin()
  if (!userId) return []
  const nights = await firestore
    .collection('fightNights')
    .orderBy('date', 'desc')
    .get()
  const out: FightNightPick[] = []
  for (const night of nights.docs) {
    const snap = await night.ref
      .collection('picks')
      .where('userId', '==', userId)
      .get()
    for (const d of snap.docs) {
      out.push(d.data() as FightNightPick)
      if (out.length >= max) return out
    }
  }
  return out
}

export async function getPicksForBout(
  fightNightId: string,
  boutNumber: number
): Promise<FightNightPick[]> {
  await requireAdmin()
  if (!fightNightId || !boutNumber) return []
  const snap = await picksCol(fightNightId)
    .where('boutNumber', '==', boutNumber)
    .get()
  return snap.docs.map((d) => d.data() as FightNightPick)
}

/**
 * Count of all bout picks placed on a fight night. Uses Firestore's
 * server-side count aggregation so the cost is one read regardless of
 * how many pick docs exist. Drives the Overview engagement metric.
 */
export async function getPickCount(fightNightId: string): Promise<number> {
  await requireAdmin()
  if (!fightNightId) return 0
  const agg = await picksCol(fightNightId).count().get()
  return agg.data().count
}

// ── Record + Settle a Bout ─────────────────────────────────

/**
 * Declare a bout's winner: the bout completes, its picks settle and the points
 * land on both boards, in one step (lib/server/fightnight-settlement.ts).
 * Declaring the same winner again changes nothing.
 *
 * @param winnerCorner  'fighter1' | 'fighter2' | 'draw'
 */
export async function recordFightNightBoutResult(
  fightNightId: string,
  boutNumber: number,
  winnerCorner: 'fighter1' | 'fighter2' | 'draw'
): Promise<{
  success: boolean
  settled: number
  winners: number
  error?: string
}> {
  await requireAdmin()
  if (!fightNightId || !boutNumber) {
    return { success: false, settled: 0, winners: 0, error: 'Missing args' }
  }

  const result = await settleBout(fightNightId, boutNumber, winnerCorner)
  if ('error' in result) {
    return { success: false, settled: 0, winners: 0, error: result.error }
  }

  const fans = (won: boolean) => result.picks.filter((p) => p.won === won).map((p) => p.userId)
  const winnerUserIds = fans(true)
  const drawUserIds = winnerCorner === 'draw' ? fans(false) : []
  const loserUserIds = winnerCorner === 'draw' ? [] : fans(false)

  // Outcome-grouped push pings — winners, losers, draws each get a
  // tailored message. Same tag as the live push so a stale "live" alert
  // gets replaced by the settled one.
  try {
    const winnerName =
      winnerCorner === 'fighter1'
        ? result.bout.fighter1Name || 'Red corner'
        : winnerCorner === 'fighter2'
          ? result.bout.fighter2Name || 'Blue corner'
          : null
    const tag = `bout-${fightNightId}-${boutNumber}`
    const url = await fightNightBoutPath(fightNightId, boutNumber)

    if (winnerUserIds.length > 0) {
      await sendPushToUsers(
        winnerUserIds,
        `Your pick won · Bout ${boutNumber}`,
        `+${MATCH_WIN_POINTS} pts. ${winnerName} took it.`,
        url,
        tag
      )
    }
    if (loserUserIds.length > 0 && winnerName) {
      await sendPushToUsers(
        loserUserIds,
        `Bout ${boutNumber} settled`,
        `${winnerName} took it. Your pick missed.`,
        url,
        tag
      )
    }
    if (drawUserIds.length > 0) {
      await sendPushToUsers(
        drawUserIds,
        `Bout ${boutNumber} was a draw`,
        `No points awarded.`,
        url,
        tag
      )
    }
  } catch {
    // Non-critical — settlement is the source of truth, push is just UX
  }

  return { success: true, settled: result.picks.length, winners: winnerUserIds.length }
}

/**
 * Lock all open bouts at or before a given bout number (called when a bout starts).
 * Use this when the admin clicks "Bout N is live" before recording the result, to prevent
 * late picks once the bell has rung.
 */
export async function markBoutLive(
  fightNightId: string,
  boutNumber: number
): Promise<void> {
  await requireAdmin()
  const boutRef = firestore
    .collection('fightNights')
    .doc(fightNightId)
    .collection('bouts')
    .doc(String(boutNumber))
  // The bell closes this bout's props, and the ones about the whole night, in
  // the same write. A bout starts once: a press on a screen that has not caught
  // up yet must not disturb a result.
  const started = await firestore.runTransaction(async (tx) => {
    const boutSnap = await tx.get(boutRef)
    if (['live', 'completed'].includes(boutSnap.get('status'))) return false
    const closing = await openPropsClosedByBell(fightNightId, boutNumber, tx)
    const now = new Date().toISOString()
    tx.update(boutRef, { status: 'live' as const, startedAt: now, updatedAt: now })
    for (const ref of closing) tx.update(ref, { status: 'locked', updatedAt: now })
    return true
  })
  if (!started) return

  // Ping fans whose picks are now in flight on this bout. Push failures
  // must not block the status update, so wrap in try/catch.
  try {
    const boutSnap = await boutRef.get()
    const bout = boutSnap.data() as
      | { fighter1Name?: string; fighter2Name?: string }
      | undefined
    const picksSnap = await picksCol(fightNightId)
      .where('boutNumber', '==', boutNumber)
      .get()
    const userIds = Array.from(
      new Set(picksSnap.docs.map((d) => (d.data() as FightNightPick).userId))
    )
    if (userIds.length > 0) {
      const matchup =
        bout?.fighter1Name && bout?.fighter2Name
          ? `${bout.fighter1Name} vs ${bout.fighter2Name}`
          : `Bout ${boutNumber}`
      const liveUrl = await fightNightBoutPath(fightNightId, boutNumber)
      await sendPushToUsers(
        userIds,
        `Bout ${boutNumber} is live`,
        `${matchup} — your pick is on the line.`,
        liveUrl,
        `bout-${fightNightId}-${boutNumber}`
      )
    }
  } catch {
    // Non-critical — status flip is the source of truth, push is just UX
  }
}

/**
 * Reopen a settled bout so staff can correct its result. In one step
 * (lib/server/fightnight-settlement.ts), the bout goes back to `live`, its picks
 * are unscored, and the points they paid come off the night's board and the
 * all-time board. The bout's picks and props stay closed to fans.
 *
 * Push notifications are NOT reversed (already delivered).
 */
export async function reopenFightNightBout(
  fightNightId: string,
  boutNumber: number
): Promise<{
  success: boolean
  unsettled: number
  pointsReversed: number
  error?: string
}> {
  await requireAdmin()
  if (!fightNightId || !boutNumber) {
    return { success: false, unsettled: 0, pointsReversed: 0, error: 'Missing args' }
  }
  const result = await reopenBout(fightNightId, boutNumber)
  if ('error' in result) {
    return { success: false, unsettled: 0, pointsReversed: 0, error: result.error }
  }
  return { success: true, ...result }
}
