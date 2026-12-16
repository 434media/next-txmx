import 'server-only'

import { initializeApp, getApps, cert, type App } from 'firebase-admin/app'
import { getFirestore, type Firestore } from 'firebase-admin/firestore'
import { getAuth } from 'firebase-admin/auth'
import { isKeyless, keylessCredential, keylessFirestore } from './gcp-keyless'

interface SaCredential {
  projectId: string
  clientEmail: string
  privateKey: string
}

/**
 * Resolve the server service-account credential.
 *
 * Preferred: a single `GOOGLE_SERVICE_ACCOUNT_KEY` (the full SA JSON) — one key
 * powers Firestore (game system + captures) and Google Drive (gallery).
 *
 * Fallback (transitional — remove after the first clean deploy verifies the
 * consolidated key in prod): the legacy `FIREBASE_PROJECT_ID` /
 * `FIREBASE_CLIENT_EMAIL` / `FIREBASE_PRIVATE_KEY` trio.
 */
function resolveCredential(): SaCredential {
  const json = process.env.GOOGLE_SERVICE_ACCOUNT_KEY
  if (json) {
    try {
      const sa = JSON.parse(json)
      if (sa.project_id && sa.client_email && sa.private_key) {
        return {
          projectId: sa.project_id,
          clientEmail: sa.client_email,
          // JSON.parse already converts the escaped \n into real newlines.
          privateKey: sa.private_key,
        }
      }
    } catch {
      // Malformed JSON — fall through to the legacy vars below.
    }
  }

  const projectId = process.env.FIREBASE_PROJECT_ID
  const clientEmail = process.env.FIREBASE_CLIENT_EMAIL
  const privateKey = process.env.FIREBASE_PRIVATE_KEY
    ?.replace(/^["']|["']$/g, '') // strip wrapping quotes
    .replace(/\\n/g, '\n') // convert literal \n to newlines

  if (!projectId || !clientEmail || !privateKey) {
    throw new Error(
      'Missing Firebase credentials. Set GOOGLE_SERVICE_ACCOUNT_KEY (preferred, full SA JSON) or the FIREBASE_PROJECT_ID / FIREBASE_CLIENT_EMAIL / FIREBASE_PRIVATE_KEY trio.'
    )
  }
  return { projectId, clientEmail, privateKey }
}

function getApp(): App {
  const existing = getApps().find((a) => a.name === '[DEFAULT]')
  if (existing) {
    return existing
  }
  // Keyless (Vercel OIDC, see ./gcp-keyless) wins when its variables are set;
  // Auth only verifies ID tokens, which needs the project id, not a key.
  if (isKeyless()) {
    return initializeApp({
      credential: keylessCredential,
      projectId: process.env.FIREBASE_PROJECT_ID,
    })
  }
  const { projectId, clientEmail, privateKey } = resolveCredential()
  return initializeApp({
    credential: cert({ projectId, clientEmail, privateKey }),
  })
}

// Nothing connects when this module loads. Each export is created on first use,
// so a build, or a Preview deployment with no Google credentials (TSK-23: no
// production identity on previews), can import any route without throwing;
// only a request that actually reaches Firestore or Auth fails there.

/**
 * Whether this deployment has any server credential: keyless, the full key, or
 * the legacy trio. False on Preview deployments (TSK-23), where pages that read
 * Firestore while they prerender show their empty state instead of failing the
 * build. Always true in production.
 */
export function hasAdminCredentials(): boolean {
  return !!(
    isKeyless() ||
    process.env.GOOGLE_SERVICE_ACCOUNT_KEY ||
    (process.env.FIREBASE_PROJECT_ID && process.env.FIREBASE_CLIENT_EMAIL && process.env.FIREBASE_PRIVATE_KEY)
  )
}

/** The default firebase-admin app, created on first call. */
export function adminApp(): App {
  return getApp()
}

let firestoreInstance: Firestore | undefined
function getFirestoreInstance(): Firestore {
  firestoreInstance ??= isKeyless() ? keylessFirestore('txmx') : getFirestore(getApp(), 'txmx')
  return firestoreInstance
}

/** Thrown by `staffAuth` when the staff project is not configured. */
export class StaffProjectError extends Error {
  readonly code = 'txmx/staff-project-not-configured'
  constructor(message: string) {
    super(message)
    this.name = 'StaffProjectError'
  }
}

/**
 * Staff (admin) ID tokens are verified against 434's staff project, not the
 * fan project (Security Policy 7.4): a fan account under an admin's address
 * gets nothing. Verification is by public key only, so this app needs no
 * credential of its own beyond the main app's.
 *
 * Fails closed (independent review 2026-12-09, L10). When
 * STAFF_FIREBASE_PROJECT_ID is unset, or names the fan project (the
 * FIREBASE_PROJECT_ID the main app runs on, or the browser's
 * NEXT_PUBLIC_FIREBASE_PROJECT_ID, where anyone may sign up), `staffAuth`
 * throws StaffProjectError and every staff sign-in is refused. It used to fall
 * back to the fan project without a word.
 */
function getStaffApp(): App {
  const staffProjectId = process.env.STAFF_FIREBASE_PROJECT_ID?.trim()
  if (!staffProjectId) {
    throw new StaffProjectError(
      'STAFF_FIREBASE_PROJECT_ID is not set, so staff sign-in is refused rather than checked against the public fan project.'
    )
  }
  const fanProjectIds = [process.env.FIREBASE_PROJECT_ID, process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID]
  if (fanProjectIds.some((id) => id?.trim() === staffProjectId)) {
    throw new StaffProjectError(
      'STAFF_FIREBASE_PROJECT_ID names the public fan project, so staff sign-in is refused.'
    )
  }
  const app = getApp()
  return (
    getApps().find((a) => a.name === 'staff') ??
    initializeApp({ credential: app.options.credential, projectId: staffProjectId }, 'staff')
  )
}

/**
 * Stand in for the real object until a property is read, then create it and
 * forward to it. Methods are bound to the real object, so `firestore.collection(...)`
 * and `auth.verifyIdToken(...)` behave exactly as before.
 */
function lazy<T extends object>(create: () => T): T {
  let real: T | undefined
  return new Proxy({} as T, {
    get(_target, prop) {
      real ??= create()
      const value = Reflect.get(real, prop, real)
      return typeof value === 'function' ? value.bind(real) : value
    },
  })
}

const firestore = lazy(getFirestoreInstance)
const auth = lazy(() => getAuth(getApp()))
const staffAuth = lazy(() => getAuth(getStaffApp()))

export { firestore, auth, staffAuth }
