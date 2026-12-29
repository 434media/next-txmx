// "Today" is the day in San Antonio. In UTC tomorrow starts at 6 PM here in winter (7 PM in summer), and tonight's card
// used to leave the calendar then. These tests run the real pages' queries at that hour, on invented nights.
//
// Run: pnpm test (node --test, no framework; see load-ts.mjs).

import assert from 'node:assert/strict'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'

import { loadTs, repoRoot } from './load-ts.mjs'

const DAY = { real: 'lib/central-day.ts' }
const { centralDay } = await loadTs('lib/central-day.ts', {})

/** Stored docs in `globalThis.__txmxDay.docs`; `where` calls are kept, and range filters applied. */
const FIRESTORE = `
  const query = (rows) => ({
    where(field, op, value) {
      globalThis.__txmxDay.where.push([field, op, value])
      return query(rows.filter((r) => op === '>=' ? r[field] >= value : op === '<=' ? r[field] <= value : r[field] === value))
    },
    orderBy(field, dir) {
      const sorted = [...rows].sort((a, b) => String(a[field]).localeCompare(String(b[field])))
      return query(dir === 'desc' ? sorted.reverse() : sorted)
    },
    limit: (n) => query(rows.slice(0, n)),
    async get() {
      const docs = rows.map((r) => ({ id: r.id, exists: true, data: () => r }))
      return { docs, empty: docs.length === 0, size: docs.length }
    },
  })
  export const firestore = { collection: () => query(globalThis.__txmxDay.docs) }`

const MOCKS = {
  '../../lib/firebase-admin': FIRESTORE,
  '../../lib/admin-auth': 'export async function requireAdmin() {}',
  '../../lib/central-day': DAY,
  '../../lib/utils': 'export const clampLimit = (n, fallback) => n || fallback',
  '../../lib/safe-image-url': 'export const httpsImageUrl = (u) => u',
}

const night = (id, date) => ({ id, slug: id, date, status: 'announced', title: id, eventMode: 'free-props' })
const YESTERDAY = night('yesterday', '2026-12-29')
const TONIGHT = night('tonight', '2026-12-30')
const NEXT_WEEK = night('next-week', '2027-01-06')

/** 7 PM in San Antonio on December 30, already December 31 in UTC. */
const SHOWTIME = new Date('2026-12-31T01:00:00.000Z')

function at(t, now, docs) {
  t.mock.timers.enable({ apis: ['Date'], now })
  globalThis.__txmxDay = { docs, where: [] }
}

test('the day changes at midnight in San Antonio, in winter and in summer', () => {
  assert.equal(centralDay(0, SHOWTIME), '2026-12-30')
  assert.equal(centralDay(0, new Date('2026-12-31T05:59:59.000Z')), '2026-12-30')
  assert.equal(centralDay(0, new Date('2026-12-31T06:00:00.000Z')), '2026-12-31')
  assert.equal(centralDay(0, new Date('2026-07-05T04:59:59.000Z')), '2026-07-04')
  assert.equal(centralDay(0, new Date('2026-07-05T05:00:00.000Z')), '2026-07-05')
})

test('days ahead are counted on the calendar, over a month end and both clock changes', () => {
  assert.equal(centralDay(2, SHOWTIME), '2027-01-01')
  // 11:30 PM the night before each clock change.
  assert.equal(centralDay(1, new Date('2026-03-08T05:30:00.000Z')), '2026-03-08')
  assert.equal(centralDay(2, new Date('2026-03-08T05:30:00.000Z')), '2026-03-09')
  assert.equal(centralDay(1, new Date('2026-11-01T04:30:00.000Z')), '2026-11-01')
  assert.equal(centralDay(2, new Date('2026-11-01T04:30:00.000Z')), '2026-11-02')
})

test("tonight's announced night stays on the calendar, and is the active one, until midnight", async (t) => {
  const nights = await loadTs('app/actions/fightnight.ts', {
    ...MOCKS,
    '../../lib/server/fightnight-bell': 'export async function openPropsClosedByBell() { return [] }',
  })
  at(t, SHOWTIME, [NEXT_WEEK, TONIGHT, YESTERDAY])
  assert.deepEqual((await nights.getUpcomingFightNights()).map((n) => n.id), ['tonight', 'next-week'])
  assert.equal((await nights.getActiveFightNight()).id, 'tonight')
  // After midnight it is over: the next one takes its place.
  t.mock.timers.setTime(new Date('2026-12-31T06:00:00.000Z').getTime())
  assert.deepEqual((await nights.getUpcomingFightNights()).map((n) => n.id), ['next-week'])
  assert.equal((await nights.getActiveFightNight()).id, 'next-week')
})

test("tonight's event stays in the upcoming events and in the menu until midnight", async (t) => {
  const events = await loadTs('app/actions/events.ts', MOCKS)
  at(t, SHOWTIME, [NEXT_WEEK, TONIGHT, YESTERDAY])
  assert.deepEqual((await events.getUpcomingEvents()).map((e) => e.id), ['tonight', 'next-week'])
  assert.deepEqual((await events.getEvents()).map((e) => e.id), ['tonight', 'next-week', 'yesterday'])
  assert.equal((await events.getActiveFightNightEvent()).id, 'tonight')
  assert.deepEqual(globalThis.__txmxDay.where.slice(-2), [['date', '>=', '2026-12-30'], ['date', '<=', '2027-01-01']])
})

test('nothing else reads today in UTC', () => {
  const walk = (dir) =>
    readdirSync(dir).flatMap((name) => {
      const p = path.join(dir, name)
      if (name === '__tests__' || name === 'node_modules') return []
      return statSync(p).isDirectory() ? walk(p) : /\.tsx?$/.test(name) ? [p] : []
    })
  const utcToday = /new Date\(\)\s*\.toISOString\(\)\s*\.(slice\(0, 10\)|split\(['"]T['"]\))/
  const found = ['app', 'components', 'lib']
    .flatMap((d) => walk(path.join(repoRoot, d)))
    .filter((f) => utcToday.test(readFileSync(f, 'utf8')))
  assert.deepEqual(found.map((f) => path.relative(repoRoot, f)), [])
})
