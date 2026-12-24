import type { PlacewrightApi } from '@shared/contracts'

declare global {
  interface Window {
    placewright: PlacewrightApi
  }
}

export {}
