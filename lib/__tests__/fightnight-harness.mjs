// Loads the real fight-night server code for a test, on an in-memory Firestore (fake-firestore.mjs). Sign-in, push and
// email are replaced; everything else under app/actions and lib is the real file. Every name and id is invented.

import { readFileSync } from 'node:fs'
import path from 'node:path'

import { fakeFirestore } from './fake-firestore.mjs'
import { loadTs, repoRoot } from './load-ts.mjs'

/** Modules that reach outside this repository, by repository path or package name. */
const OUTSIDE = {
  'server-only': '',
  clsx: 'export const clsx = (...names) => names.join(" ")',
  'lib/firebase-admin.ts': `
    export const firestore = new Proxy({}, { get: (_t, key) => globalThis.__fightNight.firestore[key] })
    export const staffAuth = { verifyIdToken: async () => { throw new Error('no staff token in this test') } }`,
  'lib/admin-auth.ts': `
    export async function requireAdmin() {
      if (!globalThis.__fightNight.staff) throw new Error('Not signed in')
      return { uid: 'staff-1', email: 'staff@example.test' }
    }`,
  // An ID token here is 'token:<uid>'; anything else does not verify.
  'lib/fan-auth.ts': `
    export async function uidFromIdToken(t) { return typeof t === 'string' && t.startsWith('token:') ? t.slice(6) : null }`,
  'app/actions/notifications.ts': `
    export async function sendPushToUsers(uids, title) { globalThis.__fightNight.pushes.push({ uids, title }) }`,
  'app/actions/email.ts': `
    export async function sendEventWinnerEmailsBatch() { return { sent: 0, skipped: 0, errors: 0, results: [] } }`,
}

/** The mocks for one file: what it imports from outside, and the real files it imports, each with its own mocks. */
function mocksFor(relPath) {
  const source = readFileSync(path.join(repoRoot, relPath), 'utf8')
  const mocks = {}
  for (const [, clause, specifier] of source.matchAll(/^import\s+([^'"]*?)['"]([^'"]+)['"]/gm)) {
    if (clause.startsWith('type ')) continue
    const target = specifier.startsWith('.') ? `${path.join(path.dirname(relPath), specifier)}.ts` : specifier
    if (target in OUTSIDE) mocks[specifier] = OUTSIDE[target]
    else if (specifier.startsWith('.')) mocks[specifier] = { real: target, mocks: mocksFor(target) }
  }
  return mocks
}

export const load = (relPath) => loadTs(relPath, mocksFor(relPath))

export const NIGHT = 'night-1'
const at = `fightNights/${NIGHT}`
export const paths = {
  night: at,
  bout: (n) => `${at}/bouts/${n}`,
  pick: (uid, n) => `${at}/picks/${uid}_${n}`,
  prop: (id) => `${at}/props/${id}`,
  propPick: (uid, id) => `${at}/propPicks/${uid}_${id}`,
  standing: (uid) => `${at}/standings/${uid}`,
  season: (uid) => `seasonStandings/${uid}`,
  prizes: `${at}/prizes/`,
}

const OPTIONS = [{ id: 'yes', label: 'Yes' }, { id: 'no', label: 'No' }]
const prop = (boutNumber, createdAt) => ({
  title: 'A prop', description: '', options: OPTIONS, status: 'open', correctOptionId: null, pointsReward: 500,
  isUnderdog: false, boutNumber, createdAt, updatedAt: createdAt, settledAt: null,
})

/** A card of three scheduled bouts, a prop on bout 1, one on bout 2 and one about the whole night. Doors are open. */
export function setUpNight(extra = {}) {
  const fake = fakeFirestore({
    [paths.night]: { slug: 'test-night', title: 'Test Night', date: '2027-01-15', status: 'doors_open', propsEnabled: true },
    ...Object.fromEntries([1, 2, 3].map((n) => [
      paths.bout(n),
      { boutNumber: n, order: n, fighter1Name: `Red ${n}`, fighter2Name: `Blue ${n}`, status: 'scheduled', winnerCorner: null },
    ])),
    [paths.prop('p1')]: prop(1, '1'),
    [paths.prop('p2')]: prop(2, '2'),
    [paths.prop('night')]: prop(null, '3'),
    ...extra,
  })
  globalThis.__fightNight = { firestore: fake.firestore, staff: true, pushes: [] }
  return fake
}

export const token = (uid) => `token:${uid}`
