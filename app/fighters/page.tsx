import type { Metadata } from "next"
import Link from "next/link"
import { getFighters } from "../actions/fighters"
import FightersClient from "./fighters-client"
import { hasAdminCredentials } from "../../lib/firebase-admin"

export const metadata: Metadata = {
  title: "Fighter Directory | TDLR-Licensed Texas Boxers",
  description:
    "Searchable directory of TDLR-licensed boxers in Texas and Mexico. Fighter records, stats, and profiles — the most complete database in Texas boxing.",
  openGraph: {
    title: "Fighter Directory | TXMX Boxing",
    description:
      "Searchable directory of TDLR-licensed boxers. Records, stats, and profiles.",
    url: "https://www.txmxboxing.com/fighters",
    siteName: "TXMX Boxing",
    locale: "en_US",
    type: "website",
  },
  twitter: {
    card: "summary_large_image",
    title: "Fighter Directory | TXMX Boxing",
    description:
      "Searchable directory of TDLR-licensed boxers. Records, stats, and profiles.",
  },
  alternates: {
    canonical: "https://www.txmxboxing.com/fighters",
  },
}

export default async function FightersPage() {
  // No server credentials on a Preview deployment (TSK-23): an empty list.
  const fighters = hasAdminCredentials() ? await getFighters() : []

  return (
    <main className="relative min-h-screen bg-black font-sans pt-24 pb-16">
      <div className="max-w-6xl mx-auto px-6 sm:px-8 lg:px-12">
        <Link
          href="/leaderboard"
          className="inline-flex items-center gap-2 text-white/40 text-[11px] font-semibold tracking-widest uppercase hover:text-white/70 transition-colors mb-8 group"
        >
          <svg className="w-3.5 h-3.5 transition-transform group-hover:-translate-x-0.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 19l-7-7 7-7" /></svg>
          Leaderboard
        </Link>
        <div className="mb-12">
          <p className="text-amber-500/60 text-xs font-bold tracking-[0.3em] uppercase mb-4">
            TXMX Boxing
          </p>
          <h1 className="text-white text-4xl sm:text-5xl font-bold tracking-wide leading-none mb-4 uppercase">
            Fighter Directory
          </h1>
          <p className="text-white/60 text-sm sm:text-base font-medium leading-relaxed max-w-xl">
            Every TDLR-licensed boxer in Texas — searchable, sortable, and
            always up to date.
          </p>
        </div>
        <FightersClient fighters={fighters} />
      </div>
    </main>
  )
}
