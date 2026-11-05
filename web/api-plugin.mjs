import { createWebImageService } from './image-service.mjs'
import { createCreativeSession } from './creative-session.mjs'
import { createKeychainStore } from './keychain-store.mjs'

export function webApiPlugin(scope, dependencies = {}) {
  const service = createWebImageService(scope, { ...dependencies, credentialStore: dependencies.credentialStore === undefined && !dependencies.fetch && process.platform === 'darwin' ? createKeychainStore(scope.projectDir) : dependencies.credentialStore })
  const json = (res, code, data) => { res.statusCode = code; res.setHeader('Content-Type', 'application/json'); res.setHeader('Cache-Control', 'no-store'); res.end(JSON.stringify(data)) }
  return { name: 'local-creative-web-api', configureServer(server) {
    const sessions = createCreativeSession(scope, service)
    server.httpServer?.once('close', () => sessions.dispose())
    // Protect all local project API endpoints, including the reused storage API.
    server.middlewares.use((req, res, next) => {
      if (!req.url?.startsWith('/api/')) return next()
      if (!/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(req.headers.host || '')) return json(res, 403, { error: '仅允许本机访问' })
      if (req.headers.origin && req.headers.origin !== `http://${req.headers.host}`) return json(res, 403, { error: '拒绝跨来源 API 请求' })
      if (!['GET', 'HEAD'].includes(req.method) && !req.headers['content-type']?.startsWith('application/json')) return json(res, 415, { error: '需要 JSON 请求' })
      next()
    })
    server.middlewares.use('/api/web-images', async (req, res) => {
      try {
        const path = new URL(req.url, 'http://127.0.0.1').pathname
        if (req.method === 'GET') {
          if (path === '/status') { await service.ready; return json(res, 200, service.status()) }
          if (path === '/jobs') return json(res, 200, { jobs: await service.list() })
          if (path === '/reference-image') {
            const query = new URL(req.url, 'http://127.0.0.1').searchParams, image = await service.referencePreview(query.get('pageId'), query.get('shapeId'))
            res.setHeader('Content-Type', image.mimeType); res.setHeader('Cache-Control', 'no-store'); return res.end(image.bytes)
          }
          if (path === '/conversation') return json(res, 200, await sessions.history(new URL(req.url, 'http://127.0.0.1').searchParams.get('pageId')))
          const batch = /^\/batches\/(batch-[a-f0-9-]{36})$/.exec(path)
          if (batch) return json(res, 200, await sessions.get(batch[1]))
          const match = /^\/jobs\/(web-[a-f0-9-]{36})(\/image)?$/.exec(path)
          if (match?.[2]) { const bytes = await service.preview(match[1]); res.setHeader('Content-Type', 'image/png'); res.setHeader('Cache-Control', 'no-store'); return res.end(bytes) }
          if (match) return json(res, 200, await service.get(match[1]))
        }
        if (req.method === 'POST') {
          let raw = ''
          for await (const chunk of req) { raw += chunk; if (raw.length > 150000) return json(res, 413, { error: '请求过大' }) }
          const body = JSON.parse(raw || '{}')
          if (path === '/connect') return json(res, 200, await service.configure(body.apiKey))
          if (path === '/references/analyze') return json(res, 200, await service.analyzeReferences(body))
          if (path === '/jobs') return json(res, 202, await service.start(body))
          if (path === '/batches') return json(res, 202, await sessions.start(body))
          const batch = /^\/batches\/(batch-[a-f0-9-]{36})\/(resume|stop)$/.exec(path)
          if (batch) return json(res, 200, await sessions[batch[2]](batch[1]))
          const match = /^\/jobs\/(web-[a-f0-9-]{36})\/recover$/.exec(path)
          if (match) return json(res, 200, await service.recover(match[1]))
        }
        json(res, 404, { error: '接口不存在' })
      } catch (error) { json(res, 400, { error: String(error.message).replace(/sk-[\w-]+/g, '[REDACTED]') }) }
    })
  } }
}
