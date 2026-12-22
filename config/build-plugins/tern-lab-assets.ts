import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import { resolve } from 'node:path'
import type { Plugin } from 'vite'
import cjk from '../tern-lab-cjk.json'

// Exact paths only. Never copy these large, optional files to production output.
const assets: Record<string, string> = {
  [`/tern-lab/${cjk.font.name}`]: 'font/otf',
  '/tern-lab/stencil_tern_web.js': 'text/javascript',
  '/tern-lab/stencil_tern_web_bg.wasm': 'application/wasm'
}

export function ternLabAssets(): Plugin {
  return {
    name: 'orca-tern-lab-assets',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        const url = req.url?.split('?')[0] ?? ''
        const mime = Object.hasOwn(assets, url) ? assets[url] : undefined
        if (!mime || (req.method !== 'GET' && req.method !== 'HEAD')) {
          return next()
        }
        const path = resolve('.cache/tern-lab/1.0.1', url.slice('/tern-lab/'.length))
        const info = await stat(path).catch(() => null)
        if (!info?.isFile()) {
          res.statusCode = 404
          return res.end('Run node config/scripts/development/setup/prepare-tern-lab.mjs first')
        }
        res.setHeader('Content-Type', mime)
        res.setHeader('Content-Length', String(info.size))
        res.setHeader('X-Content-Type-Options', 'nosniff')
        if (req.method === 'HEAD') {
          return res.end()
        }
        const source = createReadStream(path)
        res.on('close', () => source.destroy())
        source.on('error', (error) => res.destroy(error)).pipe(res)
      })
    }
  }
}
