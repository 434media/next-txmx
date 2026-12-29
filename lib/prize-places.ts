/**
 * Who takes which prize place, from the night's board. Points decide; when fans
 * are level for a place that wins a prize, staff decide. No server-only imports,
 * so the staff screen can use the types.
 */

export interface TiedFan {
  userId: string
  displayName: string | null
  picksWon: number
  picksMade: number
}

/** Fans level on points for one or more prize places. */
export interface PrizeTie {
  points: number
  /** The places that win a prize and are tied, e.g. [2, 3] */
  places: number[]
  fans: TiedFan[]
}

type BoardRow = TiedFan & { points: number }

/**
 * Place the top `topN`. `tieOrder` is the order staff chose, as user ids. A tie
 * it does not settle for every paid place comes back in `ties`.
 */
export function placeFinishers<T extends BoardRow>(
  board: T[],
  topN: number,
  tieOrder: string[] = []
): { winners: { position: number; fan: T }[]; ties: PrizeTie[] } {
  const rows = [...board].sort((a, b) => b.points - a.points)
  const winners: { position: number; fan: T }[] = []
  const ties: PrizeTie[] = []

  for (let first = 0; first < Math.min(topN, rows.length); ) {
    const points = rows[first].points
    const level = rows.filter((r) => r.points === points)
    const places = level.map((_, i) => first + i + 1).filter((place) => place <= topN)
    const chosen = [...new Set(tieOrder)]
      .map((uid) => level.find((r) => r.userId === uid))
      .filter((r) => r !== undefined)
    const order = level.length === 1 ? level : chosen
    if (order.length >= places.length) {
      places.forEach((position, i) => winners.push({ position, fan: order[i] }))
    } else {
      ties.push({
        points,
        places,
        fans: level.map(({ userId, displayName, picksWon, picksMade }) => ({
          userId,
          displayName,
          picksWon,
          picksMade,
        })),
      })
    }
    first += level.length
  }
  return { winners, ties }
}

/**
 * The board with fans who are level on points in the order of the prizes staff
 * gave them, so the recap never contradicts the prize list.
 */
export function orderByPrize<T extends { userId: string; points: number }>(
  board: T[],
  prizes: { userId: string; position: number }[]
): T[] {
  const place = new Map(prizes.map((p) => [p.userId, p.position]))
  const placeOf = (row: T) => place.get(row.userId) ?? Number.MAX_SAFE_INTEGER
  return [...board].sort((a, b) => b.points - a.points || placeOf(a) - placeOf(b))
}
