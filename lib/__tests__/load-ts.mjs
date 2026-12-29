// Load one TypeScript module for a test, with every import it makes replaced by
// a mock. next-txmx has no test framework yet (TSK-44), so this needs nothing
// beyond node:test and the TypeScript compiler already in devDependencies.
//
// Every import must be named in `mocks` (specifier -> JavaScript source, or
// { real: 'lib/file.ts' } for a module of this repository; one with imports of
// its own names them the same way, in { real, mocks }), so
// a test can never reach the real Resend, Firestore or Firebase Auth by
// accident: an unmocked import fails the test.

import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
export const ts = require('typescript')

export const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')

const toDataUrl = (source) => `data:text/javascript;base64,${Buffer.from(source).toString('base64')}`

function transpile(relPath) {
  const source = readFileSync(path.join(repoRoot, relPath), 'utf8')
  return ts.transpileModule(source, {
    fileName: relPath,
    compilerOptions: {
      module: ts.ModuleKind.ESNext,
      target: ts.ScriptTarget.ES2022,
      removeComments: true,
    },
  }).outputText
}

function rewriteImports(relPath, js, mocks) {
  return js.replace(/(\bfrom\s*|\bimport\s*)(['"])([^'"]+)\2/g, (_match, keyword, quote, specifier) => {
    if (!(specifier in mocks)) {
      throw new Error(`${relPath} imports '${specifier}', which the test does not mock`)
    }
    const mock = mocks[specifier]
    const source = typeof mock === 'string' ? mock : rewriteImports(mock.real, transpile(mock.real), mock.mocks ?? {})
    return `${keyword}${quote}${toDataUrl(source)}${quote}`
  })
}

let instance = 0

/** Import a fresh copy of `relPath` (relative to the repository root). */
export async function loadTs(relPath, mocks) {
  const js = rewriteImports(relPath, transpile(relPath), mocks)
  // A distinct URL per call gives each test its own module state.
  return import(toDataUrl(`${js}\n// test instance ${++instance}\n`))
}
