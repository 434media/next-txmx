// The fan sign-up check (SP-7). The sign-up form calls app/api/fan-signup/route.ts before Firebase Auth creates the
// account, so a bot or a malformed address is refused before any account exists; the newsletter form
// (app/api/newsletter/route.ts) runs the same address check before it stores anything or calls Mailchimp. These
// tests load the real routes and the real lib/email-shape.ts against a mocked BotID, Firestore and Mailchimp
// (nothing connects anywhere). Every address is invented, on the reserved .test domain.
//
// Run: pnpm test (node --test, no framework; see load-ts.mjs).

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { loadTs } from './load-ts.mjs'

// ── Mocks ────────────────────────────────────────────────────────────────────

/** NextResponse.json as a plain record, so a test reads the status and body directly. */
const NEXT_SERVER = `
export const NextResponse = {
  json: (body, init = {}) => ({ status: init.status ?? 200, body }),
}`

const BOTID = `
export async function checkBotId() {
  globalThis.__txmxSignup.botChecks++
  return { isBot: globalThis.__txmxSignup.isBot }
}`

const EMAIL_SHAPE = { real: 'lib/email-shape.ts' }

// The flag is read once, at import, so each value is its own module source.
const flags = (fanAccounts) => `export const FAN_ACCOUNTS_ENABLED = ${fanAccounts}`

const signupRoute = (fanAccounts = true) =>
  loadTs('app/api/fan-signup/route.ts', {
    'next/server': NEXT_SERVER,
    'botid/server': BOTID,
    '../../../lib/email-shape': EMAIL_SHAPE,
    '../../../lib/feature-flags': flags(fanAccounts),
  })

const newsletterRoute = () =>
  loadTs('app/api/newsletter/route.ts', {
    'next/server': NEXT_SERVER,
    'botid/server': BOTID,
    '../../../lib/email-shape': EMAIL_SHAPE,
    '../../../lib/server/mailchimp-newsletter': `
      export async function addPendingMember(email) {
        globalThis.__txmxSignup.mailchimp.push(email)
        return globalThis.__txmxSignup.mailchimpResult
      }`,
    '../../../lib/firebase-admin': `
      const s = () => globalThis.__txmxSignup
      export const firestore = {
        collection: (name) => ({
          doc: (id) => ({
            get: async () => ({ exists: s().existing.includes(id) }),
            set: async (data, options) => { s().writes.push({ path: name + '/' + id, data, options }) },
          }),
        }),
      }`,
  })

function harness(overrides = {}) {
  globalThis.__txmxSignup = {
    isBot: false, botChecks: 0, bodyReads: 0,
    existing: [], writes: [], mailchimp: [], mailchimpResult: 'pending',
    ...overrides,
  }
  return globalThis.__txmxSignup
}

/** A request whose body is `body` (a string is parsed as JSON text), counting how often the body is read. */
function request(body, headers = {}) {
  return {
    headers: new Headers({ 'content-type': 'application/json', ...headers }),
    json: async () => {
      globalThis.__txmxSignup.bodyReads++
      return typeof body === 'string' ? JSON.parse(body) : body
    },
  }
}

// Addresses the check must refuse. Each fails for one reason.
const MALFORMED = [
  ['empty', ''],
  ['no @', 'fan.example.test'],
  ['two @', 'fan@@example.test'],
  ['an @ in the domain', 'fan@club@example.test'],
  ['nothing before @', '@example.test'],
  ['an undotted domain', 'fan@localhost'],
  ['a domain that is only a leading dot', 'fan@.test'],
  ['a domain that ends in its only dot', 'fan@test.'],
  ['a space inside', 'fan club@example.test'],
  ['a tab inside', 'fan@example\t.test'],
  ['255 characters', `${'a'.repeat(255 - '@example.test'.length)}@example.test`],
]

// ── isEmailShape (lib/email-shape.ts) ────────────────────────────────────────

test('isEmailShape accepts ordinary addresses, up to 254 characters', async () => {
  const { isEmailShape } = await loadTs('lib/email-shape.ts', {})
  for (const ok of ['fan@example.test', 'first.last+fights@mail.example.test', 'a@b.co']) {
    assert.equal(isEmailShape(ok), true, ok)
  }
  const longest = `${'a'.repeat(254 - '@example.test'.length)}@example.test`
  assert.equal(longest.length, 254)
  assert.equal(isEmailShape(longest), true)
})

test('isEmailShape refuses each malformed shape', async () => {
  const { isEmailShape } = await loadTs('lib/email-shape.ts', {})
  for (const [why, value] of MALFORMED) assert.equal(isEmailShape(value), false, why)
})

test('isEmailShape answers a long hostile input at once (no regex backtracking)', async () => {
  const { isEmailShape } = await loadTs('lib/email-shape.ts', {})
  // A backtracking pattern such as /^[^\s@]+@[^\s@]+\.[^\s@]+$/ takes quadratic time on a many-dotted domain that
  // ends in a character it refuses: about 3.5 s on this 100,000-character input, against well under 1 ms here.
  const started = performance.now()
  assert.equal(isEmailShape(`fan@${'a.'.repeat(50_000)}@`), false)
  assert.equal(isEmailShape(`fan@${'a.'.repeat(120)}@`), false)
  assert.ok(performance.now() - started < 100, 'took longer than 100 ms')
})

// ── Fan sign-up (app/api/fan-signup/route.ts) ────────────────────────────────

test('fan sign-up: a well-formed address passes the check, after the bot check', async () => {
  const { POST } = await signupRoute()
  const state = harness()
  const res = await POST(request({ email: '  fan@example.test  ' }))
  assert.deepEqual(res, { status: 200, body: { ok: true } })
  assert.equal(state.botChecks, 1)
})

test('fan sign-up: a malformed, missing or non-string address is refused with 400', async () => {
  const { POST } = await signupRoute()
  const refusal = { status: 400, body: { error: 'A valid email is required' } }
  harness()
  for (const [why, email] of MALFORMED) assert.deepEqual(await POST(request({ email })), refusal, why)
  for (const body of [{}, { email: 42 }, { email: null }, { email: ['fan@example.test'] }, null, '{not json']) {
    assert.deepEqual(await POST(request(body)), refusal, JSON.stringify(body))
  }
})

test('fan sign-up: a bot is refused with 403 before the body is read', async () => {
  const { POST } = await signupRoute()
  const state = harness({ isBot: true })
  assert.deepEqual(await POST(request({ email: 'fan@example.test' })), { status: 403, body: { error: 'Access denied' } })
  assert.equal(state.bodyReads, 0)
})

test('fan sign-up: a body over 2 KB is refused with 413 before it is read', async () => {
  const { POST } = await signupRoute()
  const state = harness()
  const res = await POST(request({ email: 'fan@example.test' }, { 'content-length': '2049' }))
  assert.deepEqual(res, { status: 413, body: { error: 'Request too large' } })
  assert.equal(state.bodyReads, 0)
  assert.equal((await POST(request({ email: 'fan@example.test' }, { 'content-length': '2048' }))).status, 200)
})

test('fan sign-up: with fan accounts switched off, every sign-up is refused with 410 and BotID is not called', async () => {
  const { POST } = await signupRoute(false)
  const state = harness()
  const res = await POST(request({ email: 'fan@example.test' }))
  assert.deepEqual(res, { status: 410, body: { error: 'Fan accounts are closed' } })
  assert.deepEqual([state.botChecks, state.bodyReads], [0, 0])
})

// ── Newsletter sign-up (app/api/newsletter/route.ts) ─────────────────────────

test('newsletter: a malformed address is refused with 400; nothing is stored and Mailchimp is not called', async () => {
  const { POST } = await newsletterRoute()
  const state = harness()
  for (const [why, email] of [...MALFORMED, ['a number', 42], ['missing', undefined]]) {
    assert.deepEqual(await POST(request({ email })), { status: 400, body: { error: 'A valid email is required' } }, why)
  }
  assert.deepEqual([state.writes, state.mailchimp], [[], []])
})

test('newsletter: a bot is refused with 403; nothing is stored and Mailchimp is not called', async () => {
  const { POST } = await newsletterRoute()
  const state = harness({ isBot: true })
  assert.equal((await POST(request({ email: 'fan@example.test' }))).status, 403)
  assert.deepEqual([state.bodyReads, state.writes, state.mailchimp], [0, [], []])
})

test('newsletter: a new address is stored and sent to Mailchimp trimmed and lowercased, as pending', async () => {
  const { POST } = await newsletterRoute()
  const state = harness()
  const res = await POST(request({ email: '  Fan@Example.TEST ' }))
  assert.deepEqual(res, { status: 200, body: { message: 'Newsletter subscription successful', confirm: true } })
  assert.equal(state.writes.length, 1)
  const [write] = state.writes
  assert.equal(write.path, 'newsletterSignups/fan@example.test')
  assert.equal(write.data.email, 'fan@example.test')
  assert.equal(write.data.source, 'txmx')
  assert.equal(write.data.createdAt, write.data.updatedAt)
  assert.equal(write.options, undefined)
  assert.deepEqual(state.mailchimp, ['fan@example.test'])
})

test('newsletter: a returning address keeps its createdAt (merge, no createdAt written)', async () => {
  const { POST } = await newsletterRoute()
  const state = harness({ existing: ['fan@example.test'], mailchimpResult: 'exists' })
  const res = await POST(request({ email: 'fan@example.test' }))
  assert.deepEqual(res, { status: 200, body: { message: 'Newsletter subscription successful', confirm: false } })
  const [write] = state.writes
  assert.deepEqual(write.options, { merge: true })
  assert.equal('createdAt' in write.data, false)
})

test('newsletter: a Mailchimp failure is a 502, not a success', async () => {
  const { POST } = await newsletterRoute()
  harness({ mailchimpResult: 'failed' })
  const res = await POST(request({ email: 'fan@example.test' }))
  assert.equal(res.status, 502)
  assert.match(res.body.error, /couldn't add you/)
})
