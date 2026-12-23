// Google's bot check on fan email sign-in (TSK-54, lib/fan-bot-check.ts), and the security header it needs
// (next.config.ts). Nothing connects anywhere: Firebase and the request to Google are mocked.
//
// Run: pnpm test (node --test, no framework; see load-ts.mjs).

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, test } from 'node:test'

import { loadTs, repoRoot } from './load-ts.mjs'

const realFetch = globalThis.fetch
afterEach(() => { globalThis.fetch = realFetch })

const botCheck = () =>
  loadTs('lib/fan-bot-check.ts', {
    'firebase/auth': `
      export async function initializeRecaptchaConfig(auth) {
        globalThis.__bot.init.push(auth)
        if (globalThis.__bot.initError) throw new Error(globalThis.__bot.initError)
      }`,
    './firebase-client': `export const auth = 'fan-auth'; export const staffAuth = 'staff-auth'`,
  })

function harness({ blocked = false, initError = null } = {}) {
  globalThis.__bot = { init: [], asked: [], blocked, initError }
  globalThis.fetch = async (url, options) => {
    globalThis.__bot.asked.push([String(url), options?.mode])
    if (globalThis.__bot.blocked) throw new TypeError('Failed to fetch')
    return {}
  }
  return globalThis.__bot
}

test('the fan sign-in is made ready once, however often a form is used', async () => {
  const { prepareFanBotCheck } = await botCheck()
  const state = harness()
  await Promise.all([prepareFanBotCheck(), prepareFanBotCheck()])
  await prepareFanBotCheck()
  assert.deepEqual(state.init, ['fan-auth'])
  assert.deepEqual(state.asked, [['https://www.google.com/recaptcha/enterprise.js', 'no-cors']])
})

test('a blocker that stops Google leaves sign-in alone, and a later try works', async () => {
  const { prepareFanBotCheck } = await botCheck()
  const state = harness({ blocked: true })
  await prepareFanBotCheck()
  assert.deepEqual(state.init, [], 'Firebase must not be told to require a token it cannot get')
  state.blocked = false
  await prepareFanBotCheck()
  assert.deepEqual(state.init, ['fan-auth'])
})

test('while the setting is off, nothing reaches the fan', async () => {
  const { prepareFanBotCheck } = await botCheck()
  const state = harness({ initError: 'recaptchaKey undefined' })
  await assert.doesNotReject(prepareFanBotCheck())
  assert.equal(state.init.length, 1)
})

test('a refused check has its own message; other sign-in errors keep theirs', async () => {
  const { isBotCheckError } = await botCheck()
  const err = (code) => new Error(`Firebase: Error (auth/${code}).`)
  for (const code of ['missing-recaptcha-token', 'invalid-recaptcha-token', 'captcha-check-failed', 'internal-error']) {
    assert.equal(isBotCheckError(err(code)), true, code)
  }
  for (const code of ['email-already-in-use', 'invalid-credential', 'weak-password', 'popup-closed-by-user']) {
    assert.equal(isBotCheckError(err(code)), false, code)
  }
  assert.equal(isBotCheckError(new Error('Sign-up refused')), false)
  assert.equal(isBotCheckError('recaptcha'), false)
})

test('the security header lets the check run, and opens nothing else on google.com', async () => {
  const { default: config } = await loadTs('next.config.ts', {
    'botid/next/config': 'export const withBotId = (config) => config',
  })
  const [{ headers }] = await config.headers()
  const csp = headers.find((h) => h.key === 'Content-Security-Policy').value
  // Whole sources, compared exactly: `has` on a Set, never a substring of the header.
  const directive = (name) => new Set(csp.split('; ').find((d) => d.startsWith(`${name} `)).split(' ').slice(1))
  const allowed = {
    'script-src': ['https://www.google.com/recaptcha/', 'https://www.gstatic.com/recaptcha/'],
    'frame-src': ['https://www.google.com/recaptcha/', 'https://recaptcha.google.com/recaptcha/'],
    'connect-src': ['https://www.google.com/recaptcha/'],
  }
  // Every source that was there before still is.
  const before = {
    'script-src': ["'self'", 'https://www.googletagmanager.com', 'https://connect.facebook.net', 'https://apis.google.com'],
    'frame-src': ['https://www.facebook.com', 'https://*.simpli.fi'],
    'connect-src': ["'self'", 'https://firestore.googleapis.com', 'https://identitytoolkit.googleapis.com'],
  }
  for (const expected of [allowed, before]) {
    for (const [name, sources] of Object.entries(expected)) {
      for (const source of sources) assert.ok(directive(name).has(source), `${name} ${source}`)
    }
  }
  assert.equal(/https:\/\/(www|recaptcha)\.(google|gstatic)\.com(?!\/recaptcha\/)/.test(csp), false)
})

test('both fan forms use it, and the staff sign-in does not', () => {
  const read = (file) => readFileSync(path.join(repoRoot, file), 'utf8')
  for (const file of ['components/auth-modal.tsx', 'components/fight-nights/sign-up-form.tsx']) {
    assert.match(read(file), /onFocus=\{\(\) => void prepareFanBotCheck\(\)\}/, file)
  }
  assert.equal(read('app/admin/admin-auth-gate.tsx').includes('fan-bot-check'), false)
})
