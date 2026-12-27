import type { RoblueApi } from '@shared/contracts'

declare global {
  interface Window {
    roblue: RoblueApi
  }
}

export {}
