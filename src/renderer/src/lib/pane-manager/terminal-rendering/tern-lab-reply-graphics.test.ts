import { describe, expect, it } from 'vitest'
import { buildTernReplyGraphics } from './tern-lab-reply-graphics'

const origin = 'https://preview.example'
const url = `${origin}/runs/7?view=ratio#chart`
const id = 'codex-reply-7'
const build = (reply: string) => buildTernReplyGraphics(reply, id, [origin])
const math = (text: string, display: boolean) => ({ k: 'math', p: { text, display } })
const web = (href: string) => ({ k: 'web', p: { url: href, title: href, h: 180 } })
const md = (text: string) => ({ k: 'md', p: { text, run: false } })

// Decode the actual bytes, not the producer's intermediate representation. The
// entire transcript addition must consist of exactly these three 7-bit APCs.
function expectSurface(reply: string, children: object[]): void {
  const bytes = build(reply)
  if (!bytes) {
    throw new Error('Expected a TSP surface')
  }
  const wire = new TextDecoder().decode(bytes)
  // oxlint-disable-next-line no-control-regex -- decode the literal APC and ST delimiters only.
  const pattern = /\x1b_tsp;([ofx]);([\x20-\x7e]+?)\x1b\\/g
  const frames = [...wire.matchAll(pattern)]
  expect(frames.map(([whole]) => whole).join('')).toBe(wire)
  expect(bytes.length).toBe(wire.length)
  const root = { id: 'main', k: 'col', c: children.map((node, i) => ({ id: `g.${i}`, ...node })) }
  expect(frames.map(([, verb, json]) => [verb, JSON.parse(json)])).toEqual([
    ['o', { id, mode: 'flow', listen: false }],
    ['f', { sf: id, s: 1, ops: [['add', 'main', id, null, root]] }],
    ['x', { id, keep: true }]
  ])
}

describe('buildTernReplyGraphics', () => {
  it('builds one kept flow surface from a complete Codex reply', () => {
    const diagram = '```mermaid\nflowchart LR\n  Samples --> Successes\n```'
    const fraction = String.raw`p = \frac{3}{4}`
    const reply = [
      'Three of the four samples succeeded. Here is the flow:',
      diagram,
      `The observed success rate is\n\n$$\n${fraction}\n$$`,
      'See the [live results](HTTPS://PREVIEW.EXAMPLE:443/runs/7?view=ratio#chart).'
    ].join('\n\n')
    expectSurface(reply, [md(diagram), math(fraction, true), web(url)])
  })

  it('preserves order across inline, fenced and single-line display math', () => {
    const fraction = String.raw`\frac{x_1}{x_2}`
    expectSurface(
      [
        `Use $a$ in the [preview](${url}) or write \\(${fraction}\\).`,
        `~~~math\r\n${fraction}\r\n~~~~`,
        '$$b^2$$',
        '```latex\nx^2 + y^2 = z^2\n```'
      ].join('\n\n'),
      [
        math('a', false),
        web(url),
        math(fraction, false),
        math(fraction, true),
        math('b^2', true),
        math('x^2 + y^2 = z^2', true)
      ]
    )
  })

  it('requires an allowed origin for each URL and preserves the canonical full href', () => {
    expectSurface(
      `webpage: HTTPS://PREVIEW.EXAMPLE:443/runs/7?view=ratio#chart\n\n` +
        `Dashboard endpoints:\nhttps://other.example/off\n${origin}\n${origin}/a%2Fb?q=1&n=2`,
      [web(url), web(`${origin}/`), web(`${origin}/a%2Fb?q=1&n=2`)]
    )
    expect(buildTernReplyGraphics(`[result](${url})`, id, [])).toBeNull()
  })

  it('keeps a completed diagram while ignoring a quoted page and unfinished math', () => {
    const diagram = '```mermaid\ngraph LR\nA --> B\n```'
    expectSurface(`> webpage: ${url}\n\n${diagram}\n\n$$\nx`, [md(diagram)])
  })

  it.each([
    'A normal reply with nothing graphical.',
    'The estimates are $20 and $30; neither is a formula.',
    String.raw`Write \$x\$ literally.`,
    '$two words$',
    '$x\ud800$',
    '```math\nx\n$$\n![not a formula](https://preview.example/)\n```',
    '```math\nx + 1',
    '$$\nx + 1',
    '```mermaid\nflowchart LR\n    ```',
    '````mermaid\nflowchart LR\n```',
    '~~~mermaid\nflowchart LR\n```',
    '```mermaid\n\n```',
    '```tex\n\\documentclass{article}\n```',
    `See ${url} for context.`,
    `See <${url}> for context.`,
    `![screenshot](${url})`,
    `[ref]: ${url}`,
    `> A quoted example:\n> [live results](${url})\n\n> webpage: ${url}`,
    `> Quoted:\n[live results](${url})`, // CommonMark lazy blockquote continuation
    `The example says “go to [live results](${url})”.`,
    `*“See [live results](${url})”*`,
    `Example: \`[preview](${url})\` (don't open).`,
    `\`\`multiline sample\n${url}\n\`\``,
    `    webpage: ${url}`,
    `\`\`\`\`markdown\n\`\`\`mermaid\nflowchart LR\n\`\`\`\n${url}\n\`\`\`\``,
    `\`\`\`sh\n[preview](${url})\n${url}\n$x$\n\`\`\``,
    `<pre>\n\n[preview](${url})\n</pre>`,
    `webpage: ${origin}.other/`,
    `webpage: ${origin}:8443/`,
    `webpage: https://name@preview.example/`,
    '[preview](file:///tmp/report.html)'
  ])('emits no bytes for %j', (reply) => {
    expect(build(reply)).toBeNull()
  })

  it('round-trips quotes, non-ASCII, tabs and literal sample fences inside a Mermaid body', () => {
    const body = 'flowchart LR\n\tA["漢字 𝛼"] --> B\n%% literal ``` and \\u001b;foo=bar;'
    expectSurface(`~~~mermaid\n${body}\n~~~`, [md(`\`\`\`\`mermaid\n${body}\n\`\`\`\``)])
  })

  it.each(['\x00', '\x07', '\x1b\\', '\x1b_tsp;x;', '\x7f', '\u009c', '\u009f'])(
    'rejects raw terminal controls %j',
    (control) => {
      expect(build(`\`\`\`mermaid\nflowchart LR\n%% ${control}\n\`\`\``)).toBeNull()
    }
  )

  it('rejects invalid or colliding surface ids', () => {
    for (const bad of ['', 'main', 'g.0', 'x'.repeat(65), 'id;mode=alt', '\x1b\\', 'x\n']) {
      expect(buildTernReplyGraphics('$x$', bad, [origin])).toBeNull()
    }
  })

  it('bounds source, node bodies, node count and final encoded size without splitting a frame', () => {
    expect(build(`${'p'.repeat(32 * 1024)}\n$x$`)).toBeNull()
    expect(build(`\`\`\`math\n${'x'.repeat(4097)}\n\`\`\``)).toBeNull()
    expect(build(`${origin}/${'x'.repeat(4096)}`)).toBeNull()
    const eight = Array.from({ length: 8 }, (_, i) => `$x_${i}$`).join(' ')
    expectSurface(
      eight,
      Array.from({ length: 8 }, (_, i) => math(`x_${i}`, false))
    )
    expect(build(`${eight} $x_8$`)).toBeNull()
    const expanded = `\`\`\`math\n${'界'.repeat(3000)}\n\`\`\``
    expect(build(`${expanded}\n\n${expanded}`)).toBeNull()
  })
})
