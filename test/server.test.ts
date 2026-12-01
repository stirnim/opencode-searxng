// Run with `npm test` (node --test). Needs Node 23.6 or later, which runs TypeScript directly.
import assert from "node:assert/strict"
import { createServer, type Server } from "node:http"
import { after, before, test } from "node:test"
import plugin, { MAX_RESULTS, search } from "../server.ts"

let server: Server
let base: string

before(async () => {
  server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost")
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

function editor(initial?: string | false) {
  const state = { providers: [] as any[], selection: initial as string | false | undefined }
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
      },
    }),
  }
}

test("registers SearXNG from the url option and makes it the default", async () => {
  const e = editor()
  await plugin.setup(e.ctx({ url: base }))
  assert.equal(e.state.providers[0].id, "searxng")
  assert.equal(e.state.selection, "searxng")
  const results = await e.state.providers[0].execute({ query: "hello" }, { signal: signal() })
  assert.equal(results.length, MAX_RESULTS)
})

test("falls back to SEARXNG_URL and keeps a configured choice", async () => {
  process.env.SEARXNG_URL = base
  try {
    const e = editor(false)
    await plugin.setup(e.ctx({}))
    assert.equal(e.state.providers.length, 1)
    assert.equal(e.state.selection, false)
  } finally {
    delete process.env.SEARXNG_URL
  }
})

test("does nothing without a URL", async () => {
  const e = editor()
  await plugin.setup(e.ctx({}))
  assert.equal(e.state.providers.length, 0)
  assert.equal(e.state.selection, undefined)
})
