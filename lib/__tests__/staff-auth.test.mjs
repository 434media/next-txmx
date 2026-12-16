// L10 (independent review 2026-12-09): staff sign-in used to fall back to the
// public fan project when STAFF_FIREBASE_PROJECT_ID was unset. These tests load
// the real lib/firebase-admin.ts against mocked firebase-admin modules (nothing
// connects anywhere) and check that staffAuth now fails closed.
//
// Run: pnpm test (node --test, no framework; see load-ts.mjs).

import assert from 'node:assert/strict'
import { afterEach, beforeEach, test } from 'node:test'

import { loadTs } from './load-ts.mjs'

const MOCKS = {
  'server-only': '',
  'firebase-admin/app': `
    const apps = () => globalThis.__txmxStaffTest.apps
    export const getApps = () => apps()
    export const cert = (c) => ({ kind: 'cert', ...c })
    export function initializeApp(options, name = '[DEFAULT]') {
      const app = { name, options }
      apps().push(app)
      return app
    }`,
  'firebase-admin/firestore': 'export const getFirestore = () => ({})',
  'firebase-admin/auth': `
    export const getAuth = (app) => ({
      appName: app.name,
      projectId: app.options.projectId,
      verifyIdToken: async () => ({ uid: 'u1', aud: app.options.projectId }),
    })`,
  // Keyless, as production runs: the main app is created from FIREBASE_PROJECT_ID.
  './gcp-keyless': `
    export const isKeyless = () => true
    export const keylessCredential = { kind: 'keyless' }
    export const keylessFirestore = () => ({})`,
}

const FAN = 'fan-project-test'
const STAFF = 'staff-project-test'
const ENV_KEYS = ['STAFF_FIREBASE_PROJECT_ID', 'FIREBASE_PROJECT_ID', 'NEXT_PUBLIC_FIREBASE_PROJECT_ID']
let savedEnv

beforeEach(() => {
  savedEnv = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]))
  for (const k of ENV_KEYS) delete process.env[k]
  process.env.FIREBASE_PROJECT_ID = FAN
  process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID = FAN
  globalThis.__txmxStaffTest = { apps: [] }
})

afterEach(() => {
  for (const k of ENV_KEYS) {
    if (savedEnv[k] === undefined) delete process.env[k]
    else process.env[k] = savedEnv[k]
  }
})

const load = () => loadTs('lib/firebase-admin.ts', MOCKS)
const refused = { name: 'StaffProjectError', code: 'txmx/staff-project-not-configured' }
const staffApps = () => globalThis.__txmxStaffTest.apps.filter((a) => a.name === 'staff')

test('staff sign-in is refused when STAFF_FIREBASE_PROJECT_ID is unset; fans are unaffected', async () => {
  const { staffAuth, auth } = await load()
  assert.throws(() => staffAuth.verifyIdToken('token'), refused)
  assert.deepEqual(staffApps(), [])
  // Fan sign-in still verifies against the fan project.
  assert.equal(auth.projectId, FAN)
  assert.deepEqual(await auth.verifyIdToken('token'), { uid: 'u1', aud: FAN })
})

test('staff sign-in is refused when STAFF_FIREBASE_PROJECT_ID is blank', async () => {
  process.env.STAFF_FIREBASE_PROJECT_ID = '   '
  const { staffAuth } = await load()
  assert.throws(() => staffAuth.verifyIdToken('token'), refused)
})

test('staff sign-in is refused when STAFF_FIREBASE_PROJECT_ID names the server fan project', async () => {
  process.env.STAFF_FIREBASE_PROJECT_ID = FAN
  process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID = 'another-project'
  const { staffAuth } = await load()
  assert.throws(() => staffAuth.verifyIdToken('token'), refused)
  assert.deepEqual(staffApps(), [])
})

test('staff sign-in is refused when STAFF_FIREBASE_PROJECT_ID names the browser fan project', async () => {
  process.env.FIREBASE_PROJECT_ID = 'server-project'
  process.env.STAFF_FIREBASE_PROJECT_ID = FAN
  const { staffAuth } = await load()
  assert.throws(() => staffAuth.verifyIdToken('token'), refused)
})

test('a configured staff project verifies against that project only', async () => {
  process.env.STAFF_FIREBASE_PROJECT_ID = STAFF
  const { staffAuth } = await load()
  assert.deepEqual(await staffAuth.verifyIdToken('token'), { uid: 'u1', aud: STAFF })
  assert.equal(staffAuth.appName, 'staff')
  const [staffApp] = staffApps()
  assert.equal(staffApp.options.projectId, STAFF)
  // It borrows the main app's credential and has none of its own.
  assert.deepEqual(staffApp.options.credential, { kind: 'keyless' })
})
