import 'server-only'

import { firestore } from '../firebase-admin'

// When props close to fans. A prop tied to a bout closes when that bout starts.
// A prop about the whole night closes at the first bell: when staff mark the
// night live, or when any bout starts, whichever comes first. Nobody has to
// remember to lock it.

const RUNG = ['live', 'completed']

function nightRef(fightNightId: string) {
  return firestore.collection('fightNights').doc(fightNightId)
}

/**
 * Whether the night's first bell has rung. Pass the transaction when the answer
 * decides a write, so a bell that rings meanwhile is not missed.
 */
export async function firstBellHasRung(
  fightNightId: string,
  tx?: FirebaseFirestore.Transaction
): Promise<boolean> {
  const night = nightRef(fightNightId)
  const startedBout = night.collection('bouts').where('status', 'in', RUNG).limit(1)
  const [nightSnap, boutSnap] = await Promise.all([
    tx ? tx.get(night) : night.get(),
    tx ? tx.get(startedBout) : startedBout.get(),
  ])
  return RUNG.includes(nightSnap.get('status')) || !boutSnap.empty
}

/**
 * The open props a bell closes: the ones about the whole night, plus the
 * starting bout's own when `boutNumber` is given. The caller locks them in the
 * same write as the bell itself.
 */
export async function openPropsClosedByBell(
  fightNightId: string,
  boutNumber?: number,
  tx?: FirebaseFirestore.Transaction
): Promise<FirebaseFirestore.DocumentReference[]> {
  const openProps = nightRef(fightNightId).collection('props').where('status', '==', 'open')
  const open = await (tx ? tx.get(openProps) : openProps.get())
  return open.docs
    .filter((d) => {
      const tiedTo = d.get('boutNumber')
      return typeof tiedTo !== 'number' || tiedTo === boutNumber
    })
    .map((d) => d.ref)
}
