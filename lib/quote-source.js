// Where a quote map came from, in the words the panel and tools show.
//
// The quote pipeline can answer from the CLI, the OpenAPI SDK or the public
// feed; callers need the label but not the whole feed stack, so this stays a
// pure function over the map's first row.
import { CLI_SOURCE } from './cli.js'
import { FEED_SOURCE } from './feed.js'

/** Human-readable name of where a quote map came from. */
export function sourceLabel(quotes) {
  const first = Object.values(quotes || {})[0]
  if (!first) return '未知'
  if (first.source === CLI_SOURCE) return '长桥 CLI（本机已登录）'
  if (first.source === FEED_SOURCE) return '腾讯公开行情（免凭据，可能延迟）'
  return '长桥 OpenAPI'
}
