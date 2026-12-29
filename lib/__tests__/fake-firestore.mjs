// An in-memory Firestore for the fight-night tests: the parts of the Admin SDK those modules use, with the behavior
// the tests depend on.
//  - Every single write, batch and transaction is one commit, and a commit lands whole or not at all.
//  - `stopAfter(n)` lets n more commits land, then fails every later one: a server that stops halfway.
//  - A transaction must read before it writes, and runs again when something it read has changed.
// No network, no credentials, no real data.

const clone = (value) => structuredClone(value)

export function fakeFirestore(seed = {}) {
  const docs = new Map(Object.entries(clone(seed)))
  let commits = 0
  let limit = Infinity
  let nextId = 0
  let beforeCommit = null

  function commit(writes) {
    if (writes.length === 0) return
    if (commits >= limit) throw new Error('the server stopped')
    const after = new Map(docs)
    for (const w of writes) {
      if (w.type === 'delete') after.delete(w.path)
      else if (w.type === 'update') {
        if (!after.has(w.path)) throw new Error(`NOT_FOUND: ${w.path}`)
        after.set(w.path, { ...after.get(w.path), ...clone(w.data) })
      } else after.set(w.path, w.merge ? { ...after.get(w.path), ...clone(w.data) } : clone(w.data))
    }
    docs.clear()
    for (const [k, v] of after) docs.set(k, v)
    commits++
  }

  const snapshot = (ref) => {
    const data = docs.get(ref.path)
    return {
      id: ref.id,
      ref,
      exists: data !== undefined,
      data: () => (data === undefined ? undefined : clone(data)),
      get: (field) => clone(data?.[field]),
    }
  }

  function docRef(path) {
    const ref = {
      kind: 'doc',
      path,
      id: path.split('/').pop(),
      collection: (name) => collectionRef(`${path}/${name}`),
      read: () => snapshot(ref),
      get: async () => snapshot(ref),
      set: async (data, options) => commit([{ type: 'set', path, data, merge: options?.merge }]),
      update: async (data) => commit([{ type: 'update', path, data }]),
      delete: async () => commit([{ type: 'delete', path }]),
    }
    return ref
  }

  const OPS = {
    '==': (a, b) => a === b,
    '!=': (a, b) => a !== undefined && a !== null && a !== b,
    in: (a, b) => b.includes(a),
    '>=': (a, b) => a >= b,
  }

  function query(path, filters = [], order = null, max = Infinity) {
    const read = () => {
      let found = [...docs.keys()]
        .filter((p) => p.startsWith(`${path}/`) && !p.slice(path.length + 1).includes('/'))
        .sort()
        .map((p) => snapshot(docRef(p)))
        .filter((d) => filters.every(([field, op, value]) => OPS[op](d.get(field), value)))
      if (order) {
        const [field, direction] = order
        const sign = direction === 'desc' ? -1 : 1
        found = found
          .filter((d) => d.get(field) !== undefined)
          .sort((a, b) => sign * (a.get(field) > b.get(field) ? 1 : a.get(field) < b.get(field) ? -1 : 0))
      }
      found = found.slice(0, max)
      return { docs: found, size: found.length, empty: found.length === 0 }
    }
    return {
      kind: 'query',
      path,
      read,
      get: async () => read(),
      where: (...f) => query(path, [...filters, f], order, max),
      orderBy: (field, direction = 'asc') => query(path, filters, [field, direction], max),
      limit: (n) => query(path, filters, order, n),
      select: () => query(path, filters, order, max),
      count: () => ({ get: async () => ({ data: () => ({ count: read().size }) }) }),
    }
  }

  const collectionRef = (path) => ({
    ...query(path),
    doc: (id) => docRef(`${path}/${id ?? `auto-${++nextId}`}`),
    add: async (data) => {
      const ref = docRef(`${path}/auto-${++nextId}`)
      await ref.set(data)
      return ref
    },
  })

  function buffer() {
    const writes = []
    const push = (w) => writes.push(w)
    return {
      writes,
      set: (ref, data, options) => push({ type: 'set', path: ref.path, data, merge: options?.merge }),
      update: (ref, data) => push({ type: 'update', path: ref.path, data }),
      delete: (ref) => push({ type: 'delete', path: ref.path }),
    }
  }

  const contents = (snap) => JSON.stringify(snap.docs ? snap.docs.map((d) => [d.ref.path, d.data()]) : snap.data())

  const firestore = {
    collection: collectionRef,
    getAll: async (...refs) => refs.map((r) => r.read()),
    batch: () => {
      const { writes, ...ops } = buffer()
      return { ...ops, commit: async () => commit(writes) }
    },
    runTransaction: async (fn) => {
      for (let attempt = 0; attempt < 5; attempt++) {
        const { writes, ...ops } = buffer()
        const reads = []
        const get = async (target) => {
          if (writes.length > 0) throw new Error('Firestore transactions require all reads before all writes')
          const snap = target.read()
          reads.push([target, contents(snap)])
          return snap
        }
        const result = await fn({ ...ops, get, getAll: (...refs) => Promise.all(refs.map(get)) })
        const hook = beforeCommit
        beforeCommit = null
        await hook?.()
        if (reads.some(([target, was]) => contents(target.read()) !== was)) continue
        commit(writes)
        return result
      }
      throw new Error('ABORTED: too much contention')
    },
  }

  return {
    firestore,
    /** The stored document at a path, or undefined. */
    doc: (path) => clone(docs.get(path)),
    /** Every stored document whose path starts with `prefix`, as [path, data]. */
    all: (prefix = '') => [...docs].filter(([p]) => p.startsWith(prefix)).map(([p, d]) => [p, clone(d)]),
    commits: () => commits,
    stopAfter: (n) => { limit = commits + n },
    restart: () => { limit = Infinity },
    /** Runs once, after the next transaction has read and before it commits. */
    beforeNextCommit: (fn) => { beforeCommit = fn },
  }
}
