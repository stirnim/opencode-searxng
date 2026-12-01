// Run with `npm test` (node --test). Needs Node 23.6 or later, which runs TypeScript directly.
import assert from "node:assert/strict"
import { createServer, type Server } from "node:http"
import { after, before, test } from "node:test"
import plugin, { healthCheck, MAX_RESULTS, search } from "../server.ts"

let server: Server
let base: string
let healthHits = 0
// Nothing listens on port 1, so connecting is refused at once.
const unreachable = "http://127.0.0.1:1"

before(async () => {
  server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost")
    if (url.pathname === "/healthz") {
      healthHits++
      res.writeHead(200).end("OK")
      return
    }
    if (url.searchParams.get("q") === "500") {
      res.writeHead(500).end()
      return
    }
    if (url.pathname !== "/search" || url.searchParams.get("format") !== "json" || url.searchParams.get("q") === "403") {
      res.writeHead(403).end()
      return
    }
    const results = Array.from({ length: 12 }, (_, i) => ({
      url: `https://example.com/${i}`,
      title: `Title ${i}`,
      content: i === 2 ? "  " : `Content ${i}`,
      publishedDate: i === 0 ? "2026-05-01T00:00:00Z" : null,
    }))
    results.splice(1, 0, { url: "https://example.com/0", title: "duplicate", content: "", publishedDate: null })
    results.splice(2, 0, { url: "", title: "no url", content: "", publishedDate: null })
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ results }))
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  const address = server.address()
  base = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`
})

after(() => server.close())

const signal = () => new AbortController().signal

test("maps, dedupes and caps the results", async () => {
  const results = await search(base, "hello", signal())
  assert.equal(results.length, MAX_RESULTS)
  assert.equal(new Set(results.map((r) => r.url)).size, results.length)
  assert.deepEqual(results[0], {
    url: "https://example.com/0",
    title: "Title 0",
    content: "Content 0",
    time: { published: Date.parse("2026-05-01T00:00:00Z") },
  })
  assert.deepEqual(results[2], { url: "https://example.com/2", title: "Title 2", time: {} })
})

test("explains a 403 as a missing json format", async () => {
  await assert.rejects(search(base + "/", "403", signal()), /add "json" to search.formats/)
})

test("health check is cached for a minute", async () => {
  let clock = 0
  const before = healthHits
  const health = healthCheck(base, () => clock)
  assert.equal(await health.reachable(), true)
  assert.equal(await health.reachable(), true)
  assert.equal(healthHits - before, 1)
  clock += 61_000
  assert.equal(await health.reachable(), true)
  assert.equal(healthHits - before, 2)
  health.down()
  assert.equal(await health.reachable(), false)
  assert.equal(await healthCheck(unreachable).reachable(), false)
})

function editor(initial?: string | false) {
  const state = {
    providers: [] as any[],
    selection: initial as string | false | undefined,
    queries: [] as { query: string; providerID?: string }[],
  }
  return {
    state,
    ctx: (options: Record<string, unknown>) => ({
      options,
      websearch: {
        transform: async (callback: (editor: any) => void) =>
          callback({
            add: (provider: any) => state.providers.push(provider),
            default: { get: () => state.selection, set: (value: any) => (state.selection = value) },
          }),
        // What opencode's websearch.query answers through the plugin API.
        query: async (input: { query: string; providerID?: string }) => {
          state.queries.push(input)
          return {
            location: { directory: "/" },
            data: {
              providerID: input.providerID,
              results: [
                { url: "https://fallback.example/1", title: "F1", content: "from the fallback", time: {} },
                { url: "https://fallback.example/2", title: "F2", time: {} },
              ],
            },
          }
        },
      },
    }),
  }
}

const run = (e: ReturnType<typeof editor>, query: string) =>
  e.state.providers[0].execute({ query }, { signal: signal() })

test("registers SearXNG from the url option and makes it the default", async () => {
  const e = editor()
  await plugin.setup(e.ctx({ url: base }))
  assert.equal(e.state.providers[0].id, "searxng")
  assert.equal(e.state.selection, "searxng")
  assert.equal((await run(e, "hello")).length, MAX_RESULTS)
  assert.equal(e.state.queries.length, 0)
})

test("falls back to the configured provider when SearXNG is unreachable", async () => {
  const e = editor()
  await plugin.setup(e.ctx({ url: unreachable, fallback: "tavily" }))
  const results = await run(e, "hello")
  assert.deepEqual(e.state.queries, [{ query: "hello", providerID: "tavily" }])
  assert.equal(results.length, 2)
  assert.match(results[0].content, /^\[SearXNG at http:\/\/127\.0\.0\.1:1 is not reachable, these results are from tavily\]/)
  assert.match(results[0].content, /from the fallback$/)
  assert.equal(results[1].content, undefined, "only the first result carries the note")
})

test("fails fast without a fallback when SearXNG is unreachable", async () => {
  const e = editor()
  await plugin.setup(e.ctx({ url: unreachable }))
  const started = Date.now()
  await assert.rejects(run(e, "hello"), /not reachable \(no fallback configured\)/)
  assert.ok(Date.now() - started < 3_000)
})

test("does not fall back when SearXNG answers with an error", async () => {
  const e = editor()
  await plugin.setup(e.ctx({ url: base, fallback: "tavily" }))
  await assert.rejects(run(e, "500"), /answered HTTP 500/)
  assert.equal(e.state.queries.length, 0)
})

test("ignores searxng as its own fallback", async () => {
  const e = editor()
  await plugin.setup(e.ctx({ url: unreachable, fallback: "searxng" }))
  await assert.rejects(run(e, "hello"), /no fallback configured/)
  assert.equal(e.state.queries.length, 0)
})

test("reads SEARXNG_URL and SEARXNG_FALLBACK, and keeps a configured choice", async () => {
  process.env.SEARXNG_URL = unreachable
  process.env.SEARXNG_FALLBACK = "tavily"
  try {
    const e = editor(false)
    await plugin.setup(e.ctx({}))
    assert.equal(e.state.providers.length, 1)
    assert.equal(e.state.selection, false)
    await run(e, "hello")
    assert.equal(e.state.queries[0].providerID, "tavily")
  } finally {
    delete process.env.SEARXNG_URL
    delete process.env.SEARXNG_FALLBACK
  }
})

test("turns web search off without a URL", async () => {
  const e = editor()
  await plugin.setup(e.ctx({}))
  assert.equal(e.state.providers.length, 0)
  assert.equal(e.state.selection, false)
})

test("keeps a configured choice without a URL", async () => {
  const e = editor("exa")
  await plugin.setup(e.ctx({}))
  assert.equal(e.state.providers.length, 0)
  assert.equal(e.state.selection, "exa")
})
