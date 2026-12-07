import 'server-only'

import { createHash } from 'crypto'

/**
 * The TXMX newsletter in 434 Media's shared Mailchimp audience, double opt-in (SP-7).
 *
 * A new address is added as "pending": Mailchimp sends the audience's opt-in confirmation email, and only a click
 * there subscribes it. The welcome is not sent from here. When the member confirms, Mailchimp's webhook reaches
 * 434media.com, which sends the TXMX welcome to confirmed members tagged web-txmxboxing (next-434media
 * lib/mailchimp-webhook.ts, CONFIRMED_WELCOME_TAGS), with suppression, one welcome per address and an unsubscribe link.
 *
 * An address already in the audience only gets the tags: its status is never changed here, so a subscribed or
 * pending member stays as is, and an unsubscribed or cleaned member is never subscribed again from this form.
 *
 * Never throws. Logs carry no address and no key.
 */

// Tags come only from next-434media lib/mailchimp-tags.ts (TAG_REMAP), the single source for marketing tags.
// web-txmxboxing marks a TXMX site sign-up; the confirmation welcome keys on it.
const NEWSLETTER_TAGS = ['web-txmxboxing', 'newsletter-signup'] as const

export type NewsletterResult =
  /** Added as pending; Mailchimp sends the confirmation email. */
  | 'pending'
  /** Already in the audience; tags added, status unchanged. */
  | 'exists'
  /** MAILCHIMP_API_KEY or MAILCHIMP_AUDIENCE_ID is not set. */
  | 'off'
  | 'failed'

async function call(path: string, body: unknown): Promise<{ status: number; title?: string }> {
  const key = process.env.MAILCHIMP_API_KEY as string
  const list = process.env.MAILCHIMP_AUDIENCE_ID as string
  const dc = key.split('-').pop()
  const res = await fetch(`https://${dc}.api.mailchimp.com/3.0/lists/${encodeURIComponent(list)}${path}`, {
    method: 'POST',
    headers: {
      Authorization: `Basic ${Buffer.from(`apikey:${key}`).toString('base64')}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(10_000),
  })
  const json = (res.headers.get('content-type') ?? '').includes('json')
  const data = json && res.status !== 204 ? await res.json().catch(() => null) : null
  return { status: res.status, title: typeof data?.title === 'string' ? data.title : undefined }
}

/** `email` must already be trimmed, lowercased and shape-checked. */
export async function addPendingMember(email: string): Promise<NewsletterResult> {
  if (!process.env.MAILCHIMP_API_KEY || !process.env.MAILCHIMP_AUDIENCE_ID) {
    console.warn('Mailchimp is not configured (MAILCHIMP_API_KEY / MAILCHIMP_AUDIENCE_ID); newsletter kept in Firestore only')
    return 'off'
  }
  try {
    const added = await call('/members', { email_address: email, status: 'pending', tags: NEWSLETTER_TAGS })
    if (added.status >= 200 && added.status < 300) return 'pending'
    if (added.title !== 'Member Exists') {
      console.error(`Mailchimp add returned ${added.status}: ${added.title ?? 'no detail'}`)
      return 'failed'
    }
    const hash = createHash('md5').update(email).digest('hex')
    const tagged = await call(`/members/${hash}/tags`, {
      tags: NEWSLETTER_TAGS.map((name) => ({ name, status: 'active' })),
    })
    if (tagged.status >= 300) {
      console.error(`Mailchimp tag update returned ${tagged.status}`)
      return 'failed'
    }
    return 'exists'
  } catch (err) {
    console.error('Mailchimp request failed:', err instanceof Error ? err.name : 'unknown')
    return 'failed'
  }
}
