import { getUserWelcome, resetWelcomeStateForTests } from '@/features/auth/api/authApi'
import { apiFetch, ensureRefreshed, resetRefreshStateForTests } from '@/lib/apiClient'

describe('apiClient refresh deduplication', () => {
  const originalFetch = globalThis.fetch

  it('bounds refresh waiting by the original total operation deadline', async () => {
    vi.useFakeTimers()
    const fetcher = vi.fn(async (path: RequestInfo | URL) => {
      if (String(path) === '/auth/refresh') return new Promise<Response>(() => {})
      return { ok: false, status: 401, json: async () => ({ code: 'token_expired' }) } as Response
    })
    vi.stubGlobal('fetch', fetcher)
    try {
      const request = apiFetch('/api/apartment-search/tasks/example/status', { method: 'GET' }, { totalTimeoutMs: 30000 })
      await vi.advanceTimersByTimeAsync(30000)
      expect(await request).toMatchObject({ ok: false, aborted: true })
      expect(fetcher).toHaveBeenCalledTimes(2)
    } finally { vi.useRealTimers() }
  })

  afterEach(() => {
    globalThis.fetch = originalFetch
    vi.unstubAllGlobals()
    resetRefreshStateForTests()
    resetWelcomeStateForTests()
  })

  it('deduplicates concurrent refresh calls and retries protected requests', async () => {
    let refreshCalls = 0
    let welcomeCalls = 0

    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const method = init?.method ?? 'GET'

      if (url === '/auth/refresh' && method === 'POST') {
        refreshCalls += 1
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({ message: 'Session refreshed' }),
        })
      }

      if (url === '/api/user_welcome' && method === 'GET') {
        welcomeCalls += 1
        if (welcomeCalls === 1) {
          return Promise.resolve({
            ok: false,
            status: 401,
            json: async () => ({
              error: 'Not authenticated',
              code: 'token_expired',
            }),
          })
        }
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({ message: 'Welcome Demo User!' }),
        })
      }

      return Promise.reject(new Error(`Unexpected fetch: ${url} ${method}`))
    })
    vi.stubGlobal('fetch', fetchMock)

    const results = await Promise.all([
      getUserWelcome(),
      getUserWelcome(),
      getUserWelcome(),
    ])

    expect(refreshCalls).toBe(1)
    expect(welcomeCalls).toBe(2)
    expect(results.every((result) => result.ok && result.status === 200)).toBe(true)
    expect(results.every((result) => result.data?.message === 'Welcome Demo User!')).toBe(
      true,
    )
  })

  it('shares one refresh promise across concurrent ensureRefreshed calls', async () => {
    let refreshCalls = 0

    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = String(input)
      if (url === '/auth/refresh') {
        refreshCalls += 1
        return new Promise((resolve) => {
          setTimeout(() => {
            resolve({
              ok: true,
              status: 200,
              json: async () => ({ message: 'Session refreshed' }),
            })
          }, 50)
        })
      }
      return Promise.reject(new Error(`Unexpected fetch: ${url}`))
    })
    vi.stubGlobal('fetch', fetchMock)

    const [first, second] = await Promise.all([ensureRefreshed(), ensureRefreshed()])

    expect(refreshCalls).toBe(1)
    expect(first).toBe(true)
    expect(second).toBe(true)
  })

  it('retries apiFetch once after a successful refresh', async () => {
    let welcomeCalls = 0

    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const method = init?.method ?? 'GET'

      if (url === '/auth/refresh' && method === 'POST') {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({ message: 'Session refreshed' }),
        })
      }

      if (url === '/api/user_welcome') {
        welcomeCalls += 1
        if (welcomeCalls === 1) {
          return Promise.resolve({
            ok: false,
            status: 401,
            json: async () => ({
              error: 'Not authenticated',
              code: 'token_expired',
            }),
          })
        }
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({ message: 'Welcome Demo User!' }),
        })
      }

      return Promise.reject(new Error(`Unexpected fetch: ${url}`))
    })
    vi.stubGlobal('fetch', fetchMock)

    const result = await apiFetch<{ message: string }>('/api/user_welcome', { method: 'GET' })

    expect(welcomeCalls).toBe(2)
    expect(result.ok).toBe(true)
    expect(result.data?.message).toBe('Welcome Demo User!')
  })

  it('retries once more when the post-refresh welcome call still returns 401', async () => {
    let welcomeCalls = 0
    let refreshCalls = 0

    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const method = init?.method ?? 'GET'

      if (url === '/auth/refresh' && method === 'POST') {
        refreshCalls += 1
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({ message: 'Session refreshed' }),
        })
      }

      if (url === '/api/user_welcome' && method === 'GET') {
        welcomeCalls += 1
        if (welcomeCalls === 1) {
          return Promise.resolve({
            ok: false,
            status: 401,
            json: async () => ({
              error: 'Not authenticated',
              code: 'token_expired',
            }),
          })
        }
        if (welcomeCalls === 2) {
          return Promise.resolve({
            ok: false,
            status: 401,
            json: async () => ({ error: 'Not authenticated' }),
          })
        }
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({ message: 'Welcome Demo User!' }),
        })
      }

      return Promise.reject(new Error(`Unexpected fetch: ${url} ${method}`))
    })
    vi.stubGlobal('fetch', fetchMock)

    const result = await apiFetch<{ message: string }>('/api/user_welcome', { method: 'GET' })

    expect(refreshCalls).toBe(1)
    expect(welcomeCalls).toBe(3)
    expect(result.ok).toBe(true)
    expect(result.data?.message).toBe('Welcome Demo User!')
  })
})
