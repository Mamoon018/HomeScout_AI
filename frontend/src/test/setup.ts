import '@testing-library/jest-dom/vitest'
import { cleanup } from '@testing-library/react'
import { toast } from 'sonner'

vi.stubEnv('SITE_KEY_CAPTCHA', 'test-site-key')

vi.mock('@marsidev/react-turnstile', async () => {
  const { MockTurnstile } = await import('@/test/mocks/turnstile')
  return { Turnstile: MockTurnstile }
})

afterEach(() => {
  localStorage.clear()
  toast.dismiss()
  cleanup()
})
