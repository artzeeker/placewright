const DEFAULT_API_BASE_URL = 'https://api.github.com'

export interface GitHubApiUser {
  login: string
  name: string | null
  email: string | null
}

export interface GitHubApiRepository {
  fullName: string
  htmlUrl: string
  cloneUrl: string
  defaultBranch: string
  private: boolean
}

export interface GitHubApiPullRequest {
  number: number
  htmlUrl: string
  title: string
  baseRef: string
  headRef: string
}

export interface GitHubApiClientOptions {
  apiBaseUrl?: string
  fetchFn?: typeof fetch
  userAgent?: string
}

export class GitHubApiError extends Error {
  constructor(
    message: string,
    readonly status: number
  ) {
    super(message)
    this.name = 'GitHubApiError'
  }
}

export class GitHubApiClient {
  private readonly apiBaseUrl: string
  private readonly fetchFn: typeof fetch
  private readonly userAgent: string

  constructor(options: GitHubApiClientOptions = {}) {
    this.apiBaseUrl = (
      options.apiBaseUrl ??
      process.env.PLACEWRIGHT_GITHUB_API_BASE_URL ??
      DEFAULT_API_BASE_URL
    ).replace(/\/+$/, '')
    this.fetchFn = options.fetchFn ?? fetch
    this.userAgent = options.userAgent ?? 'Placewright-Desktop'
  }

  async getCurrentUser(token: string): Promise<GitHubApiUser> {
    const data = await this.request<Record<string, unknown>>(token, 'GET', '/user')
    const login = typeof data.login === 'string' ? data.login.trim() : ''
    if (!login) {
      throw new GitHubApiError('GitHub returned an invalid user profile.', 502)
    }
    const name = typeof data.name === 'string' && data.name.trim() ? data.name.trim() : null
    let email = typeof data.email === 'string' && data.email.trim() ? data.email.trim() : null
    if (!email) {
      email = await this.getPrimaryEmail(token).catch(() => null)
    }
    return { login, name, email }
  }

  async getPrimaryEmail(token: string): Promise<string | null> {
    const list = await this.request<Array<Record<string, unknown>>>(
      token,
      'GET',
      '/user/emails'
    )
    if (!Array.isArray(list)) return null
    const primary = list.find(
      (entry) => entry && entry.primary === true && entry.verified === true && typeof entry.email === 'string'
    )
    if (primary && typeof primary.email === 'string') return primary.email
    const verified = list.find(
      (entry) => entry && entry.verified === true && typeof entry.email === 'string'
    )
    return verified && typeof verified.email === 'string' ? verified.email : null
  }

  async getRepository(
    token: string,
    owner: string,
    repo: string
  ): Promise<GitHubApiRepository> {
    const data = await this.request<Record<string, unknown>>(
      token,
      'GET',
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`
    )
    return this.toRepository(data)
  }

  async createRepository(
    token: string,
    input: { name: string; private: boolean; description?: string }
  ): Promise<GitHubApiRepository> {
    const payload: Record<string, unknown> = {
      name: input.name,
      private: input.private,
      auto_init: false
    }
    if (input.description) {
      payload.description = input.description
    }
    const data = await this.request<Record<string, unknown>>(
      token,
      'POST',
      '/user/repos',
      payload
    )
    return this.toRepository(data)
  }

  async listOpenPullRequests(
    token: string,
    owner: string,
    repo: string,
    headBranch: string
  ): Promise<GitHubApiPullRequest[]> {
    const query = new URLSearchParams({
      state: 'open',
      head: `${owner}:${headBranch}`,
      per_page: '10'
    })
    const list = await this.request<Array<Record<string, unknown>>>(
      token,
      'GET',
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls?${query.toString()}`
    )
    if (!Array.isArray(list)) return []
    return list.map((item) => this.toPullRequest(item))
  }

  async createPullRequest(
    token: string,
    owner: string,
    repo: string,
    input: { title: string; body?: string; head: string; base: string; draft?: boolean }
  ): Promise<GitHubApiPullRequest> {
    const data = await this.request<Record<string, unknown>>(
      token,
      'POST',
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls`,
      {
        title: input.title,
        body: input.body ?? '',
        head: input.head,
        base: input.base,
        draft: input.draft === true
      }
    )
    return this.toPullRequest(data)
  }

  private toRepository(data: Record<string, unknown>): GitHubApiRepository {
    const fullName = typeof data.full_name === 'string' ? data.full_name : ''
    const htmlUrl = typeof data.html_url === 'string' ? data.html_url : ''
    const cloneUrl = typeof data.clone_url === 'string' ? data.clone_url : ''
    const defaultBranch =
      typeof data.default_branch === 'string' && data.default_branch.trim()
        ? data.default_branch.trim()
        : 'main'
    if (!fullName || !htmlUrl || !cloneUrl) {
      throw new GitHubApiError('GitHub returned an incomplete repository object.', 502)
    }
    return {
      fullName,
      htmlUrl,
      cloneUrl,
      defaultBranch,
      private: data.private === true
    }
  }

  private toPullRequest(data: Record<string, unknown>): GitHubApiPullRequest {
    const number = typeof data.number === 'number' ? data.number : 0
    const htmlUrl = typeof data.html_url === 'string' ? data.html_url : ''
    const title = typeof data.title === 'string' ? data.title : ''
    const baseObj =
      data.base && typeof data.base === 'object'
        ? (data.base as Record<string, unknown>)
        : {}
    const headObj =
      data.head && typeof data.head === 'object'
        ? (data.head as Record<string, unknown>)
        : {}
    return {
      number,
      htmlUrl,
      title,
      baseRef: typeof baseObj.ref === 'string' ? baseObj.ref : '',
      headRef: typeof headObj.ref === 'string' ? headObj.ref : ''
    }
  }

  private async request<T>(
    token: string,
    method: 'GET' | 'POST',
    endpoint: string,
    body?: Record<string, unknown>
  ): Promise<T> {
    const response = await this.fetchFn(`${this.apiBaseUrl}${endpoint}`, {
      method,
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${token}`,
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': this.userAgent,
        ...(body ? { 'Content-Type': 'application/json' } : {})
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(25_000)
    })

    const rawText = await response.text().catch(() => '')
    let parsed: unknown = null
    if (rawText) {
      try {
        parsed = JSON.parse(rawText)
      } catch {
        parsed = null
      }
    }

    if (!response.ok) {
      const msg =
        parsed && typeof parsed === 'object' && typeof (parsed as Record<string, unknown>).message === 'string'
          ? String((parsed as Record<string, unknown>).message)
          : `HTTP ${response.status} ${response.statusText}`
      throw new GitHubApiError(`GitHub API error (${response.status}): ${msg}`, response.status)
    }

    return parsed as T
  }
}
