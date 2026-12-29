"use client"

import { useEffect, useState } from "react"
import type { PickTotals } from "../../../../lib/server/fightnight-public"

const REFRESH_MS = 10_000

/**
 * How many fans picked each side, for the crowd meters. A fan can read only
 * their own picks, so the counts come from the server, re-read every 10 seconds
 * while the page is on screen.
 */
export function usePickTotals(fightNightId: string): PickTotals {
  const [totals, setTotals] = useState<PickTotals>({ bouts: {}, props: {} })

  useEffect(() => {
    let stopped = false
    const load = () => {
      if (document.hidden) return
      fetch(`/api/fight-nights/${encodeURIComponent(fightNightId)}/pick-totals`)
        .then((res) => (res.ok ? res.json() : null))
        .then((data: PickTotals | null) => {
          if (data && !stopped) setTotals(data)
        })
        // Offline or a failed read: keep the last counts and try again.
        .catch(() => {})
    }
    load()
    const timer = setInterval(load, REFRESH_MS)
    return () => {
      stopped = true
      clearInterval(timer)
    }
  }, [fightNightId])

  return totals
}
