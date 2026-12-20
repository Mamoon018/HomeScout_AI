export default {
  async fetch(request, env) {
    const incoming = new URL(request.url)
    const isBackendRoute = incoming.pathname.startsWith('/api/')
      || incoming.pathname === '/auth/refresh'
      || incoming.pathname === '/health'

    if (!isBackendRoute) {
      return env.ASSETS.fetch(request)
    }

    const origin = URL.parse(env.BACKEND_ORIGIN)
    if (!origin || origin.protocol !== 'https:') {
      return Response.json({ error: 'Backend origin is not configured' }, { status: 503 })
    }

    origin.pathname = incoming.pathname
    origin.search = incoming.search
    const forwarded = new Request(origin, request)
    forwarded.headers.delete('host')

    try {
      return await fetch(forwarded, { redirect: 'manual', cache: 'no-store' })
    } catch {
      return Response.json({ error: 'Backend unavailable' }, { status: 502 })
    }
  },
}
