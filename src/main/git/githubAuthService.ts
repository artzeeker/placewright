import type {
  GitHubAuthSource,
  GitHubAuthStatus,
  GitHubDeviceFlowPollResult,
  GitHubDeviceFlowStart
} from '@shared/contracts'
import type { Logger } from '../logging/logger'
import type { SecretVault } from '../security/secretVault'
import type { SettingsService } from '../settings/settingsService'
import { GitHubApiClient, type GitHubApiUser } from './githubApiClient'

const VAULT_TOKEN_KEY = 'github.token'
const VAULT_SOURCE_KEY = 'github.tokenSource'
const DEFAULT_OAUTH_BASE_URL = 'https://github.com'
const DEFAULT_OAUTH_SCOPES = 'repo read:user user:email'
const USER_CACHE_TTL_MS = 5 * 60_000

export interface GitHubAuthServiceOptions {
  vault: SecretVault
  settingsService: SettingsService
  logger: Logger
  apiClient?: GitHubApiClient
  oauthBaseUrl?: string
  fetchFn?: typeof fetch
  env?: NodeJS.ProcessEnv
}

export class GitHubAuthService {
  private readonly vault: SecretVault
  private readonly settingsService: SettingsService
  private readonly logger: Logger
  readonly apiClient: GitHubApiClient
  private readonly oauthBaseUrl: string
  private readonly fetchFn: typeof fetch
  private readonly env: NodeJS.ProcessEnv
  private userCache: { tokenHint: string; user: GitHubApiUser; at: number } | null = null

  constructor(options: GitHubAuthServiceOptions) {
    this.vault = options.vault
    this.settingsService = options.settingsService
    this.logger = options.logger
    this.fetchFn = options.fetchFn ?? fetch
    this.env = options.env ?? process.env
    this.apiClient =
      options.apiClient ??
      new GitHubApiClient({
        fetchFn: this.fetchFn
      })
    this.oauthBaseUrl = (
      options.oauthBaseUrl ??
      this.env.PLACEWRIGHT_GITHUB_OAUTH_BASE_URL ??
      DEFAULT_OAUTH_BASE_URL
    ).replace(/\/+$/, '')
  }

  getOAuthClientId(): string {
    return (
      this.settingsService.getGitHubOAuthClientId() ||
      this.env.PLACEWRIGHT_GITHUB_OAUTH_CLIENT_ID?.trim() ||
      ''
    )
  }

  setOAuthClientId(clientId: string): void {
    this.settingsService.setGitHubOAuthClientId(clientId)
  }

  getToken(): string | null {
    try {
      const token = this.vault.get(VAULT_TOKEN_KEY)
      return token && token.trim() ? token.trim() : null
    } catch (error) {
      this.logger.warn('Could not read GitHub token from vault', {
        error: error instanceof Error ? error.message : String(error)
      })
      return null
    }
  }

  getTokenSource(): GitHubAuthSource {
    if (!this.vault.has(VAULT_TOKEN_KEY)) return 'none'
    try {
      const raw = this.vault.get(VAULT_SOURCE_KEY)
      if (raw === 'oauth') return 'oauth'
      if (raw === 'pat') return 'pat'
    } catch {
      // Ignore vault read errors for source label.
    }
    return 'pat'
  }

  async getStatus(refresh = false): Promise<GitHubAuthStatus> {
    const encryptionAvailable = this.vault.isAvailable()
    const oauthClientId = this.getOAuthClientId()
    const oauthClientIdConfigured = oauthClientId.length > 0
    const token = this.getToken()
    const maskedTokenHint = this.vault.getMaskedHint(VAULT_TOKEN_KEY)
    if (!token) {
      return {
        authenticated: false,
        account: null,
        name: null,
        email: null,
        source: 'none',
        maskedTokenHint: null,
        encryptionAvailable,
        oauthClientIdConfigured,
        oauthClientId,
        message: null
      }
    }

    const hintKey = maskedTokenHint ?? 'present'
    if (
      !refresh &&
      this.userCache &&
      this.userCache.tokenHint === hintKey &&
      Date.now() - this.userCache.at < USER_CACHE_TTL_MS
    ) {
      const u = this.userCache.user
      return {
        authenticated: true,
        account: u.login,
        name: u.name,
        email: u.email,
        source: this.getTokenSource(),
        maskedTokenHint,
        encryptionAvailable,
        oauthClientIdConfigured,
        oauthClientId,
        message: null
      }
    }

    try {
      const user = await this.apiClient.getCurrentUser(token)
      this.userCache = { tokenHint: hintKey, user, at: Date.now() }
      return {
        authenticated: true,
        account: user.login,
        name: user.name,
        email: user.email,
        source: this.getTokenSource(),
        maskedTokenHint,
        encryptionAvailable,
        oauthClientIdConfigured,
        oauthClientId,
        message: null
      }
    } catch (error) {
      return {
        authenticated: false,
        account: null,
        name: null,
        email: null,
        source: this.getTokenSource(),
        maskedTokenHint,
        encryptionAvailable,
        oauthClientIdConfigured,
        oauthClientId,
        message: error instanceof Error ? error.message : String(error)
      }
    }
  }

  async startDeviceFlow(clientIdOverride?: string): Promise<GitHubDeviceFlowStart> {
    const clientId = clientIdOverride?.trim() || this.getOAuthClientId()
    if (!clientId) {
      throw new Error(
        'GitHub OAuth App Client ID is not configured. Paste a Client ID (with Device Flow enabled) or sign in with a Personal Access Token.'
      )
    }
    if (clientIdOverride?.trim()) {
      this.setOAuthClientId(clientIdOverride.trim())
    }
    const response = await this.fetchFn(`${this.oauthBaseUrl}/login/device/code`, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        client_id: clientId,
        scope: DEFAULT_OAUTH_SCOPES
      }),
      signal: AbortSignal.timeout(20_000)
    })
    const data = (await response.json().catch(() => null)) as Record<string, unknown> | null
    if (!response.ok || !data || typeof data.device_code !== 'string' || typeof data.user_code !== 'string') {
      const msg =
        data && typeof data.error_description === 'string'
          ? data.error_description
          : `GitHub device flow failed (HTTP ${response.status}).`
      throw new Error(msg)
    }
    return {
      deviceCode: data.device_code,
      userCode: data.user_code,
      verificationUri:
        typeof data.verification_uri === 'string'
          ? data.verification_uri
          : 'https://github.com/login/device',
      expiresIn: typeof data.expires_in === 'number' ? data.expires_in : 900,
      interval: typeof data.interval === 'number' ? Math.max(5, data.interval) : 5
    }
  }

  async pollDeviceFlow(
    deviceCode: string,
    clientIdOverride?: string
  ): Promise<GitHubDeviceFlowPollResult> {
    const clientId = clientIdOverride?.trim() || this.getOAuthClientId()
    if (!clientId) {
      return { status: 'error', error: 'GitHub OAuth Client ID is missing.' }
    }
    const response = await this.fetchFn(`${this.oauthBaseUrl}/login/oauth/access_token`, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        client_id: clientId,
        device_code: deviceCode,
        grant_type: 'urn:ietf:params:oauth:grant-type:device_code'
      }),
      signal: AbortSignal.timeout(20_000)
    })
    const data = (await response.json().catch(() => null)) as Record<string, unknown> | null
    if (!data) {
      return { status: 'error', error: `Unexpected GitHub OAuth response (HTTP ${response.status}).` }
    }
    if (typeof data.access_token === 'string' && data.access_token.trim()) {
      const token = data.access_token.trim()
      const user = await this.apiClient.getCurrentUser(token)
      this.vault.set(VAULT_TOKEN_KEY, token)
      this.vault.set(VAULT_SOURCE_KEY, 'oauth')
      this.userCache = {
        tokenHint: this.vault.getMaskedHint(VAULT_TOKEN_KEY) ?? 'present',
        user,
        at: Date.now()
      }
      this.logger.info('Signed in to GitHub via OAuth Device Flow', {
        account: user.login
      })
      return {
        status: 'authorized',
        authStatus: await this.getStatus(false)
      }
    }
    const errCode = typeof data.error === 'string' ? data.error : ''
    if (errCode === 'authorization_pending') return { status: 'pending' }
    if (errCode === 'slow_down') return { status: 'slow_down' }
    if (errCode === 'expired_token') return { status: 'expired', error: 'Device code expired. Start sign-in again.' }
    if (errCode === 'access_denied') return { status: 'denied', error: 'Sign-in was cancelled on GitHub.' }
    return {
      status: 'error',
      error:
        typeof data.error_description === 'string'
          ? data.error_description
          : errCode || 'Could not complete GitHub sign-in.'
    }
  }

  async setPersonalAccessToken(rawToken: string): Promise<GitHubAuthStatus> {
    const token = rawToken.trim()
    if (!token) {
      throw new Error('GitHub token is required.')
    }
    if (!this.vault.isAvailable()) {
      throw new Error('OS credential encryption is unavailable; cannot store GitHub token safely.')
    }
    // Verify the token works before saving it to the vault.
    const user = await this.apiClient.getCurrentUser(token)
    this.vault.set(VAULT_TOKEN_KEY, token)
    this.vault.set(VAULT_SOURCE_KEY, 'pat')
    this.userCache = {
      tokenHint: this.vault.getMaskedHint(VAULT_TOKEN_KEY) ?? 'present',
      user,
      at: Date.now()
    }
    this.logger.info('Saved GitHub Personal Access Token', {
      account: user.login
    })
    return this.getStatus(false)
  }

  async signOut(): Promise<GitHubAuthStatus> {
    this.vault.delete(VAULT_TOKEN_KEY)
    this.vault.delete(VAULT_SOURCE_KEY)
    this.userCache = null
    this.logger.info('Signed out from built-in GitHub auth')
    return this.getStatus(false)
  }
}
