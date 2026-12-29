import 'server-only'

import { firestore } from '../firebase-admin'
import { MATCH_WIN_POINTS, UNDERDOG_MULTIPLIER } from '../scoring'
import { openPropsClosedByBell } from './fightnight-bell'
import type { FightNightBout } from '../../app/actions/fightnight'
import type { FightNightPick } from '../../app/actions/fightnight-picks'
import type { FightNightProp, FightNightPropPick } from '../../app/actions/fightnight-props'
import type { FightNightStanding } from '../../app/actions/fightnight-standings'
import type { SeasonStanding } from '../../app/actions/season-standings'

// Settling a bout or a prop, and reopening a bout. Each is one transaction over
// everything it touches: the result, the picks, the night's board and the
// all-time board. All of it lands or none of it, so a stop halfway loses
// nothing, and the same request again finds nothing left to do.
//
// The callers in app/actions check the staff sign-in and send the pushes.

type Transaction = FirebaseFirestore.Transaction

function nightRef(fightNightId: string) {
  return firestore.collection('fightNights').doc(fightNightId)
}

/**
 * Add points to fans, or take them back (a negative amount), on the night's
 * board and the all-time board. A Firestore transaction reads before it writes:
 * this does the reads, and the function it returns does the writes.
 */
async function changePoints(
  tx: Transaction,
  fightNightId: string,
  amounts: Map<string, number>,
  now: string
): Promise<() => void> {
  const uids = [...amounts.keys()].filter((uid) => amounts.get(uid))
  if (uids.length === 0) return () => {}
  const standings = nightRef(fightNightId).collection('standings')
  const snaps = await tx.getAll(
    ...uids.map((uid) => standings.doc(uid)),
    ...uids.map((uid) => firestore.collection('seasonStandings').doc(uid)),
    ...uids.map((uid) => firestore.collection('users').doc(uid))
  )

  return () => {
    uids.forEach((userId, i) => {
      const standing = snaps[i]
      const season = snaps[uids.length + i]
      const user = snaps[2 * uids.length + i]
      const points = amounts.get(userId) as number
      const wins = Math.sign(points)
      // Staff removed this fan from the night, and the all-time board with it.
      if (points < 0 && !standing.exists) return

      // Counters stop at 0, and a name already on a board is never blanked.
      const changed = (row: FirebaseFirestore.DocumentSnapshot) => ({
        points: Math.max(0, (row.get('points') || 0) + points),
        picksWon: Math.max(0, (row.get('picksWon') || 0) + wins),
        displayName: user.get('displayName') || row.get('displayName') || null,
        photoURL: user.get('photoURL') || row.get('photoURL') || null,
        updatedAt: now,
      })

      if (standing.exists) tx.update(standing.ref, changed(standing))
      else {
        tx.set(standing.ref, {
          ...changed(standing),
          userId,
          picksMade: 0,
          joinedAt: now,
        } satisfies FightNightStanding)
      }

      const nights = standing.exists ? 0 : 1
      if (season.exists) {
        tx.update(season.ref, {
          ...changed(season),
          eventsPlayed: (season.get('eventsPlayed') || 0) + nights,
        })
      } else if (points > 0) {
        tx.set(season.ref, {
          ...changed(season),
          userId,
          picksMade: 0,
          eventsPlayed: nights,
          firstSeenAt: now,
        } satisfies SeasonStanding)
      }
    })
  }
}

/** Total points per fan. */
function pointsByFan(rows: { userId: string; points: number }[]): Map<string, number> {
  const totals = new Map<string, number>()
  for (const { userId, points } of rows) totals.set(userId, (totals.get(userId) ?? 0) + points)
  return totals
}

export type Corner = NonNullable<FightNightBout['winnerCorner']>

/**
 * Record a bout's winner and score its picks. A bout that already has this
 * winner only gets picks that were never scored; one with another winner is
 * refused, because its points have to be taken back first (reopenBout).
 */
export async function settleBout(
  fightNightId: string,
  boutNumber: number,
  winnerCorner: Corner
): Promise<{ error: string } | { bout: FightNightBout; picks: { userId: string; won: boolean }[] }> {
  const night = nightRef(fightNightId)
  const boutRef = night.collection('bouts').doc(String(boutNumber))

  return firestore.runTransaction(async (tx) => {
    const boutSnap = await tx.get(boutRef)
    if (!boutSnap.exists) return { error: 'Bout not found' }
    const bout = boutSnap.data() as FightNightBout
    const alreadySettled = bout.status === 'completed'
    if (alreadySettled && bout.winnerCorner !== winnerCorner) {
      return { error: 'This bout already has a result. Reopen it to correct the winner.' }
    }

    const picksSnap = await tx.get(night.collection('picks').where('boutNumber', '==', boutNumber))
    const picks = picksSnap.docs
      .map((d) => ({ ref: d.ref, ...(d.data() as FightNightPick) }))
      .filter((p) => !p.settled)
      // Nobody wins on a draw.
      .map((p) => ({ ref: p.ref, userId: p.userId, won: p.pickedCorner === winnerCorner }))
    // For a bout declared without being started, this is the bell.
    const closing = alreadySettled ? [] : await openPropsClosedByBell(fightNightId, boutNumber, tx)

    const now = new Date().toISOString()
    const writePoints = await changePoints(
      tx,
      fightNightId,
      pointsByFan(picks.filter((p) => p.won).map((p) => ({ userId: p.userId, points: MATCH_WIN_POINTS }))),
      now
    )

    if (!alreadySettled) {
      tx.update(boutRef, { winnerCorner, status: 'completed', completedAt: now, updatedAt: now })
    }
    for (const ref of closing) tx.update(ref, { status: 'locked', updatedAt: now })
    for (const { ref, won } of picks) {
      tx.update(ref, { settled: true, won, pointsAwarded: won ? MATCH_WIN_POINTS : 0, settledAt: now })
    }
    writePoints()
    return { bout, picks: picks.map(({ userId, won }) => ({ userId, won })) }
  })
}

/**
 * Take a bout's result back so staff can correct it: the points it paid come off
 * both boards, its picks are unscored, and the bout goes back to `live`. Not to
 * `scheduled`: the result has been seen, so its picks and props stay closed.
 */
export async function reopenBout(
  fightNightId: string,
  boutNumber: number
): Promise<{ error: string } | { unsettled: number; pointsReversed: number }> {
  const night = nightRef(fightNightId)
  const boutRef = night.collection('bouts').doc(String(boutNumber))

  return firestore.runTransaction(async (tx) => {
    const boutSnap = await tx.get(boutRef)
    if (!boutSnap.exists) return { error: 'Bout not found' }
    if (boutSnap.get('status') !== 'completed') {
      return { error: 'Bout is not settled — nothing to reopen' }
    }

    const picksSnap = await tx.get(night.collection('picks').where('boutNumber', '==', boutNumber))
    const paid = picksSnap.docs
      .map((d) => d.data() as FightNightPick)
      .filter((p) => p.settled && p.won === true && p.pointsAwarded > 0)

    const now = new Date().toISOString()
    const writePoints = await changePoints(
      tx,
      fightNightId,
      pointsByFan(paid.map((p) => ({ userId: p.userId, points: -p.pointsAwarded }))),
      now
    )

    tx.update(boutRef, { status: 'live', winnerCorner: null, completedAt: null, updatedAt: now })
    for (const d of picksSnap.docs) {
      tx.update(d.ref, { settled: false, won: null, pointsAwarded: 0, settledAt: null })
    }
    writePoints()
    return {
      unsettled: picksSnap.size,
      pointsReversed: paid.reduce((sum, p) => sum + p.pointsAwarded, 0),
    }
  })
}

/**
 * Record a prop's right answer and score its picks. A prop already settled with
 * this answer only gets picks that were never scored; another answer is refused.
 */
export async function settlePropPicks(
  fightNightId: string,
  propId: string,
  correctOptionId: string
): Promise<{ error: string } | { settled: number; winners: number }> {
  const night = nightRef(fightNightId)
  const propRef = night.collection('props').doc(propId)

  return firestore.runTransaction(async (tx) => {
    const propSnap = await tx.get(propRef)
    if (!propSnap.exists) return { error: 'Prop not found' }
    const prop = propSnap.data() as FightNightProp
    const alreadySettled = prop.status === 'settled'
    if (alreadySettled && prop.correctOptionId !== correctOptionId) return { error: 'Already settled' }
    if (!prop.options?.some((o) => o.id === correctOptionId)) {
      return { error: 'correctOptionId is not a valid option' }
    }

    const reward = prop.pointsReward || 0
    const points = prop.isUnderdog ? Math.max(1, Math.floor(reward * UNDERDOG_MULTIPLIER)) : reward
    const picksSnap = await tx.get(night.collection('propPicks').where('propId', '==', propId))
    const picks = picksSnap.docs
      .map((d) => ({ ref: d.ref, ...(d.data() as FightNightPropPick) }))
      .filter((p) => !p.settled)
      .map((p) => ({ ref: p.ref, userId: p.userId, won: p.optionId === correctOptionId }))
    const winners = picks.filter((p) => p.won)

    const now = new Date().toISOString()
    const writePoints = await changePoints(
      tx,
      fightNightId,
      pointsByFan(winners.map((p) => ({ userId: p.userId, points }))),
      now
    )

    if (!alreadySettled) {
      tx.update(propRef, { status: 'settled', correctOptionId, settledAt: now, updatedAt: now })
    }
    for (const { ref, won } of picks) {
      tx.update(ref, { settled: true, won, pointsAwarded: won ? points : 0 })
    }
    writePoints()
    return { settled: picks.length, winners: winners.length }
  })
}
