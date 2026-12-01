// opencode plugin: web search through your own SearXNG instance instead of opencode's built-in providers
// (Exa, Parallel, Firecrawl, Tavily, TinyFish). See README.md.
//
// Options (a "plugins" entry in opencode.json), or environment variables for a plugin that is only dropped
// into a plugins directory:
//   url        SEARXNG_URL        the SearXNG instance; without it, web search is turned off
//   fallback   SEARXNG_FALLBACK   provider for when SearXNG cannot be reached, e.g. "tavily" (optional)
// No imports, so it loads without installing anything.

export type Result = { url: string; title?: string; content?: string; time: { published?: number } }

type SearxResult = { url?: unknown; title?: unknown; content?: unknown; publishedDate?: unknown }

export const MAX_RESULTS = 8
const TIMEOUT_MS = 20_000
const HEALTH_TIMEOUT_MS = 2_000
const HEALTH_TTL_MS = 60_000

const text = (value: unknown) => (typeof value === "string" && value.trim() ? value.trim() : undefined)

const endpoint = (base: string, path: string) => new URL(path, base.endsWith("/") ? base : base + "/")

/** SearXNG could not be reached at all (no route, refused, reset), as opposed to answering with an error. */
export class UnreachableError extends Error {}

export async function search(base: string, query: string, signal: AbortSignal): Promise<Result[]> {
  const url = endpoint(base, "search")
  url.searchParams.set("q", query)
  url.searchParams.set("format", "json")
  let response: Response
  try {
    response = await fetch(url, {
      headers: { Accept: "application/json" },
      signal: AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]),
    })
  } catch (error) {
    // fetch rejects with a TypeError for network failures, and with an AbortError/TimeoutError otherwise.
    if (error instanceof TypeError) throw new UnreachableError(`SearXNG at ${base} is not reachable`, { cause: error })
    throw error
  }
  if (response.status === 403)
    throw new Error(`SearXNG at ${base} refused the JSON format (HTTP 403): add "json" to search.formats`)
  if (!response.ok) throw new Error(`SearXNG at ${base} answered HTTP ${response.status}`)
  const body = (await response.json()) as { results?: SearxResult[] }
  const seen = new Set<string>()
  const results: Result[] = []
  for (const item of body.results ?? []) {
    const link = text(item.url)
    if (!link || seen.has(link)) continue
    seen.add(link)
    const title = text(item.title)
    const content = text(item.content)
    const published = typeof item.publishedDate === "string" ? Date.parse(item.publishedDate) : NaN
    results.push({
      url: link,
      ...(title ? { title } : {}),
      ...(content ? { content } : {}),
      time: Number.isFinite(published) ? { published } : {},
    })
    if (results.length >= MAX_RESULTS) break
  }
  return results
}

/**
 * Whether SearXNG answers /healthz within HEALTH_TIMEOUT_MS. The answer is kept for HEALTH_TTL_MS, so a laptop
 * away from home does not wait for the check before every search, and searches running at the same time share
 * one check.
 */
export function healthCheck(base: string, now = () => Date.now()) {
  let cached: { until: number; ok: Promise<boolean> } | undefined
  const check = async () => {
    try {
      const response = await fetch(endpoint(base, "healthz"), { signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS) })
      return response.ok
    } catch {
      return false
    }
  }
  return {
    reachable: () => {
      if (!cached || cached.until <= now()) cached = { until: now() + HEALTH_TTL_MS, ok: check() }
      return cached.ok
    },
    down: () => {
      cached = { until: now() + HEALTH_TTL_MS, ok: Promise.resolve(false) }
    },
  }
}

export default {
  id: "opencode-searxng",
  setup: async (ctx: any) => {
    const base = text(ctx.options?.url) ?? text(process.env.SEARXNG_URL)
    // Installed but no URL: turn web search off (opencode then does not offer the websearch tool) rather than
    // leave the queries to its hosted providers, unless the opencode config chose something. Nothing is
    // printed, the server's output can end up in the TUI.
    if (!base) {
      await ctx.websearch.transform((editor: any) => {
        if (editor.default.get() === undefined) editor.default.set(false)
      })
      return
    }
    const configured = text(ctx.options?.fallback) ?? text(process.env.SEARXNG_FALLBACK)
    const fallback = configured === "searxng" ? undefined : configured
    const health = healthCheck(base)

    // The fallback's results come back under this provider's name, so the first one says where they are from.
    const viaFallback = async (provider: string, query: string): Promise<Result[]> => {
      const response = await ctx.websearch.query({ query, providerID: provider })
      const results: Result[] = (response?.data ?? response)?.results ?? []
      const note = `[SearXNG at ${base} is not reachable, these results are from ${provider}]`
      return results.map((result, i) =>
        i === 0 ? { ...result, content: result.content ? `${note}\n\n${result.content}` : note } : result,
      )
    }

    const execute = async (input: { query: string }, context: { signal: AbortSignal }) => {
      if (!(await health.reachable())) {
        if (fallback) return viaFallback(fallback, input.query)
        throw new UnreachableError(`SearXNG at ${base} is not reachable (no fallback configured)`)
      }
      try {
        return await search(base, input.query, context.signal)
      } catch (error) {
        // Only when SearXNG cannot be reached: an error it answers with is reported, not sent elsewhere.
        if (!(error instanceof UnreachableError) || context.signal.aborted) throw error
        health.down()
        if (fallback) return viaFallback(fallback, input.query)
        throw error
      }
    }

    await ctx.websearch.transform((editor: any) => {
      editor.add({ id: "searxng", name: "SearXNG", execute })
      // Make it the default, unless the opencode config already chose ("websearch": false or another provider).
      if (editor.default.get() === undefined) editor.default.set("searxng")
    })
  },
}
