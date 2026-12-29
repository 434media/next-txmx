// M20 (independent review 2026-12-09): Resend v6 returns { data, error } and
// does not throw, so a rejected send used to be recorded as sent and never
// retried. These tests run the real send paths against a mocked Resend (no
// email leaves the machine) and check that a rejected send is reported as a
// failure, is not marked sent, and is retried.
//
// Run: pnpm test (node --test, no framework; see load-ts.mjs).

import assert from 'node:assert/strict'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'

import { loadTs, repoRoot, ts } from './load-ts.mjs'

// ── Mocks ────────────────────────────────────────────────────────────────────

/** Every Resend client in these tests sends through globalThis.__txmxTest.send. */
const RESEND = `
export class Resend {
  get emails() { return { send: (options) => globalThis.__txmxTest.send(options) } }
}`

const SEND_RESULT = { real: 'lib/email-send-result.ts' }

const RECAP_MOCKS = {
  resend: RESEND,
  '../../lib/email-send-result': SEND_RESULT,
  '../../lib/prize-places': { real: 'lib/prize-places.ts' },
  '../../lib/admin-auth': 'export async function requireAdmin() {}',
  './fightnight': `export async function getFightNight(id) { return { id, title: 'Test Night', slug: 'test-night' } }`,
  '../../lib/server/fan-emails': `
    export async function getStandingsWithEmails(id, { limit }) { return globalThis.__txmxTest.standings.slice(0, limit) }
    export async function getPrizesWithEmails() { return globalThis.__txmxTest.prizes }`,
  '../../lib/firebase-admin': `
    const ref = (path) => ({
      collection: (name) => ({ doc: (id) => ref([...path, name, id]) }),
      update: async (data) => { globalThis.__txmxTest.updates.push({ path: path.join('/'), data }) },
    })
    export const firestore = { collection: (name) => ({ doc: (id) => ref([name, id]) }) }`,
}

const EMAIL_MOCKS = {
  'server-only': '',
  resend: RESEND,
  '../../lib/email-send-result': SEND_RESULT,
}

// Resend v6 result shapes (resend/dist fetchRequest).
const accepted = (id) => ({ data: { id }, error: null, headers: {} })
const rejected = (name, statusCode, message) => ({ data: null, error: { name, statusCode, message }, headers: {} })
const networkFailure = () =>
  rejected('application_error', null, 'Unable to fetch data. The request could not be resolved.')

function harness(overrides) {
  globalThis.__txmxTest = { standings: [], prizes: [], updates: [], sent: [], send: async () => accepted('em_x'), ...overrides }
  const send = globalThis.__txmxTest.send
  globalThis.__txmxTest.send = async (options) => {
    globalThis.__txmxTest.sent.push(options)
    return send(options)
  }
  return globalThis.__txmxTest
}

const standing = (userId, email, extra = {}) => ({
  userId, email, displayName: `Fan ${userId}`, points: 100, picksMade: 5, picksWon: 3, ...extra,
})

// ── assertEmailSent ──────────────────────────────────────────────────────────

test('assertEmailSent returns the id of an accepted send', async () => {
  const { assertEmailSent } = await loadTs('lib/email-send-result.ts', {})
  assert.equal(assertEmailSent(accepted('em_1')), 'em_1')
})

test('assertEmailSent throws on a rejection, a network failure and a missing id', async () => {
  const { assertEmailSent } = await loadTs('lib/email-send-result.ts', {})
  assert.throws(() => assertEmailSent(rejected('validation_error', 422, 'Invalid `to` field.')), {
    name: 'EmailSendError', code: 'validation_error', statusCode: 422,
  })
  assert.throws(() => assertEmailSent(rejected('rate_limit_exceeded', 429, 'Too many requests')), {
    code: 'rate_limit_exceeded',
  })
  assert.throws(() => assertEmailSent(networkFailure()), { code: 'application_error', statusCode: null })
  assert.throws(() => assertEmailSent({ data: null, error: null }), { code: 'no_email_id' })
  assert.throws(() => assertEmailSent(undefined), { code: 'no_email_id' })
})

// ── Fight-night recap (app/actions/fightnight-recap.ts) ──────────────────────

test('recap: a rejected send is an error, gets no recapEmailSentAt, and the next run retries it', async () => {
  const { sendFightNightRecap } = await loadTs('app/actions/fightnight-recap.ts', RECAP_MOCKS)
  const prizes = [{ userId: 'u1', prizeLabel: 'Signed gloves' }]

  const first = harness({
    standings: [standing('u1', 'winner@example.test'), standing('u2', 'fan@example.test')],
    prizes,
    send: async ({ to }) =>
      to === 'winner@example.test' ? rejected('validation_error', 422, 'Domain is not verified') : accepted('em_2'),
  })
  const r1 = await sendFightNightRecap('fn1', { claimInstructions: 'Reply by Sunday to claim.' })
  assert.deepEqual([r1.sent, r1.skipped, r1.errors], [1, 0, 1])
  assert.match(r1.firstError, /validation_error/)
  // Only the accepted send is stamped; the prize winner's standing is left unstamped.
  assert.deepEqual(first.updates.map((u) => u.path), ['fightNights/fn1/standings/u2'])

  // Second run, as the admin would re-run it: u2 carries its stamp, u1 has none.
  const stamp = first.updates[0].data.recapEmailSentAt
  const second = harness({
    standings: [standing('u1', 'winner@example.test'), standing('u2', 'fan@example.test', { recapEmailSentAt: stamp })],
    prizes,
    send: async () => accepted('em_3'),
  })
  const r2 = await sendFightNightRecap('fn1', { claimInstructions: 'Reply by Sunday to claim.' })
  assert.deepEqual([r2.sent, r2.skipped, r2.errors], [1, 1, 0])
  assert.deepEqual(second.sent.map((o) => o.to), ['winner@example.test'])
  assert.match(second.sent[0].html, /Signed gloves/)
  assert.match(second.sent[0].html, /Reply by Sunday to claim\./)
  assert.deepEqual(second.updates.map((u) => u.path), ['fightNights/fn1/standings/u1'])
})

test('recap: a network failure or a missing id is an error and stamps nothing', async () => {
  const { sendFightNightRecap } = await loadTs('app/actions/fightnight-recap.ts', RECAP_MOCKS)
  const state = harness({
    standings: [standing('u1', 'a@example.test'), standing('u2', 'b@example.test')],
    send: async ({ to }) => (to === 'a@example.test' ? networkFailure() : { data: null, error: null }),
  })
  const r = await sendFightNightRecap('fn1')
  assert.deepEqual([r.sent, r.skipped, r.errors], [0, 0, 2])
  assert.match(r.firstError, /application_error/)
  assert.deepEqual(state.updates, [])
})

test('recap: tied fans are listed in the order of their prizes, in the emails and in the preview', async () => {
  const { sendFightNightRecap, getRecapEmailPreview } = await loadTs('app/actions/fightnight-recap.ts', RECAP_MOCKS)
  const names = ['Ana', 'Ben', 'Cat', 'Dan']
  const state = harness({
    standings: names.map((displayName) => standing(displayName, `${displayName}@example.test`, { displayName })),
    prizes: [{ userId: 'Dan', position: 1, prizeLabel: 'Signed gloves' }, { userId: 'Cat', position: 2, prizeLabel: 'Gloves' }],
    send: async () => accepted('em_4'),
  })
  await sendFightNightRecap('fn1')
  // The last fan's email names the others only in the top three.
  const listed = (html) => ['Dan', 'Cat', 'Ana'].map((name) => html.lastIndexOf(name))
  const last = state.sent.at(-1)
  assert.equal(last.to, 'Ben@example.test')
  for (const html of [last.html, await getRecapEmailPreview('fn1')]) {
    const at = listed(html)
    assert.ok(at[0] > 0 && at[0] < at[1] && at[1] < at[2], at.join())
  }
})

// ── Winner and subscription emails (app/actions/email.ts) ────────────────────

test('winner batch: a rejected send comes back as error, not sent, and the log names no address', async (t) => {
  const { sendEventWinnerEmailsBatch } = await loadTs('app/actions/email.ts', EMAIL_MOCKS)
  harness({
    send: async ({ to }) => (to === 'first@example.test' ? rejected('rate_limit_exceeded', 429, 'Too many requests') : accepted('em_9')),
  })
  const logged = t.mock.method(console, 'error', () => {})
  const event = { eventId: 'test-night', eventName: 'Test Night', venue: 'Hall', city: 'San Antonio', date: '2026-12-01', promoter: 'TXMX Boxing', urlPath: 'fight-nights' }
  const winner = (userId, email, position) => ({
    userId, email, displayName: `Fan ${userId}`, position, spEarned: 500, prizeLabel: 'Gloves', claimInstructions: 'Reply to claim.',
  })
  const r = await sendEventWinnerEmailsBatch(event, [
    winner('u1', 'first@example.test', 1),
    winner('u2', 'second@example.test', 2),
    winner('u3', null, 3),
  ])
  assert.deepEqual([r.sent, r.skipped, r.errors], [1, 1, 1])
  assert.deepEqual(r.results.map((x) => x.status), ['error', 'sent', 'skipped'])
  assert.equal(logged.mock.callCount(), 1)
  const line = logged.mock.calls[0].arguments.join(' ')
  assert.match(line, /rate_limit_exceeded/)
  assert.doesNotMatch(line, /@example\.test/)
})

test('subscription confirmation and event welcome throw on a rejected send', async () => {
  const { sendSubscriptionConfirmation, sendEventWelcomeEmail } = await loadTs('app/actions/email.ts', EMAIL_MOCKS)
  harness({ send: async () => rejected('validation_error', 422, 'Domain is not verified') })
  await assert.rejects(sendSubscriptionConfirmation('fan@example.test', 'Ana Fan'), {
    name: 'EmailSendError', code: 'validation_error',
  })
  const event = { eventId: 'e1', eventName: 'Test Night', venue: 'Hall', city: 'San Antonio', date: '2026-12-01', promoter: 'TXMX' }
  await assert.rejects(sendEventWelcomeEmail('fan@example.test', 'Ana', event), { code: 'validation_error' })

  harness({ send: async () => accepted('em_ok') })
  await sendSubscriptionConfirmation('fan@example.test', 'Ana Fan')
  await sendEventWelcomeEmail('fan@example.test', 'Ana', event)
})

// ── The contract: every send result is inspected (review check CHK-15 (d)) ───

function sourceFiles(dir) {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name)
    if (statSync(full).isDirectory()) return name === 'node_modules' || name.startsWith('.') ? [] : sourceFiles(full)
    return /\.(ts|tsx)$/.test(name) ? [full] : []
  })
}

test('every emails.send( in app/, lib/ and components/ is wrapped in assertEmailSent(await …)', () => {
  const unwrapped = []
  let calls = 0
  for (const file of ['app', 'lib', 'components'].flatMap((d) => sourceFiles(path.join(repoRoot, d)))) {
    const kind = file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS
    const sf = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true, kind)
    const visit = (node) => {
      if (
        ts.isCallExpression(node) &&
        ts.isPropertyAccessExpression(node.expression) &&
        node.expression.name.text === 'send' &&
        ts.isPropertyAccessExpression(node.expression.expression) &&
        node.expression.expression.name.text === 'emails'
      ) {
        calls++
        const awaited = node.parent
        const wrapped =
          ts.isAwaitExpression(awaited) &&
          ts.isCallExpression(awaited.parent) &&
          ts.isIdentifier(awaited.parent.expression) &&
          awaited.parent.expression.text === 'assertEmailSent'
        if (!wrapped) {
          const line = sf.getLineAndCharacterOfPosition(node.getStart()).line + 1
          unwrapped.push(`${path.relative(repoRoot, file)}:${line}`)
        }
      }
      ts.forEachChild(node, visit)
    }
    visit(sf)
  }
  assert.deepEqual(unwrapped, [], 'emails.send( results must go through assertEmailSent')
  // Four sends exist today (recap, subscription, event welcome, winner); a
  // drop to zero would mean the scan stopped finding them.
  assert.ok(calls >= 4, `expected at least 4 emails.send( calls, found ${calls}`)
})
