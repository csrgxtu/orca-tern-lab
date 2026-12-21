// Print a native Tern web block in the current shell's transcript. No proxy or daemon.
import { randomUUID } from 'node:crypto'

const usage = 'Usage: node tern-lab-web.mjs <http(s)://host[:port]/path>'
const [input, ...extra] = process.argv.slice(2)
if (input === '--help' && !extra.length) {
  console.log(`${usage}\nThe dev launcher must allow that exact origin with ORCA_TERN_WEB_ORIGINS.`)
} else {
  let url
  try {
    url = new URL(input)
  } catch {
    // Report invalid arguments without echoing the supplied URL or credentials.
  }
  if (
    !url ||
    extra.length ||
    !['http:', 'https:'].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.href.length > 4096
  ) {
    console.error(usage)
    process.exitCode = 2
  } else {
    const id = `web-${randomUUID()}`
    const root = {
      id: 'main',
      k: 'col',
      c: [{ id: 'page', k: 'web', p: { url: url.href, title: url.href, h: 220 } }]
    }
    const frame = (verb, data) => `\x1b_tsp;${verb};${JSON.stringify(data)}\x1b\\`
    process.stdout.write(
      [
        frame('o', { id, mode: 'flow', listen: false }),
        frame('f', { sf: id, s: 1, ops: [['add', 'main', id, null, root]] }),
        frame('x', { id, keep: true }),
        '\n'
      ].join('')
    )
  }
}
