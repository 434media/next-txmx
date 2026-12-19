// The server-side gates in front of /admin and the cron routes, each of which fails closed:
//  - lib/admin-allowlist.ts: an admin is a verified email on ADMIN_EMAILS; an empty list means nobody.
//  - lib/admin-session-token.ts: the signed admin session cookie; a missing or short secret, a bad signature, an
//    expired or malformed token all mean no session.
//  - lib/cron-auth.ts: cron and ops routes need `Authorization: Bearer $CRON_SECRET`; no secret set means 503.
// The real modules run against node:crypto. Every address and secret here is invented for the test.
//
// Run: pnpm test (node --test, no framework; see load-ts.mjs).

import assert from 'node:assert/strict'
import { afterEach, beforeEach, test } from 'node:test'

import { loadTs } from './load-ts.mjs'

const CRYPTO = "export { createHash, createHmac, timingSafeEqual } from 'node:crypto'"
const NEXT_SERVER = `
export const NextResponse = {
  json: (body, init = {}) => ({ status: init.status ?? 200, body }),
}`

let savedEnv
beforeEach(() => {
  savedEnv = { ADMIN_SESSION_SECRET: process.env.ADMIN_SESSION_SECRET, CRON_SECRET: process.env.CRON_SECRET }
  delete process.env.ADMIN_SESSION_SECRET
  delete process.env.CRON_SECRET
})
afterEach(() => {
  for (const [k, v] of Object.entries(savedEnv)) {
    if (v === undefined) delete process.env[k]
    else process.env[k] = v
  }
})

// ── Admin allowlist (lib/admin-allowlist.ts) ─────────────────────────────────

test('admin allowlist: ADMIN_EMAILS is parsed lowercased and trimmed; blank entries are dropped', async () => {
  const { parseAdminEmails } = await loadTs('lib/admin-allowlist.ts', {})
  for (const raw of [undefined, null, '', ' , ,']) assert.equal(parseAdminEmails(raw).size, 0, String(raw))
  assert.deepEqual(
    [...parseAdminEmails(' Staff@Example.TEST ,editor@example.test,, ')],
    ['staff@example.test', 'editor@example.test']
  )
})

test('admin allowlist: only a verified email on the list is an admin; an empty list admits nobody', async () => {
  const { isAllowlistedAdmin, parseAdminEmails } = await loadTs('lib/admin-allowlist.ts', {})
  const list = parseAdminEmails('staff@example.test')
  assert.equal(isAllowlistedAdmin({ email: 'Staff@Example.test', email_verified: true }, list), true)
  assert.equal(isAllowlistedAdmin({ email: 'staff@example.test', email_verified: true }, new Set()), false)
  for (const verified of [false, null, undefined, 'true', 1]) {
    assert.equal(isAllowlistedAdmin({ email: 'staff@example.test', email_verified: verified }, list), false, String(verified))
  }
  assert.equal(isAllowlistedAdmin({ email: 'fan@example.test', email_verified: true }, list), false)
  assert.equal(isAllowlistedAdmin({ email: '', email_verified: true }, list), false)
  assert.equal(isAllowlistedAdmin({ email_verified: true }, list), false)
})

// ── Admin session token (lib/admin-session-token.ts) ─────────────────────────

const SECRET = 'invented-test-secret-0123456789abcdef' // 37 bytes; not a real value
const NOW = Date.UTC(2026, 11, 1)
const PAYLOAD = { email: 'staff@example.test', uid: 'uid-test-1', exp: NOW + 60_000 }
const loadToken = () => loadTs('lib/admin-session-token.ts', { 'node:crypto': CRYPTO })

test('admin session: no secret, or one under 32 bytes, means no token is issued or accepted', async () => {
  const { adminSessionSecret, signAdminSession, verifyAdminSession } = await loadToken()
  assert.equal(adminSessionSecret(undefined), null)
  assert.equal(adminSessionSecret(''), null)
  assert.equal(adminSessionSecret('x'.repeat(31)), null)
  assert.notEqual(adminSessionSecret('x'.repeat(32)), null)
  // Defaults read ADMIN_SESSION_SECRET, which is unset here.
  assert.equal(signAdminSession(PAYLOAD), null)
  const token = signAdminSession(PAYLOAD, adminSessionSecret(SECRET))
  assert.equal(verifyAdminSession(token, NOW), null)
  process.env.ADMIN_SESSION_SECRET = 'y'.repeat(31)
  assert.equal(verifyAdminSession(token, NOW), null)
})

test('admin session: a token signed with the secret verifies until it expires', async () => {
  const { adminSessionSecret, signAdminSession, verifyAdminSession } = await loadToken()
  const secret = adminSessionSecret(SECRET)
  const token = signAdminSession(PAYLOAD, secret)
  assert.deepEqual(verifyAdminSession(token, NOW, secret), PAYLOAD)
  assert.deepEqual(verifyAdminSession(token, PAYLOAD.exp - 1, secret), PAYLOAD)
  assert.equal(verifyAdminSession(token, PAYLOAD.exp, secret), null)
  // The default secret is ADMIN_SESSION_SECRET.
  process.env.ADMIN_SESSION_SECRET = SECRET
  assert.deepEqual(verifyAdminSession(token, NOW), PAYLOAD)
})

test('admin session: a changed payload, a changed signature or another secret is refused', async () => {
  const { adminSessionSecret, signAdminSession, verifyAdminSession } = await loadToken()
  const secret = adminSessionSecret(SECRET)
  const [data, mac] = signAdminSession(PAYLOAD, secret).split('.')
  const forged = Buffer.from(JSON.stringify({ ...PAYLOAD, email: 'intruder@example.test' })).toString('base64url')
  assert.equal(verifyAdminSession(`${forged}.${mac}`, NOW, secret), null)
  const flipped = `${mac.slice(0, -1)}${mac.endsWith('A') ? 'B' : 'A'}`
  assert.equal(verifyAdminSession(`${data}.${flipped}`, NOW, secret), null)
  const other = signAdminSession(PAYLOAD, adminSessionSecret(`${SECRET}-other`))
  assert.equal(verifyAdminSession(other, NOW, secret), null)
})

test('admin session: malformed tokens and incomplete payloads are refused', async () => {
  const { adminSessionSecret, signAdminSession, verifyAdminSession } = await loadToken()
  const secret = adminSessionSecret(SECRET)
  for (const token of [undefined, null, '', 'abc', 'a.b.c', '.', `${signAdminSession(PAYLOAD, secret)}.x`]) {
    assert.equal(verifyAdminSession(token, NOW, secret), null, String(token))
  }
  for (const payload of [
    { uid: 'uid-test-1', exp: NOW + 60_000 },
    { email: 'staff@example.test', uid: 7, exp: NOW + 60_000 },
    { email: 'staff@example.test', uid: 'uid-test-1', exp: String(NOW + 60_000) },
    { email: 'staff@example.test', uid: 'uid-test-1', exp: Infinity },
  ]) {
    assert.equal(verifyAdminSession(signAdminSession(payload, secret), NOW, secret), null, JSON.stringify(payload))
  }
})

// ── Cron secret (lib/cron-auth.ts) ───────────────────────────────────────────

const CRON = 'invented-cron-secret' // not a real value
const loadCron = () => loadTs('lib/cron-auth.ts', { 'node:crypto': CRYPTO, 'next/server': NEXT_SERVER })
const cronRequest = (authorization) =>
  new Request('https://txmx.test/api/cron/test', authorization === undefined ? {} : { headers: { authorization } })

test('cron secret: with CRON_SECRET unset every call is refused with 503, even with a header', async (t) => {
  const { requireCronSecret } = await loadCron()
  t.mock.method(console, 'error', () => {})
  assert.deepEqual(requireCronSecret(cronRequest(`Bearer ${CRON}`)), { status: 503, body: { error: 'Server misconfigured' } })
  assert.deepEqual(requireCronSecret(cronRequest('Bearer ')), { status: 503, body: { error: 'Server misconfigured' } })
})

test('cron secret: only the exact bearer secret is let through', async () => {
  const { requireCronSecret } = await loadCron()
  process.env.CRON_SECRET = CRON
  assert.equal(requireCronSecret(cronRequest(`Bearer ${CRON}`)), null)
  const unauthorized = { status: 401, body: { error: 'Unauthorized' } }
  for (const header of [undefined, '', 'Bearer ', CRON, `bearer ${CRON}`, `Bearer ${CRON}x`, `Bearer ${CRON.slice(1)}`, `Basic ${CRON}`]) {
    assert.deepEqual(requireCronSecret(cronRequest(header)), unauthorized, String(header))
  }
})
