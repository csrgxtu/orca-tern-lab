// Run with the checkout's Bun. The same producer handles final Codex Markdown.
import { randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import { buildTernReplyGraphics } from '../../../src/renderer/src/lib/pane-manager/terminal-rendering/tern-lab-reply-graphics'

const origin = 'http://127.0.0.1:4173'
const html = `<!doctype html><html lang="en"><meta charset="utf-8"><title>Live sample</title>
<style>body{font:16px system-ui;color:#242832;margin:24px}button{font:inherit;padding:.35em .8em}output{margin-left:1em}</style>
<h2>Live sample</h2><button>Increment</button><output>0</output>
<script>const n=document.querySelector('output');document.querySelector('button').onclick=()=>{n.textContent=String(Number(n.textContent)+1)}</script></html>`
const server = createServer((req, res) => {
  if (req.method !== 'GET' || req.url !== '/counter') {
    res.writeHead(404).end()
    return
  }
  res
    .writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' })
    .end(html)
})
server.on('error', (error) => {
  console.error(`Cannot start demo at ${origin}: ${error.message}`)
  process.exitCode = 1
})
server.listen(4173, '127.0.0.1', () => {
  const markdown = [
    '```mermaid',
    'flowchart LR',
    '  Sample --> Average',
    '  Average --> Result',
    '```',
    '',
    '$$',
    String.raw`\bar{x}=\frac{1}{n}\sum_{i=1}^{n} x_i`,
    '$$',
    '',
    `webpage: ${origin}/counter`
  ].join('\n')
  const bytes = buildTernReplyGraphics(markdown, `demo-${randomUUID()}`, [origin])
  if (!bytes) {
    server.close()
    throw new Error('No graphic blocks were produced')
  }
  console.log(`Click the page in this output. Ctrl+C stops the local sample server.`)
  process.stdout.write(bytes)
})
