// opencode plugin: web search through your own SearXNG instance instead of opencode's built-in providers
// (Exa, Parallel, Firecrawl, Tavily, TinyFish). See README.md.
//
// The SearXNG URL comes from the plugin option `url` (a "plugins" entry in opencode.json) or, for a plugin
// that is only dropped into a plugins directory, from the SEARXNG_URL environment variable. No imports, so it
// loads without installing anything.

export type Result = { url: string; title?: string; content?: string; time: { published?: number } }

type SearxResult = { url?: unknown; title?: unknown; content?: unknown; publishedDate?: unknown }

export const MAX_RESULTS = 8
const TIMEOUT_MS = 20_000

const text = (value: unknown) => (typeof value === "string" && value.trim() ? value.trim() : undefined)

export async function search(base: string, query: string, signal: AbortSignal): Promise<Result[]> {
  const url = new URL("search", base.endsWith("/") ? base : base + "/")
  url.searchParams.set("q", query)
  url.searchParams.set("format", "json")
  const response = await fetch(url, {
    headers: { Accept: "application/json" },
    signal: AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]),
  })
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

export default {
  id: "opencode-searxng",
  setup: async (ctx: any) => {
    const base = text(ctx.options?.url) ?? text(process.env.SEARXNG_URL)
    // No URL: leave web search as it is. Nothing is printed, the server's output can end up in the TUI.
    if (!base) return
    await ctx.websearch.transform((editor: any) => {
      editor.add({
        id: "searxng",
        name: "SearXNG",
        execute: (input: { query: string }, context: { signal: AbortSignal }) =>
          search(base, input.query, context.signal),
      })
      // Make it the default, unless the opencode config already chose ("websearch": false or another provider).
      if (editor.default.get() === undefined) editor.default.set("searxng")
    })
  },
}
