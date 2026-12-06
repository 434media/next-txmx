// Site media: the images, videos and gallery photos the site serves.
//
// They live in c434-txmx's Firebase Storage bucket. The organization's Domain
// Restricted Sharing policy forbids public (allUsers) access on its buckets, so
// files are not readable at storage.googleapis.com. They are served through the
// Firebase Storage download endpoint instead, where storage.rules allows a
// plain `get` in the site's media folders and nothing else (no listing, no
// writes). Admin uploads (app/api/admin/upload) write here with the Admin SDK.

export const MEDIA_BUCKET = "c434-txmx.firebasestorage.app"

/** The public URL of one object in the media bucket, e.g. mediaUrl("txmx/home-hero.mp4"). */
export function mediaUrl(path: string): string {
  return `https://firebasestorage.googleapis.com/v0/b/${MEDIA_BUCKET}/o/${encodeURIComponent(path)}?alt=media`
}
