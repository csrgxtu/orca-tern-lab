// Run inside the opt-in terminal. Emit a native Tern flow surface, not an image.
import { randomUUID } from 'node:crypto'

const id = `diagram-${randomUUID()}`
const text = '```mermaid\nflowchart LR\n  Client --> API\n  API --> DB\n```'
const root = { id: 'main', k: 'col', c: [{ id: 'diagram', k: 'md', p: { text } }] }
const frame = (verb, body) => `\x1b_tsp;${verb};${JSON.stringify(body)}\x1b\\`
process.stdout.write(
  `${
    frame('o', { id, mode: 'flow', listen: false }) +
    frame('f', { sf: id, s: 1, ops: [['add', 'main', id, null, root]] }) +
    frame('x', { id, keep: true })
  }\n`
)
