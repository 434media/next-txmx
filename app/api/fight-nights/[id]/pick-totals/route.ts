import { getPickTotals } from "../../../../../lib/server/fightnight-public"

/**
 * Public: how many fans picked each side on a fight night. Counts only (see
 * lib/server/fightnight-public.ts). The fight card and the props read it every
 * few seconds (use-pick-totals.ts), so the CDN answers everyone from one copy
 * that is at most a few seconds old.
 */
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> }
): Promise<Response> {
  const { id } = await params
  return Response.json(await getPickTotals(id), {
    headers: { "Cache-Control": "public, max-age=0, s-maxage=5, stale-while-revalidate=10" },
  })
}
