'use server'

import { firestore } from '../../lib/firebase-admin'
import { uidFromIdToken } from '../../lib/fan-auth'
import { requireAdmin } from '../../lib/admin-auth'
import {
  incrementStandingPoints,
  incrementPicksMade,
} from '../../lib/server/fightnight-standings'
import { firstBellHasRung } from '../../lib/server/fightnight-bell'
import { DEFAULT_PROP_POINTS, UNDERDOG_MULTIPLIER } from '../../lib/scoring'

// ── Types ────────────────────────────────────────────────

export type PropStatus = 'open' | 'locked' | 'settled' | 'voided'

export interface PropOption {
  id: string
  label: string
}

export interface FightNightProp {
  id: string
  title: string
  description: string
  options: PropOption[]
  status: PropStatus
  correctOptionId: string | null
  pointsReward: number
  /** When true, payout is multiplied by 1.25 for winners */
  isUnderdog: boolean
  /** Optional tie to a bout: the prop locks when that bout starts. Null means
   * it is about the whole night, and it locks at the first bell. */
  boutNumber: number | null
  createdAt: string
  updatedAt: string
  settledAt: string | null
}

export interface FightNightPropPick {
  userId: string
  propId: string
  optionId: string
  createdAt: string
  /** Set when the user swaps to a different option before the prop locks. */
  updatedAt?: string
  settled: boolean
  won: boolean | null
  pointsAwarded: number
}

function propsCol(fightNightId: string) {
  return firestore.collection('fightNights').doc(fightNightId).collection('props')
}

function picksCol(fightNightId: string) {
  return firestore.collection('fightNights').doc(fightNightId).collection('propPicks')
}

function pickDocId(userId: string, propId: string): string {
  return `${userId}_${propId}`
}

async function propPicksOf(fightNightId: string, userId: string): Promise<FightNightPropPick[]> {
  const snap = await picksCol(fightNightId).where('userId', '==', userId).get()
  return snap.docs.map((d) => d.data() as FightNightPropPick)
}

function generateId(): string {
  return Math.random().toString(36).substring(2, 10)
}

function mapProp(doc: FirebaseFirestore.DocumentSnapshot): FightNightProp {
  const data = doc.data() || {}
  return {
    id: doc.id,
    title: data.title || '',
    description: data.description || '',
    options: (data.options as PropOption[]) || [],
    status: (data.status as PropStatus) || 'open',
    correctOptionId: data.correctOptionId || null,
    pointsReward: typeof data.pointsReward === 'number' ? data.pointsReward : 0,
    isUnderdog: data.isUnderdog === true,
    boutNumber: typeof data.boutNumber === 'number' ? data.boutNumber : null,
    createdAt: data.createdAt || '',
    updatedAt: data.updatedAt || '',
    settledAt: data.settledAt || null,
  }
}

// ── Prop CRUD ────────────────────────────────────────────

export async function createProp(
  fightNightId: string,
  data: {
    title: string
    description?: string
    options: { label: string }[]
    pointsReward?: number
    isUnderdog?: boolean
    boutNumber?: number | null
  }
): Promise<FightNightProp> {
  await requireAdmin()
  if (!fightNightId) throw new Error('Missing fightNightId')
  if (!data.title.trim()) throw new Error('Title is required')
  if (!data.options || data.options.length < 2) {
    throw new Error('At least 2 options required')
  }

  const boutNumber = typeof data.boutNumber === 'number' ? data.boutNumber : null
  // Too late for picks on the whole night: show it locked from the start.
  const tooLate = boutNumber === null && (await firstBellHasRung(fightNightId))

  const now = new Date().toISOString()
  const payload = {
    title: data.title.trim(),
    description: (data.description || '').trim(),
    options: data.options.map((o) => ({
      id: generateId(),
      label: o.label.trim(),
    })),
    status: (tooLate ? 'locked' : 'open') as PropStatus,
    correctOptionId: null,
    pointsReward: data.pointsReward ?? DEFAULT_PROP_POINTS,
    isUnderdog: data.isUnderdog === true,
    boutNumber,
    createdAt: now,
    updatedAt: now,
    settledAt: null,
  }
  const ref = await propsCol(fightNightId).add(payload)
  return { id: ref.id, ...payload }
}

export async function updatePropStatus(
  fightNightId: string,
  propId: string,
  status: PropStatus
): Promise<{ success: boolean; error?: string }> {
  await requireAdmin()
  const ref = propsCol(fightNightId).doc(propId)
  if (status === 'open') {
    const snap = await ref.get()
    if (!snap.exists) return { success: false, error: 'Prop not found' }
    if (mapProp(snap).boutNumber === null && (await firstBellHasRung(fightNightId))) {
      return {
        success: false,
        error: 'This prop is about the whole night, so it stays locked after the first bell.',
      }
    }
  }
  await ref.update({
    status,
    updatedAt: new Date().toISOString(),
  })
  return { success: true }
}

/**
 * Edit a prop's content. Settled props are NOT editable — once points are
 * awarded the structure is immutable. For options, callers pass each row
 * as `{ id?, label }`: rows with `id` keep the existing option id (so any
 * picks already placed survive), rows without `id` become brand-new
 * options. If a previously-existing option id is dropped from the list,
 * picks that pointed to it are NOT migrated — they orphan and won't
 * settle. Admins should only restructure options before picks land.
 */
export async function updateProp(
  fightNightId: string,
  propId: string,
  data: {
    title?: string
    description?: string
    options?: { id?: string; label: string }[]
    pointsReward?: number
    isUnderdog?: boolean
    boutNumber?: number | null
  }
): Promise<void> {
  await requireAdmin()
  if (!fightNightId || !propId) throw new Error('Missing args')
  const ref = propsCol(fightNightId).doc(propId)
  const snap = await ref.get()
  if (!snap.exists) throw new Error('Prop not found')
  const current = mapProp(snap)
  if (current.status === 'settled') {
    throw new Error('Settled props cannot be edited')
  }

  const update: Record<string, unknown> = {}

  if (data.title !== undefined) {
    const t = data.title.trim()
    if (!t) throw new Error('Title is required')
    update.title = t
  }

  if (data.description !== undefined) {
    update.description = data.description.trim()
  }

  if (data.pointsReward !== undefined) {
    update.pointsReward = data.pointsReward
  }

  if (data.isUnderdog !== undefined) {
    update.isUnderdog = data.isUnderdog
  }

  if (data.boutNumber !== undefined) {
    update.boutNumber = data.boutNumber
    if (
      data.boutNumber === null &&
      current.status === 'open' &&
      (await firstBellHasRung(fightNightId))
    ) {
      update.status = 'locked' as PropStatus
    }
  }

  if (data.options !== undefined) {
    if (data.options.length < 2) throw new Error('At least 2 options required')
    update.options = data.options.map((o) => ({
      id: o.id || generateId(),
      label: o.label.trim(),
    }))
  }

  if (Object.keys(update).length === 0) return
  update.updatedAt = new Date().toISOString()
  await ref.update(update)
}

export async function deleteProp(
  fightNightId: string,
  propId: string
): Promise<void> {
  await requireAdmin()
  await propsCol(fightNightId).doc(propId).delete()
}

export async function getProps(fightNightId: string): Promise<FightNightProp[]> {
  if (!fightNightId) return []
  const snap = await propsCol(fightNightId).orderBy('createdAt', 'asc').get()
  return snap.docs.map(mapProp)
}

export async function getProp(
  fightNightId: string,
  propId: string
): Promise<FightNightProp | null> {
  if (!fightNightId || !propId) return null
  const snap = await propsCol(fightNightId).doc(propId).get()
  if (!snap.exists) return null
  return mapProp(snap)
}

// ── Place a Pick ──────────────────────────────────────────

export async function placePropPick(
  fightNightId: string,
  idToken: string,
  propId: string,
  optionId: string
): Promise<{ success: boolean; error?: string }> {
  // The picker is whoever the verified ID token says — never a client-sent uid.
  const userId = await uidFromIdToken(idToken)
  if (!userId) return { success: false, error: 'Not signed in' }
  if (!fightNightId || !propId) {
    return { success: false, error: 'Missing args' }
  }

  const propRef = propsCol(fightNightId).doc(propId)
  // One pick doc per user per prop. First tap creates; subsequent taps
  // BEFORE the prop locks are swaps — overwrite the option, keep
  // createdAt, don't double-count picksMade.
  const ref = picksCol(fightNightId).doc(pickDocId(userId, propId))

  // One transaction, so a pick being saved while the bell rings is refused.
  const outcome = await firestore.runTransaction(
    async (tx): Promise<{ error: string } | { firstPick: boolean }> => {
      const propSnap = await tx.get(propRef)
      if (!propSnap.exists) return { error: 'Prop not found' }
      const prop = mapProp(propSnap)
      if (prop.status !== 'open') {
        return { error: 'This prop is no longer accepting picks' }
      }
      if (prop.boutNumber === null && (await firstBellHasRung(fightNightId, tx))) {
        return { error: 'This prop locked at the first bell' }
      }
      if (!prop.options.some((o) => o.id === optionId)) {
        return { error: 'Invalid option' }
      }

      const existing = await tx.get(ref)
      const now = new Date().toISOString()
      if (existing.exists) {
        const prev = existing.data() as FightNightPropPick
        if (prev.settled) return { error: 'This pick is already settled' }
        // Re-tapping the current option is a no-op.
        if (prev.optionId !== optionId) tx.update(ref, { optionId, updatedAt: now })
        return { firstPick: false }
      }

      tx.set(ref, {
        userId,
        propId,
        optionId,
        createdAt: now,
        settled: false,
        won: null,
        pointsAwarded: 0,
      } as FightNightPropPick)
      return { firstPick: true }
    }
  )
  if ('error' in outcome) return { success: false, error: outcome.error }
  if (!outcome.firstPick) return { success: true }

  // Bump picksMade on standings only on FIRST pick (not on swaps).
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

/** The signed-in fan's own prop picks. The fan is whoever the ID token says. */
export async function getMyPropPicks(
  fightNightId: string,
  idToken: string
): Promise<FightNightPropPick[]> {
  const userId = await uidFromIdToken(idToken)
  if (!fightNightId || !userId) return []
  return propPicksOf(fightNightId, userId)
}

/** One fan's prop picks, for staff (the player drawer). */
export async function getUserPropPicks(
  fightNightId: string,
  userId: string
): Promise<FightNightPropPick[]> {
  await requireAdmin()
  if (!fightNightId || !userId) return []
  return propPicksOf(fightNightId, userId)
}

// ── Settle ─────────────────────────────────────────────────

/**
 * Settle a prop by marking the correct option. Awards points to every user
 * who picked correctly, increments their standing.
 */
export async function settleProp(
  fightNightId: string,
  propId: string,
  correctOptionId: string
): Promise<{
  success: boolean
  settled: number
  winners: number
  error?: string
}> {
  await requireAdmin()
  if (!fightNightId || !propId) {
    return { success: false, settled: 0, winners: 0, error: 'Missing args' }
  }

  const propRef = propsCol(fightNightId).doc(propId)
  const propSnap = await propRef.get()
  if (!propSnap.exists) {
    return { success: false, settled: 0, winners: 0, error: 'Prop not found' }
  }
  const prop = mapProp(propSnap)
  if (prop.status === 'settled') {
    return { success: false, settled: 0, winners: 0, error: 'Already settled' }
  }
  if (!prop.options.some((o) => o.id === correctOptionId)) {
    return {
      success: false,
      settled: 0,
      winners: 0,
      error: 'correctOptionId is not a valid option',
    }
  }

  const now = new Date().toISOString()
  await propRef.update({
    status: 'settled' as PropStatus,
    correctOptionId,
    settledAt: now,
    updatedAt: now,
  })

  // Pull all picks
  const picksSnap = await picksCol(fightNightId)
    .where('propId', '==', propId)
    .get()
  if (picksSnap.empty) {
    return { success: true, settled: 0, winners: 0 }
  }

  const points = prop.isUnderdog
    ? Math.max(1, Math.floor(prop.pointsReward * UNDERDOG_MULTIPLIER))
    : prop.pointsReward

  let settled = 0
  let winners = 0

  for (const doc of picksSnap.docs) {
    const pick = doc.data() as FightNightPropPick
    if (pick.settled) continue
    const won = pick.optionId === correctOptionId
    await doc.ref.update({
      settled: true,
      won,
      pointsAwarded: won ? points : 0,
    })
    settled++
    if (won) {
      winners++
      try {
        const userSnap = await firestore.collection('users').doc(pick.userId).get()
        const u = userSnap.exists ? userSnap.data() : null
        await incrementStandingPoints(fightNightId, pick.userId, points, {
          displayName: u?.displayName || null,
          photoURL: u?.photoURL || null,
        })
      } catch {
        // Non-critical
      }
    }
  }

  return { success: true, settled, winners }
}

export async function voidProp(
  fightNightId: string,
  propId: string
): Promise<void> {
  await requireAdmin()
  await propsCol(fightNightId).doc(propId).update({
    status: 'voided' as PropStatus,
    updatedAt: new Date().toISOString(),
  })
}
