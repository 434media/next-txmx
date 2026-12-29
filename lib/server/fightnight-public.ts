import 'server-only'

import { firestore } from '../firebase-admin'
import type { PropOption } from '../../app/actions/fightnight-props'

// What everyone may see of records that are otherwise private: how many fans
// picked each side, and who won the prizes. Never who picked what, and nothing
// staff wrote on a prize.

export interface BoutTotals {
  fighter1: number
  fighter2: number
  total: number
}

export interface PropTotals {
  /** Picks per option id */
  byOption: Record<PropOption['id'], number>
  total: number
}

export interface PickTotals {
  /** By bout number */
  bouts: Record<number, BoutTotals>
  /** By prop id */
  props: Record<string, PropTotals>
}

export interface PrizeWinner {
  id: string
  userId: string
  position: number
  displayName: string | null
  prizeLabel: string
}

function nightRef(fightNightId: string) {
  return firestore.collection('fightNights').doc(fightNightId)
}

/** The crowd meters on the fight card and the props: counts only. */
export async function getPickTotals(fightNightId: string): Promise<PickTotals> {
  const night = nightRef(fightNightId)
  const [picks, propPicks] = await Promise.all([
    night.collection('picks').select('boutNumber', 'pickedCorner').get(),
    night.collection('propPicks').select('propId', 'optionId').get(),
  ])

  const bouts: PickTotals['bouts'] = {}
  for (const d of picks.docs) {
    const bout = (bouts[d.get('boutNumber')] ??= { fighter1: 0, fighter2: 0, total: 0 })
    const corner = d.get('pickedCorner')
    if (corner === 'fighter1' || corner === 'fighter2') bout[corner as 'fighter1' | 'fighter2']++
    bout.total++
  }

  const props: PickTotals['props'] = {}
  for (const d of propPicks.docs) {
    const prop = (props[d.get('propId')] ??= { byOption: {}, total: 0 })
    const option = d.get('optionId')
    prop.byOption[option] = (prop.byOption[option] ?? 0) + 1
    prop.total++
  }

  return { bouts, props }
}

/** The prize winners shown on a finished night's page. */
export async function getPrizeWinners(fightNightId: string): Promise<PrizeWinner[]> {
  if (!fightNightId) return []
  const snap = await nightRef(fightNightId).collection('prizes').orderBy('position', 'asc').get()
  return snap.docs.map((d) => ({
    id: d.id,
    userId: d.get('userId'),
    position: d.get('position'),
    displayName: d.get('displayName') ?? null,
    prizeLabel: d.get('prizeLabel') ?? '',
  }))
}
