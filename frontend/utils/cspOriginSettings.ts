import { cspOrigins } from '../server/utils/cspOrigins'

export interface CspOriginSettings {
  styleOrigins: string
  fontOrigins: string
  imageOrigins: string
  connectOrigins: string
}

// Environment variable for each setting, and its value when the variable is unset.
const settings: Record<keyof CspOriginSettings, { env: string, fallback: string }> = {
  styleOrigins: { env: 'NUXT_SECURITY_STYLE_ORIGINS', fallback: 'https://fonts.googleapis.com' },
  fontOrigins: { env: 'NUXT_SECURITY_FONT_ORIGINS', fallback: 'https://fonts.gstatic.com' },
  imageOrigins: { env: 'NUXT_SECURITY_IMAGE_ORIGINS', fallback: '' },
  connectOrigins: { env: 'NUXT_SECURITY_CONNECT_ORIGINS', fallback: '' },
}

// Extra CSP origins, read from the environment when nuxt.config.ts is evaluated (build
// time): PM2 does not load frontend/.env at runtime. An unset variable keeps the default;
// a set one, even empty, replaces it. An invalid origin throws, so a bad setting stops
// the build instead of failing every page at runtime.
export function cspOriginSettings(env: Record<string, string | undefined>): CspOriginSettings {
  const result = {} as CspOriginSettings
  for (const key of Object.keys(settings) as (keyof CspOriginSettings)[]) {
    const { env: name, fallback } = settings[key]
    const value = env[name] ?? fallback
    try {
      cspOrigins(value)
    }
    catch {
      throw new Error(`${name} must be a comma-separated list of HTTP(S) origins`)
    }
    result[key] = value
  }
  return result
}
