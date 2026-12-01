# opencode-searxng

A plugin for [OpenCode](https://opencode.ai) v2 that sends the `websearch` tool's queries to your own
[SearXNG](https://docs.searxng.org/) instance instead of a hosted search service.

## Why

OpenCode's `websearch` tool uses one of five built-in providers (Exa, Parallel, Firecrawl, Tavily, TinyFish),
without an API key. Each search sends the provider the query and your public IP. The model writes the queries,
and over a session they can describe your project quite well: library names, error messages, internal host
names. With the default ("random"), different sessions can use different providers, so several companies each
get part of them. Exa's privacy policy says it uses queries to train models.

With this plugin the queries go to your SearXNG, which asks the search engines itself (Google, Bing, DuckDuckGo
and others). The engines still see the queries, but from your server's IP and not tied to an OpenCode session.

## Requirements

- OpenCode v2. Tested with v2.4.3.
- A SearXNG instance with the JSON format turned on (see below).
- Nothing else at runtime: the plugin has no dependencies and OpenCode runs the TypeScript directly.

## Install

```bash
git clone https://github.com/stirnim/opencode-searxng.git ~/src/opencode-searxng
```

Then tell OpenCode where your SearXNG is, in one of two ways.

**As a configured plugin** (recommended): in `~/.config/opencode/opencode.json` (or a project's config) add

```jsonc
{
  "plugins": [
    {
      "package": "/Users/you/src/opencode-searxng",
      "options": { "url": "http://10.0.0.2:8080", "fallback": "tavily" }
    }
  ]
}
```

The path must be absolute (or start with `./` or `../` relative to that config file).

**In a plugins directory:** symlink the repo into `~/.config/opencode/plugins/` and set the options in the
environment OpenCode starts in:

```bash
ln -s ~/src/opencode-searxng ~/.config/opencode/plugins/searxng
export SEARXNG_URL=http://10.0.0.2:8080
export SEARXNG_FALLBACK=tavily
```

| Option | Variable | |
|---|---|---|
| `url` | `SEARXNG_URL` | your SearXNG. Without it, web search is turned off (see below). |
| `fallback` | `SEARXNG_FALLBACK` | optional: a built-in provider (`tavily`, `exa`, `parallel`, `firecrawl`, `tinyfish`) for when SearXNG cannot be reached |

An option wins over its variable.

## What it does

- Adds SearXNG as a web search provider (id `searxng`).
- Makes it the default, so the built-in providers are not used and OpenCode does not ask which provider to
  allow. If your OpenCode config already sets `"websearch"`, that wins: `{"provider": "exa"}` keeps Exa, and
  `false` turns web search off.
- Without a URL, turns web search off: OpenCode then does not offer the `websearch` tool at all. A plugin that
  is installed but not configured (a new machine, a missing variable) should not hand your queries to the
  hosted providers it is there to avoid. A `"websearch"` setting in your OpenCode config still wins.
- Returns the first 8 results (URL, title, snippet, publication date when SearXNG has one), without duplicate
  URLs. A search times out after 20 seconds.
- Checks first that SearXNG answers (`/healthz`, 2 seconds), and remembers the answer for a minute. When it
  does not, for example on a laptop away from the network SearXNG is on:
  - with a `fallback`, the query goes to that provider through OpenCode's own web search, and the first
    result says `[SearXNG at ... is not reachable, these results are from tavily]`. That provider then sees
    the query and your IP, as it would without this plugin.
  - without one, the search fails at once with "SearXNG at ... is not reachable".

  Only an unreachable SearXNG falls back. An error SearXNG answers with (a 403 for a missing JSON format, a
  500) is reported, so a misconfigured instance does not quietly send queries elsewhere.

It does not change `webfetch`, which fetches pages directly from where OpenCode runs.

## SearXNG

SearXNG runs as one container, for example with Docker Compose:

```yaml
# compose.yaml
services:
  searxng:
    image: docker.io/searxng/searxng:latest
    restart: unless-stopped
    ports:
      - "8080:8080"
    volumes:
      - ./searxng:/etc/searxng
```

```yaml
# searxng/settings.yml
use_default_settings: true
server:
  secret_key: "change-me"   # openssl rand -hex 32
  limiter: false            # rate limiting for public instances
search:
  formats: [html, json]     # this plugin needs json
```

Check it with `curl 'http://10.0.0.2:8080/search?q=test&format=json'`. A 403 means the JSON format is off.

- SearXNG has no authentication. Keep it on a network only you can reach, or put it behind a reverse proxy
  with access control.
- Some engines throttle or block SearXNG instances. If results are thin, turn engines on or off in
  `settings.yml` (see the [SearXNG docs](https://docs.searxng.org/admin/settings/settings_engines.html)).

## Development

```bash
npm test   # node --test, needs Node 23.6 or later
```

## License

MIT, see [LICENSE](LICENSE).
