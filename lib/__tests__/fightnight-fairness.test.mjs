// Fight nights are fair and picks are private:
//  - correcting a bout's result keeps its picks and props closed to fans;
//  - a prop about the whole night closes at the first bell, with no step for staff;
//  - a fan reads their own picks and votes, by their verified sign-in; everyone else gets totals.
//
// Run: pnpm test (node --test, no framework; see fightnight-harness.mjs).

import assert from 'node:assert/strict'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'

import { load, NIGHT, paths, setUpNight, token } from './fightnight-harness.mjs'
import { repoRoot } from './load-ts.mjs'

const picksActions = () => load('app/actions/fightnight-picks.ts')
const propsActions = () => load('app/actions/fightnight-props.ts')
const refused = async (result, why) => {
  const { success, error } = await result
  assert.equal(success, false, 'the pick was accepted')
  if (why) assert.match(error, why)
}

// ── Correcting a result ──────────────────────────────────────────────────────

test('reopening a bout to correct its result keeps its picks and props closed to fans', async () => {
  const fake = setUpNight()
  const picks = await picksActions()
  const props = await propsActions()
  await picks.placeFightNightPick(NIGHT, token('ana'), 1, 'fighter1')
  await picks.markBoutLive(NIGHT, 1)
  await picks.recordFightNightBoutResult(NIGHT, 1, 'fighter1')

  const res = await picks.reopenFightNightBout(NIGHT, 1)
  assert.equal(res.success, true)
  assert.equal(fake.doc(paths.bout(1)).winnerCorner, null)
  assert.equal(fake.doc(paths.bout(1)).status, 'live')

  await refused(picks.placeFightNightPick(NIGHT, token('ana'), 1, 'fighter2'), /locked/)
  await refused(picks.placeFightNightPick(NIGHT, token('ben'), 1, 'fighter2'), /locked/)
  assert.equal(fake.doc(paths.pick('ana', 1)).pickedCorner, 'fighter1')
  assert.equal(fake.doc(paths.pick('ben', 1)), undefined)

  assert.equal(fake.doc(paths.prop('p1')).status, 'locked')
  await refused(props.placePropPick(NIGHT, token('ana'), 'p1', 'yes'), /no longer accepting/)
})

test('after a correction, the right result can be declared and scores the picks made before the bell', async () => {
  const fake = setUpNight()
  const picks = await picksActions()
  await picks.placeFightNightPick(NIGHT, token('ana'), 1, 'fighter1')
  await picks.placeFightNightPick(NIGHT, token('ben'), 1, 'fighter2')
  await picks.recordFightNightBoutResult(NIGHT, 1, 'fighter1')
  await picks.reopenFightNightBout(NIGHT, 1)
  assert.deepEqual(await picks.recordFightNightBoutResult(NIGHT, 1, 'fighter2'), { success: true, settled: 2, winners: 1 })
  assert.equal(fake.doc(paths.standing('ana')).points, 0)
  assert.equal(fake.doc(paths.standing('ben')).points, 100)
})

// ── Props about the whole night ──────────────────────────────────────────────

test('starting the first bout locks its own props and the ones about the whole night, and no others', async () => {
  const fake = setUpNight()
  const props = await propsActions()
  assert.deepEqual(await props.placePropPick(NIGHT, token('ana'), 'night', 'yes'), { success: true })
  await (await picksActions()).markBoutLive(NIGHT, 1)
  assert.equal(fake.doc(paths.prop('p1')).status, 'locked')
  assert.equal(fake.doc(paths.prop('night')).status, 'locked')
  assert.equal(fake.doc(paths.prop('p2')).status, 'open')
  await refused(props.placePropPick(NIGHT, token('ana'), 'night', 'no'))
  assert.equal(fake.doc(paths.propPick('ana', 'night')).optionId, 'yes')
  assert.deepEqual(await props.placePropPick(NIGHT, token('ana'), 'p2', 'yes'), { success: true })
})

test('declaring a winner without starting the bout locks the same props', async () => {
  const fake = setUpNight()
  await (await picksActions()).recordFightNightBoutResult(NIGHT, 1, 'draw')
  assert.equal(fake.doc(paths.prop('p1')).status, 'locked')
  assert.equal(fake.doc(paths.prop('night')).status, 'locked')
  assert.equal(fake.doc(paths.prop('p2')).status, 'open')
})

test('marking the night live or completed locks the props about the whole night', async () => {
  const { updateFightNight } = await load('app/actions/fightnight.ts')
  for (const status of ['live', 'completed']) {
    const fake = setUpNight()
    await updateFightNight(NIGHT, { status })
    assert.equal(fake.doc(paths.night).status, status)
    assert.equal(fake.doc(paths.prop('night')).status, 'locked', status)
    assert.equal(fake.doc(paths.prop('p1')).status, 'open', status)
  }
  const fake = setUpNight()
  await updateFightNight(NIGHT, { status: 'doors_open', title: 'New title' })
  assert.equal(fake.doc(paths.prop('night')).status, 'open')
})

test('a pick on the whole night is refused after the first bell even if the prop still says open', async () => {
  const { placePropPick } = await propsActions()
  const pick = () => placePropPick(NIGHT, token('ana'), 'night', 'yes')
  const started = {
    'the night is live': { path: paths.night, status: 'live' },
    'the night is over': { path: paths.night, status: 'completed' },
    'a bout is under way': { path: paths.bout(2), status: 'live' },
    'a bout is over': { path: paths.bout(3), status: 'completed' },
  }
  for (const [name, { path: at, status }] of Object.entries(started)) {
    const fake = setUpNight()
    await fake.firestore.collection(at.split('/').slice(0, -1).join('/')).doc(at.split('/').pop()).update({ status })
    assert.equal(fake.doc(paths.prop('night')).status, 'open')
    assert.equal((await pick()).success, false, name)
    assert.equal(fake.doc(paths.propPick('ana', 'night')), undefined, name)
  }
  setUpNight()
  assert.deepEqual(await pick(), { success: true })
})

test('a pick being saved when the bell rings does not get in', async () => {
  const fake = setUpNight()
  const picks = await picksActions()
  const { placePropPick } = await propsActions()
  fake.beforeNextCommit(() => picks.markBoutLive(NIGHT, 1))
  await refused(placePropPick(NIGHT, token('ana'), 'night', 'yes'))
  assert.equal(fake.doc(paths.propPick('ana', 'night')), undefined)
})

test('a changed prop pick replaces the answer and counts once', async () => {
  const fake = setUpNight()
  const { placePropPick } = await propsActions()
  await placePropPick(NIGHT, token('ana'), 'p1', 'yes')
  await placePropPick(NIGHT, token('ana'), 'p1', 'no')
  await placePropPick(NIGHT, token('ana'), 'p1', 'no')
  assert.equal(fake.doc(paths.propPick('ana', 'p1')).optionId, 'no')
  assert.equal(fake.doc(paths.standing('ana')).picksMade, 1)
  await refused(placePropPick(NIGHT, token('ana'), 'p1', 'maybe'), /Invalid option/)
  await refused(placePropPick(NIGHT, 'not-a-token', 'p1', 'yes'), /Not signed in/)
})

test('staff can reopen a prop about the whole night before the first bell, not after', async () => {
  const fake = setUpNight()
  const props = await propsActions()
  await props.updatePropStatus(NIGHT, 'night', 'locked')
  assert.deepEqual(await props.updatePropStatus(NIGHT, 'night', 'open'), { success: true })
  assert.equal(fake.doc(paths.prop('night')).status, 'open')
  await (await picksActions()).markBoutLive(NIGHT, 1)
  await refused(props.updatePropStatus(NIGHT, 'night', 'open'), /first bell/)
  assert.equal(fake.doc(paths.prop('night')).status, 'locked')
  // A prop tied to a bout stays the staff's call.
  assert.deepEqual(await props.updatePropStatus(NIGHT, 'p1', 'open'), { success: true })
})

test('a prop about the whole night made after the first bell starts locked', async () => {
  const fake = setUpNight()
  const props = await propsActions()
  const make = (boutNumber) => props.createProp(NIGHT, { title: 'T', options: [{ label: 'A' }, { label: 'B' }], boutNumber })
  assert.equal((await make(null)).status, 'open')
  await (await picksActions()).markBoutLive(NIGHT, 1)
  const late = await make(null)
  assert.equal(late.status, 'locked')
  assert.equal(fake.doc(paths.prop(late.id)).status, 'locked')
  assert.equal((await make(2)).status, 'open')
  await props.updateProp(NIGHT, 'p2', { boutNumber: null })
  assert.equal(fake.doc(paths.prop('p2')).status, 'locked')
})

// ── Private picks ────────────────────────────────────────────────────────────

const VOTE = (uid) => [`fightNights/${NIGHT}/pollVotes/${uid}_q1`, { userId: uid, pollId: 'q1', optionIndex: 0, votedAt: '1' }]
const PROP_PICK = (uid, optionId) => [
  paths.propPick(uid, 'p1'),
  { userId: uid, propId: 'p1', optionId, createdAt: '1', settled: false, won: null, pointsAwarded: 0 },
]
const PICK = (uid, pickedCorner) => [paths.pick(uid, 1), { userId: uid, boutNumber: 1, pickedCorner, settled: false }]
const PRIZE = {
  userId: 'ana', position: 1, prizeLabel: 'Gloves', displayName: 'Ana', pointsEarned: 300, status: 'claimed',
  notes: 'a staff note', resolvedBy: 'staff-1', awardedAt: '1', claimedAt: '2', email: 'ana@example.test',
}

test('a fan reads their own prop picks and poll votes, by their verified sign-in', async () => {
  setUpNight(Object.fromEntries([PROP_PICK('ana', 'yes'), PROP_PICK('ben', 'no'), VOTE('ana'), VOTE('ben')]))
  globalThis.__fightNight.staff = false
  const { getMyPropPicks } = await propsActions()
  const { getMyPollVotes } = await load('app/actions/fightnight-polls.ts')
  assert.deepEqual((await getMyPropPicks(NIGHT, token('ana'))).map((p) => p.userId), ['ana'])
  assert.deepEqual((await getMyPollVotes(NIGHT, token('ana'))).map((v) => v.userId), ['ana'])
  for (const notAToken of ['ana', '', undefined, null, { uid: 'ana' }]) {
    assert.deepEqual(await getMyPropPicks(NIGHT, notAToken), [])
    assert.deepEqual(await getMyPollVotes(NIGHT, notAToken), [])
  }
})

test("another fan's picks, votes and the prize records need a staff sign-in", async () => {
  setUpNight(Object.fromEntries([PROP_PICK('ana', 'yes'), VOTE('ana'), PICK('ana', 'fighter1'), [`${paths.prizes}z`, PRIZE]]))
  const props = await propsActions()
  const polls = await load('app/actions/fightnight-polls.ts')
  const picks = await picksActions()
  const prizes = await load('app/actions/fightnight-prizes.ts')
  const reads = {
    propPicks: () => props.getUserPropPicks(NIGHT, 'ana'),
    pollVotes: () => polls.getUserVotesForFightNight(NIGHT, 'ana'),
    picks: () => picks.getUserPicks(NIGHT, 'ana'),
    prizes: () => prizes.getPrizes(NIGHT),
  }
  for (const [name, read] of Object.entries(reads)) assert.equal((await read()).length, 1, name)
  globalThis.__fightNight.staff = false
  for (const [name, read] of Object.entries(reads)) await assert.rejects(read(), /Not signed in/, name)
  assert.equal(polls.getUserVote, undefined)
})

test('the recap names the prize winners and carries nothing else from the record', async () => {
  setUpNight({ [`${paths.prizes}z`]: PRIZE })
  globalThis.__fightNight.staff = false
  const { getPrizeWinners } = await load('lib/server/fightnight-public.ts')
  assert.deepEqual(await getPrizeWinners(NIGHT), [
    { id: 'z', userId: 'ana', position: 1, displayName: 'Ana', prizeLabel: 'Gloves' },
  ])
})

test('the pick totals are right, open to everyone, and name nobody', async () => {
  setUpNight(Object.fromEntries([
    PROP_PICK('ana', 'yes'), PROP_PICK('ben', 'no'), PROP_PICK('cat', 'yes'),
    PICK('ana', 'fighter1'), PICK('ben', 'fighter2'), PICK('cat', 'fighter2'),
  ]))
  globalThis.__fightNight.staff = false
  const { GET } = await load('app/api/fight-nights/[id]/pick-totals/route.ts')
  const res = await GET(new Request('https://txmx.test/'), { params: Promise.resolve({ id: NIGHT }) })
  assert.equal(res.status, 200)
  assert.match(res.headers.get('cache-control'), /s-maxage=\d+/)
  const body = await res.text()
  assert.deepEqual(JSON.parse(body), {
    bouts: { 1: { fighter1: 1, fighter2: 2, total: 3 } },
    props: { p1: { byOption: { yes: 2, no: 1 }, total: 3 } },
  })
  assert.doesNotMatch(body, /ana|ben|cat/)
})

// The rules file is not run here (that needs Google's emulator): each `allow read` condition is evaluated on its own.
test('firestore.rules: a fan reads only their own picks and votes; prize records stay on the server', () => {
  const rules = readFileSync(path.join(repoRoot, 'firestore.rules'), 'utf8').replace(/\/\/.*$/gm, '')
  const mayRead = (collection, auth, resource) => {
    const allow = [...rules.matchAll(new RegExp(`match /${collection}/\\{\\w+\\} \\{\\s*allow read: if ([^;]+);\\s*\\}`, 'g'))]
    assert.equal(allow.length, 1, collection)
    return new Function('request', 'resource', `return ${allow[0][1]}`)({ auth }, resource)
  }
  const anas = { data: { userId: 'ana' } }
  for (const collection of ['picks', 'propPicks', 'pollVotes']) {
    assert.equal(mayRead(collection, { uid: 'ana' }, anas), true, collection)
    assert.equal(mayRead(collection, { uid: 'ben' }, anas), false, collection)
    assert.equal(mayRead(collection, null, anas), false, collection)
  }
  assert.equal(mayRead('prizes', { uid: 'ana' }, anas), false)
  // Public surfaces are unchanged.
  for (const collection of ['bouts', 'standings']) assert.equal(mayRead(collection, null, anas), true, collection)
  for (const collection of ['props', 'polls']) assert.equal(mayRead(collection, { uid: 'ben' }, anas), true, collection)
})

test('every browser listener on picks asks for the signed-in fan only, so the rules let it through', () => {
  const files = []
  const walk = (dir) => {
    for (const name of readdirSync(path.join(repoRoot, dir))) {
      const rel = `${dir}/${name}`
      if (statSync(path.join(repoRoot, rel)).isDirectory()) walk(rel)
      else if (/\.tsx?$/.test(name)) files.push(rel)
    }
  }
  walk('app')
  walk('components')
  let listeners = 0
  for (const file of files) {
    const source = readFileSync(path.join(repoRoot, file), 'utf8')
    if (!source.includes('firebase/firestore"')) continue
    for (const m of source.matchAll(/"(picks|propPicks|pollVotes|prizes)"/g)) {
      const before = source.slice(0, m.index)
      if (!/(collection|\w*doc\w*)\(\s*db,[^()]*$/i.test(before)) continue
      listeners++
      assert.notEqual(m[1], 'prizes', file)
      assert.match(before, /collection\(\s*db,[^()]*$/, `${file}: read ${m[1]} with a query, not by document id`)
      assert.match(source.slice(m.index), /^"\w+"\s*\),\s*where\("userId", "==", user\.uid\)/, `${file}: ${m[1]}`)
    }
  }
  assert.ok(listeners >= 5, `found ${listeners}`)
})
