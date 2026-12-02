import { isCaptchaEnabled } from '@/features/auth/utils/captchaConfig'

describe('isCaptchaEnabled', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('returns false in non-production when override is unset', () => {
    vi.stubEnv('PROD', false)
    vi.stubEnv('VITE_CAPTCHA_ENABLED', undefined)

    expect(isCaptchaEnabled()).toBe(false)
  })

  it('returns true in production when override is unset', () => {
    vi.stubEnv('PROD', true)
    vi.stubEnv('VITE_CAPTCHA_ENABLED', undefined)

    expect(isCaptchaEnabled()).toBe(true)
  })

  it('honors VITE_CAPTCHA_ENABLED=true override', () => {
    vi.stubEnv('PROD', false)
    vi.stubEnv('VITE_CAPTCHA_ENABLED', 'true')

    expect(isCaptchaEnabled()).toBe(true)
  })

  it('honors VITE_CAPTCHA_ENABLED=false override', () => {
    vi.stubEnv('PROD', true)
    vi.stubEnv('VITE_CAPTCHA_ENABLED', 'false')

    expect(isCaptchaEnabled()).toBe(false)
  })
})
