// Fight-night scoring and prizes:
//  - settling or reopening a bout, and settling a prop, happen in one step: all of it lands or none of it, and doing
//    it twice changes nothing;
//  - reopening takes the points back on the night's board and on the all-time board;
//  - a tie for a prize place goes to staff, and awarding again replaces the earlier awards.
//
// Run: pnpm test (node --test, no framework; see fightnight-harness.mjs).

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { load, NIGHT, paths, setUpNight } from './fightnight-harness.mjs'

const picksActions = () => load('app/actions/fightnight-picks.ts')
const propsActions = () => load('app/actions/fightnight-props.ts')
const prizeActions = () => load('app/actions/fightnight-prizes.ts')

const standing = (uid, points, extra = {}) => ({
  userId: uid, displayName: `Fan ${uid}`, photoURL: null, points, picksMade: 2, picksWon: points / 100, joinedAt: '1',
  updatedAt: '1', ...extra,
})
const season = (uid, points, extra = {}) => ({
  userId: uid, displayName: `Fan ${uid}`, photoURL: null, points, picksMade: 9, picksWon: 7, eventsPlayed: 3,
  firstSeenAt: '1', updatedAt: '1', ...extra,
})
const pick = (uid, corner) => ({
  userId: uid, boutNumber: 1, pickedCorner: corner, pickedFighterName: '', settled: false, won: null, pointsAwarded: 0,
  createdAt: '1', settledAt: null,
})
const propPick = (uid, optionId) => ({
  userId: uid, propId: 'p1', optionId, createdAt: '1', settled: false, won: null, pointsAwarded: 0,
})

/** Ana and Ben picked red on bout 1 and yes on its prop; Cat picked blue and no. All played earlier nights. */
function setUpPicks(extra = {}) {
  const seed = {}
  for (const [uid, corner, option] of [['ana', 'fighter1', 'yes'], ['ben', 'fighter1', 'yes'], ['cat', 'fighter2', 'no']]) {
    seed[paths.pick(uid, 1)] = pick(uid, corner)
    seed[paths.propPick(uid, 'p1')] = propPick(uid, option)
    seed[paths.standing(uid)] = standing(uid, 0)
    seed[paths.season(uid)] = season(uid, 700)
  }
  return setUpNight({ ...seed, ...extra })
}

/** Points on the night's board and on the all-time board, by fan. */
const boards = (fake) =>
  Object.fromEntries(['ana', 'ben', 'cat'].map((uid) => [
    uid, [fake.doc(paths.standing(uid))?.points, fake.doc(paths.season(uid))?.points],
  ]))
/** The stored records without their times. */
const records = (fake) =>
  JSON.parse(JSON.stringify(fake.all(), (key, value) => (/(At|updatedAt)$/.test(key) ? undefined : value)))

/**
 * Stop the server after each possible write, then do the same thing again. However far it got the first time, the
 * records end up as if nothing had gone wrong.
 */
async function survivesAStop(setUp, act) {
  const whole = await setUp()
  await act()
  const expected = records(whole)
  const writes = whole.commits()
  for (let landed = 0; landed < 12; landed++) {
    const fake = await setUp()
    const before = records(fake)
    fake.stopAfter(landed)
    const stopped = await act().then(() => false, () => true)
    fake.restart()
    if (stopped) assert.deepEqual(records(fake), before, `a stop after ${landed} writes left the job half done`)
    await act()
    assert.deepEqual(records(fake), expected, `stopped after ${landed} writes`)
    if (!stopped) return writes
  }
  assert.fail('never finished')
}

// ── Settling ─────────────────────────────────────────────────────────────────

test('settling a bout scores the night and the all-time board together', async () => {
  const fake = setUpPicks()
  const { recordFightNightBoutResult } = await picksActions()
  assert.deepEqual(await recordFightNightBoutResult(NIGHT, 1, 'fighter1'), { success: true, settled: 3, winners: 2 })
  assert.deepEqual(boards(fake), { ana: [100, 800], ben: [100, 800], cat: [0, 700] })
  assert.equal(fake.doc(paths.standing('ana')).picksWon, 1)
  assert.equal(fake.doc(paths.season('ana')).picksWon, 8)
  assert.equal(fake.doc(paths.season('ana')).eventsPlayed, 3)
  assert.equal(fake.doc(paths.bout(1)).status, 'completed')
  assert.equal(fake.doc(paths.prop('p1')).status, 'locked')
  assert.deepEqual(fake.doc(paths.pick('cat', 1)).won, false)
  assert.equal(fake.commits(), 1)
})

test('a stop while settling a bout or a prop loses nothing', async () => {
  const picks = await picksActions()
  const props = await propsActions()
  await survivesAStop(async () => setUpPicks(), () => picks.recordFightNightBoutResult(NIGHT, 1, 'fighter1'))
  await survivesAStop(async () => setUpPicks(), () => props.settleProp(NIGHT, 'p1', 'yes'))
})

test('settling twice changes nothing, and tells nobody twice', async () => {
  const fake = setUpPicks()
  const picks = await picksActions()
  const props = await propsActions()
  await picks.recordFightNightBoutResult(NIGHT, 1, 'fighter1')
  await props.settleProp(NIGHT, 'p1', 'yes')
  const before = fake.all()
  const commits = fake.commits()
  const pushes = globalThis.__fightNight.pushes.length
  assert.deepEqual(await picks.recordFightNightBoutResult(NIGHT, 1, 'fighter1'), { success: true, settled: 0, winners: 0 })
  assert.deepEqual(await props.settleProp(NIGHT, 'p1', 'yes'), { success: true, settled: 0, winners: 0 })
  assert.deepEqual(fake.all(), before)
  assert.equal(fake.commits(), commits)
  assert.equal(globalThis.__fightNight.pushes.length, pushes)
})

test('a settled bout or prop keeps its result until it is reopened', async () => {
  const fake = setUpPicks()
  const picks = await picksActions()
  const props = await propsActions()
  await picks.recordFightNightBoutResult(NIGHT, 1, 'fighter1')
  await props.settleProp(NIGHT, 'p1', 'yes')
  const before = fake.all()
  const commits = fake.commits()
  const other = await picks.recordFightNightBoutResult(NIGHT, 1, 'fighter2')
  assert.equal(other.success, false)
  assert.match(other.error, /Reopen/)
  assert.equal((await props.settleProp(NIGHT, 'p1', 'no')).success, false)
  // Buttons pressed on a screen that has not caught up yet.
  await picks.markBoutLive(NIGHT, 1)
  for (const status of ['open', 'locked']) assert.equal((await props.updatePropStatus(NIGHT, 'p1', status)).success, false)
  assert.equal((await props.voidProp(NIGHT, 'p1')).success, false)
  assert.deepEqual(fake.all(), before)
  assert.equal(fake.commits(), commits)
})

test('settling a prop pays its points, and an underdog a quarter more', async () => {
  for (const [isUnderdog, pays] of [[false, 500], [true, 625]]) {
    const fake = setUpPicks()
    await fake.firestore.collection(`fightNights/${NIGHT}/props`).doc('p1').update({ isUnderdog })
    const { settleProp } = await propsActions()
    assert.deepEqual(await settleProp(NIGHT, 'p1', 'yes'), { success: true, settled: 3, winners: 2 })
    assert.deepEqual(boards(fake), { ana: [pays, 700 + pays], ben: [pays, 700 + pays], cat: [0, 700] })
    assert.equal(fake.doc(paths.propPick('ana', 'p1')).pointsAwarded, pays)
    assert.equal(fake.doc(paths.prop('p1')).correctOptionId, 'yes')
  }
})

test('settling adds a fan missing from a board, and keeps a name already on it', async () => {
  const fake = setUpPicks({ 'users/ben': { displayName: 'Ben B.', photoURL: 'https://img.test/b.png' } })
  await fake.firestore.collection(`fightNights/${NIGHT}/standings`).doc('ben').delete()
  await fake.firestore.collection('seasonStandings').doc('ben').delete()
  await (await picksActions()).recordFightNightBoutResult(NIGHT, 1, 'fighter1')
  const ben = fake.doc(paths.standing('ben'))
  assert.deepEqual([ben.displayName, ben.points, ben.picksWon, ben.picksMade], ['Ben B.', 100, 1, 0])
  const all = fake.doc(paths.season('ben'))
  assert.deepEqual([all.displayName, all.points, all.eventsPlayed], ['Ben B.', 100, 1])
  assert.equal(fake.doc(paths.standing('ana')).displayName, 'Fan ana')
})

test('a bout pick being saved when the bell rings does not get in', async () => {
  const fake = setUpNight()
  const picks = await picksActions()
  fake.beforeNextCommit(() => picks.markBoutLive(NIGHT, 1))
  const res = await picks.placeFightNightPick(NIGHT, 'token:ana', 1, 'fighter1')
  assert.deepEqual(res, { success: false, error: 'This bout is locked' })
  assert.equal(fake.doc(paths.pick('ana', 1)), undefined)
})

// ── Reopening ────────────────────────────────────────────────────────────────

const settled = async () => {
  const fake = setUpPicks()
  await (await picksActions()).recordFightNightBoutResult(NIGHT, 1, 'fighter1')
  return fake
}

test("reopening takes the points back on the night's board and the all-time board", async () => {
  const before = boards(setUpPicks())
  const fake = await settled()
  const { reopenFightNightBout } = await picksActions()
  assert.deepEqual(await reopenFightNightBout(NIGHT, 1), { success: true, unsettled: 3, pointsReversed: 200 })
  assert.deepEqual(boards(fake), before)
  assert.equal(fake.doc(paths.season('ana')).picksWon, 7)
  assert.equal(fake.doc(paths.season('ana')).eventsPlayed, 3)
  assert.deepEqual(fake.doc(paths.pick('ana', 1)), pick('ana', 'fighter1'))
  // Nothing left to take back.
  assert.equal((await reopenFightNightBout(NIGHT, 1)).success, false)
  assert.deepEqual(boards(fake), before)
})

test('a stop while reopening loses nothing', async () => {
  const { reopenFightNightBout } = await picksActions()
  await survivesAStop(settled, () => reopenFightNightBout(NIGHT, 1))
})

test('a corrected bout scores as if it had been right the first time', async () => {
  const right = setUpPicks()
  const { recordFightNightBoutResult, reopenFightNightBout } = await picksActions()
  await recordFightNightBoutResult(NIGHT, 1, 'fighter2')
  const expected = boards(right)
  const fake = await settled()
  await reopenFightNightBout(NIGHT, 1)
  await recordFightNightBoutResult(NIGHT, 1, 'fighter2')
  assert.deepEqual(boards(fake), expected)
  assert.deepEqual(expected, { ana: [0, 700], ben: [0, 700], cat: [100, 800] })
})

test('reopening leaves out a fan staff have removed from the night', async () => {
  const fake = await settled()
  await fake.firestore.collection(`fightNights/${NIGHT}/standings`).doc('ana').delete()
  await (await picksActions()).reopenFightNightBout(NIGHT, 1)
  assert.equal(fake.doc(paths.standing('ana')), undefined)
  assert.equal(fake.doc(paths.season('ana')).points, 800)
})

// ── Prizes ───────────────────────────────────────────────────────────────────

const setUpBoard = (points, prizes = {}) =>
  setUpNight({
    ...Object.fromEntries(Object.entries(points).map(([uid, p]) => [paths.standing(uid), standing(uid, p)])),
    ...Object.fromEntries(Object.entries(prizes).map(([id, p]) => [paths.prizes + id, p])),
  })
const award = async (topN, tieOrder) => (await prizeActions()).awardTopFinishers(NIGHT, { topN, prizeLabel: 'Gloves', tieOrder })
/** Who holds which place, from the stored prize records. */
const winners = (fake) =>
  fake.all(paths.prizes).map(([, p]) => `${p.position} ${p.userId}`).sort()

test('with no tie, the top places are awarded', async () => {
  const fake = setUpBoard({ ana: 300, ben: 200, cat: 100, dan: 100 })
  assert.deepEqual(await award(2), { awarded: 2, cleared: 0, ties: [] })
  assert.deepEqual(winners(fake), ['1 ana', '2 ben'])
  const [[, first]] = fake.all(paths.prizes)
  assert.deepEqual([first.prizeLabel, first.pointsEarned, first.status], ['Gloves', 300, 'pending'])
})

test('a tie for a prize place awards nothing and shows staff who is tied, for which places', async () => {
  const fake = setUpBoard({ ana: 300, ben: 200, cat: 200, dan: 200, eve: 100 })
  const { awarded, ties } = await award(3)
  assert.equal(awarded, 0)
  assert.equal(ties.length, 1)
  assert.deepEqual([ties[0].points, ties[0].places], [200, [2, 3]])
  assert.deepEqual(ties[0].fans.map((f) => f.userId), ['ben', 'cat', 'dan'])
  assert.equal(ties[0].fans[0].displayName, 'Fan ben')
  assert.deepEqual(winners(fake), [])
})

test('a tie inside the paid places counts too, and one below them does not', async () => {
  setUpBoard({ ana: 300, ben: 300, cat: 100, dan: 100 })
  assert.deepEqual((await award(2)).ties.map((t) => t.places), [[1, 2]])
  assert.deepEqual((await award(3)).ties.map((t) => t.places), [[1, 2], [3]])
})

test("staff's order settles a tie; an incomplete or invalid one does not", async () => {
  const fake = setUpBoard({ ana: 300, ben: 200, cat: 200, dan: 200 })
  for (const order of [['cat'], ['cat', 'cat'], ['cat', 'ana'], ['cat', 'nobody']]) {
    assert.equal((await award(3, order)).ties.length, 1, order.join())
    assert.deepEqual(winners(fake), [])
  }
  assert.deepEqual(await award(3, ['dan', 'ben']), { awarded: 3, cleared: 0, ties: [] })
  assert.deepEqual(winners(fake), ['1 ana', '2 dan', '3 ben'])
})

const prize = (uid, position, extra = {}) => ({
  fightNightId: NIGHT, userId: uid, position, prizeLabel: 'Old', displayName: `Fan ${uid}`, pointsEarned: 1,
  status: 'pending', notes: '', awardedAt: '1', claimedAt: null, resolvedBy: null, ...extra,
})

test('awarding again replaces the earlier awards, so each place has one winner', async () => {
  const fake = setUpBoard({ ana: 300, ben: 200 }, { x: prize('ben', 1), y: prize('ana', 2), z: prize('cat', 1, { status: 'claimed' }) })
  assert.deepEqual(await award(1), { awarded: 1, cleared: 3, ties: [] })
  assert.deepEqual(winners(fake), ['1 ana'])
  assert.deepEqual(await award(2), { awarded: 2, cleared: 0, ties: [] })
  assert.deepEqual(await award(2), { awarded: 2, cleared: 0, ties: [] })
  assert.deepEqual(winners(fake), ['1 ana', '2 ben'])
})

test('a winner who keeps the same place keeps the record of a prize already handed over', async () => {
  const claimed = prize('ana', 1, { status: 'claimed', notes: 'picked up', claimedAt: '2' })
  const fake = setUpBoard({ ana: 300, ben: 200 }, { x: claimed, y: prize('ben', 2) })
  await award(2)
  assert.deepEqual(fake.doc(`${paths.prizes}x`), claimed)
  const ben = fake.doc(`${paths.prizes}y`)
  assert.deepEqual([ben.prizeLabel, ben.pointsEarned, ben.awardedAt], ['Gloves', 200, '1'])
})

test('a stop while awarding again leaves the earlier awards as they were', async () => {
  const fake = setUpBoard({ ana: 300, ben: 200 }, { x: prize('ben', 1) })
  fake.stopAfter(0)
  await assert.rejects(award(1))
  fake.restart()
  assert.deepEqual(winners(fake), ['1 ben'])
  await award(1)
  assert.deepEqual(winners(fake), ['1 ana'])
  assert.equal(fake.commits(), 1)
})

test("the recap lists tied fans in the order of the prizes staff gave", async () => {
  const { orderByPrize } = await load('lib/prize-places.ts')
  const rows = [standing('ana', 300), standing('ben', 300), standing('cat', 300), standing('dan', 100)]
  const order = (prizes) => orderByPrize(rows, prizes).map((r) => r.userId)
  assert.deepEqual(order([{ userId: 'cat', position: 1 }, { userId: 'ana', position: 2 }]), ['cat', 'ana', 'ben', 'dan'])
  assert.deepEqual(order([]), ['ana', 'ben', 'cat', 'dan'])
  // Points still come first.
  assert.deepEqual(order([{ userId: 'dan', position: 1 }]), ['ana', 'ben', 'cat', 'dan'])
})
