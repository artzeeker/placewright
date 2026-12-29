import { randomUUID } from 'node:crypto'
import {
  AGENT_IDS,
  type AgentId,
  type AssetGenerateRequest,
  type AssetGenerationEvent,
  type AssetSessionMessage,
  type AssetStylePreset,
  type AssetVisualCritiqueImage,
  type DirectApiProviderId,
  type ProceduralParamValues,
  type Project,
  type RobloxAssetProfile,
  type RobloxValidationReport
} from '@shared/contracts'
import { AcpClient } from '../acp/acpClient'
import { DirectApiClient } from '../agents/directApiClient'
import {
  pickAutoAuthenticateMethod,
  type AgentService
} from '../agents/agentService'
import {
  applyDesiredEffortToAcpSession,
  applyDesiredModelToAcpSession
} from '../agents/agentModelsService'
import type { Logger } from '../logging/logger'
import type { ProcessSupervisor } from '../process/processSupervisor'
import type { SettingsService } from '../settings/settingsService'
import {
  compileProceduralCode,
  type CompileProceduralResult
} from './proceduralCompiler'
import { PROFILE_LIMITS, validateGlbBuffer } from './robloxValidator'

const AGENT_TIMEOUT_MS = 90_000
const MAX_REPAIR_ATTEMPTS = 2

export interface ProceduralAgentServiceOptions {
  agentService: AgentService
  settingsService: SettingsService
  supervisor: ProcessSupervisor
  logger: Logger
  appVersion?: string
  getDirectApiAuth?: () => {
    provider: DirectApiProviderId
    apiKey: string
    baseUrl: string
    customModel: string
  } | null
  emitEvent?: (event: AssetGenerationEvent) => void
}

export interface GeneratedProceduralAssetOutput {
  code: string
  compiled: CompileProceduralResult
  validation: RobloxValidationReport
  agentId: AgentId
  agentName: string
  modelId: string | null
  effort: string | null
  attempts: number
}

const DSL_REFERENCE = `ROBLUE3D PROCEDURAL DSL REFERENCE (author in Roblox Studs, Y-up, 1 stud = 0.28m):
- Define an optional \`const params = [ ... ];\` array (max 12 controls) with:
  - { key, label, type: 'number', default, min, max, step }
  - { key, label, type: 'color', default: '#rrggbb' }
  - { key, label, type: 'boolean', default: true }
  - { key, label, type: 'select', default, options: [{ label, value }] }
- Define \`function build(ctx, p) { ... }\` (pure JS, NO imports/require/fs/fetch/DOM).
- Shapes (centered at local origin):
  - ctx.box(w, h, d)
  - ctx.roundedBox(w, h, d, radius, segs)
  - ctx.cylinder(rTop, rBot, h, segs)
  - ctx.cone(r, h, segs)
  - ctx.sphere(r, wSegs, hSegs)
  - ctx.capsule(r, len, segs)
  - ctx.torus(majorR, tubeR, radialSegs, tubularSegs)
  - ctx.prism(r, h, sides)
  - ctx.wedge(w, h, d)
  - ctx.lathe([[r, y], ...], segs)
  - ctx.extrude([[x, y], ...], { depth })
  - ctx.tube([[x, y, z], ...], radius, tubularSegs, radialSegs)
  - ctx.loft([[[x,y,z],...], ...], closedCaps)
- Modifiers & Arrays (return new geom handle):
  - ctx.transform(g, { pos: [x,y,z], rot: [degX,degY,degZ], scale: n | [x,y,z] })
  - ctx.displace(g, { scale, amplitude, seed })
  - ctx.taper(g, { amount })
  - ctx.twist(g, { angleDeg })
  - ctx.bend(g, { angleDeg })
  - ctx.mirror(g, 'x'|'y'|'z')
  - ctx.radialArray(g, { count, radius, rotateItems })
  - ctx.linearArray(g, { count, step: [x,y,z] })
  - ctx.merge([g1, g2, ...])
- Textures & Materials:
  - ctx.texture('woodPlanks'|'stoneBrick'|'brushedMetal'|'fabric'|'stripes'|'checker'|'noiseGradient', { color, secondaryColor, scale, roughness, metalness, seed })
  - ctx.material({ color, roughness, metalness, emissive, texture, doubleSided })
- Assembly (at least 1 required):
  - ctx.part(name, geom, mat, { pos, rot, scale })
- Helpers: ctx.rand(seed) returns deterministic PRNG function ().`

function styleInstruction(style: AssetStylePreset): string {
  switch (style) {
    case 'low-poly':
      return 'Use crisp low-poly silhouettes, modest segment counts (6-10), harmonious flat colors.'
    case 'voxel':
      return 'Build from clean aligned boxes/blocks evoking classic voxel/Roblox charm.'
    case 'realistic':
      return 'Use layered sub-parts, procedural PBR textures (woodPlanks/stoneBrick/brushedMetal/fabric), and realistic proportions.'
    case 'pbr-stylized':
    default:
      return 'Use stylized multi-part silhouettes with rounded/beveled details and procedural PBR textures.'
  }
}

export function extractGeneratorCode(raw: string): string {
  const trimmed = raw.trim()
  const fenceRegex = /```(?:js|javascript|ts)?\s*\r?\n([\s\S]*?)```/i
  const match = fenceRegex.exec(trimmed)
  const candidate = (match?.[1] ?? trimmed).trim()
  if (!candidate) {
    throw new Error('The AI agent returned an empty procedural script.')
  }
  if (!/function\s+build\s*\(|build\s*=/.test(candidate)) {
    throw new Error('The generated script must define function build(ctx, p) { ... }.')
  }
  return candidate
}

function summarizeValidationFailures(report: RobloxValidationReport): string {
  const bad = report.checks.filter((c) => c.status === 'fail')
  if (bad.length === 0) return ''
  return bad
    .map((c) => `- ${c.label}: actual ${c.actual}, target ${c.target}. ${c.message}`)
    .join('\n')
}

export class ProceduralAgentService {
  private readonly agentService: AgentService
  private readonly settingsService: SettingsService
  private readonly supervisor: ProcessSupervisor
  private readonly logger: Logger
  private readonly appVersion: string
  private readonly getDirectApiAuth?: ProceduralAgentServiceOptions['getDirectApiAuth']
  private readonly emitEvent?: (event: AssetGenerationEvent) => void
  private readonly activeClients = new Map<string, AcpClient | DirectApiClient>()
  private readonly cancelledJobs = new Set<string>()

  constructor(options: ProceduralAgentServiceOptions) {
    this.agentService = options.agentService
    this.settingsService = options.settingsService
    this.supervisor = options.supervisor
    this.logger = options.logger
    this.appVersion = options.appVersion ?? '0.1.0'
    this.getDirectApiAuth = options.getDirectApiAuth
    this.emitEvent = options.emitEvent
  }

  cancel(jobId?: string): void {
    if (jobId) {
      this.cancelledJobs.add(jobId)
      const client = this.activeClients.get(jobId)
      if (client) {
        void client.close().catch(() => undefined)
      }
      return
    }
    for (const [id, client] of this.activeClients.entries()) {
      this.cancelledJobs.add(id)
      void client.close().catch(() => undefined)
    }
  }

  async shutdown(): Promise<void> {
    this.cancel()
  }

  async generate(
    project: Project,
    request: AssetGenerateRequest,
    jobId = randomUUID()
  ): Promise<GeneratedProceduralAssetOutput> {
    const limits = PROFILE_LIMITS[request.profile]
    const heightHint = request.targetHeightStuds ?? (request.profile === 'tool' ? 4.5 : 4)
    const initialPrompt = [
      'ROBLUE_PROCEDURAL_3D_REQUEST',
      'Create a Roblox game-ready procedural 3D asset script in JavaScript using ONLY the roblue3d DSL below.',
      'Do NOT use any tools, do NOT explain your answer, and respond with ONLY a single ```js code block.',
      '',
      DSL_REFERENCE,
      '',
      `Asset request: ${request.prompt.trim()}`,
      `Style: ${request.style} — ${styleInstruction(request.style)}`,
      `Target Roblox profile: ${limits.label} (hard max ${limits.hardPerMeshTriangles} tris/mesh, recommended <= ${limits.recommendedTotalTriangles} tris total).`,
      `Target overall height: ~${heightHint} studs.`,
      'Position parts so the whole model rests nicely upright (compiler will ground minY=0 and center X/Z).',
      'Expose 3 to 6 useful editable params (size/proportions/colors/seed) in const params = [...].'
    ].join('\n')

    return this.runGenerateLoop(project, request.profile, initialPrompt, {}, jobId, {
      agentId: request.agentId,
      modelId: request.modelId,
      effort: request.effort
    })
  }

  async refine(
    project: Project,
    profile: RobloxAssetProfile,
    currentCode: string,
    paramValues: ProceduralParamValues,
    validation: RobloxValidationReport,
    instruction: string,
    jobId = randomUUID(),
    options?: {
      agentId?: AgentId
      modelId?: string | null
      effort?: string | null
      history?: AssetSessionMessage[]
    }
  ): Promise<GeneratedProceduralAssetOutput> {
    const limits = PROFILE_LIMITS[profile]
    const recentHistory = (options?.history ?? []).slice(-8)
    const historyBlock =
      recentHistory.length > 0
        ? [
            'Previous design conversation (most recent turns):',
            ...recentHistory.map((m) =>
              m.role === 'user'
                ? `- User: ${m.text.slice(0, 300)}`
                : `- Assistant${m.revisionNumber ? ` (v${m.revisionNumber})` : ''}: ${m.text.slice(0, 220)}`
            ),
            ''
          ]
        : []

    const initialPrompt = [
      'ROBLUE_PROCEDURAL_3D_REFINE',
      'Update the existing Roblue procedural 3D JavaScript script according to the user instruction.',
      'Do NOT use any tools, do NOT explain your answer, and respond with ONLY a single ```js code block.',
      '',
      DSL_REFERENCE,
      '',
      ...historyBlock,
      `Current validation: ${validation.status} (score ${validation.score}, ${validation.totalTriangles} tris, ${validation.dimensionsStuds.x}x${validation.dimensionsStuds.y}x${validation.dimensionsStuds.z} studs).`,
      `Profile target: ${limits.label} (max ${limits.hardPerMeshTriangles} tris/mesh).`,
      `Current param values: ${JSON.stringify(paramValues)}`,
      '',
      'Existing generator.js:',
      '```js',
      currentCode.trim(),
      '```',
      '',
      `User refinement instruction: ${instruction.trim()}`
    ].join('\n')

    return this.runGenerateLoop(project, profile, initialPrompt, paramValues, jobId, {
      agentId: options?.agentId,
      modelId: options?.modelId,
      effort: options?.effort
    })
  }

  async visualCritique(
    project: Project,
    profile: RobloxAssetProfile,
    currentCode: string,
    paramValues: ProceduralParamValues,
    validation: RobloxValidationReport,
    images: AssetVisualCritiqueImage[],
    jobId = randomUUID(),
    options?: {
      agentId?: AgentId
      modelId?: string | null
      effort?: string | null
    }
  ): Promise<
    | { outcome: 'unsupported'; message: string }
    | { outcome: 'looks-good'; message: string }
    | { outcome: 'refined'; output: GeneratedProceduralAssetOutput; message: string }
  > {
    const {
      agentId: selectedAgentId,
      modelId: selectedModelId,
      effort: selectedEffort
    } = this.settingsService.resolveAgentSelection('assets', {
      agentId: options?.agentId,
      modelId: options?.modelId,
      effort: options?.effort
    })
    const overridePath = this.settingsService.getAgentOverridePath(selectedAgentId)
    const provider = this.agentService.getProvider(selectedAgentId)
    const detection = await this.agentService.detect(selectedAgentId, overridePath)
    if (detection.status !== 'ready' || !detection.commandPath) {
      throw new Error(
        detection.message ??
          `${provider.name} is not ready. Configure an AI agent in Agent & Settings.`
      )
    }

    if (selectedAgentId !== AGENT_IDS.directApi) {
      return {
        outcome: 'unsupported',
        message:
          'Visual Self-Critique requires a vision-capable Built-in API Agent. Select Built-in API Agent in 3D Assets to inspect rendered angles automatically.'
      }
    }

    const auth = this.getDirectApiAuth?.()
    if (!auth?.apiKey) {
      return {
        outcome: 'unsupported',
        message:
          'Built-in API Agent is not configured. Add a vision-capable API key in Settings > Agents to run Visual Self-Critique.'
      }
    }

    const limits = PROFILE_LIMITS[profile]
    const critiquePrompt = [
      'ROBLUE_PROCEDURAL_3D_VISUAL_CRITIQUE',
      `Inspect the attached renders (${images.map((i) => i.angle).join(', ')}) of this Roblox procedural 3D asset (with optional R15 reference dummy for scale).`,
      'Check silhouette readability, floating/disconnected parts, proportions, and material contrast.',
      'If the model already looks solid and well-proportioned, respond with ONLY the exact word: LOOKS_GOOD',
      'Otherwise, respond with ONLY a single improved ```js code block using the roblue3d DSL (no prose).',
      '',
      DSL_REFERENCE,
      '',
      `Current validation: ${validation.status} (score ${validation.score}, ${validation.totalTriangles} tris, ${validation.dimensionsStuds.x}x${validation.dimensionsStuds.y}x${validation.dimensionsStuds.z} studs).`,
      `Profile target: ${limits.label} (max ${limits.hardPerMeshTriangles} tris/mesh).`,
      `Current param values: ${JSON.stringify(paramValues)}`,
      '',
      'Existing generator.js:',
      '```js',
      currentCode.trim(),
      '```'
    ].join('\n')

    this.emitEvent?.({
      jobId,
      projectId: project.id,
      phase: 'prompting',
      message: `Inspecting rendered angles with ${detection.name}…`,
      attempt: 1
    })

    const rawResponse = await this.invokeAgentOnce(
      jobId,
      detection.commandPath,
      provider.args,
      provider,
      project.path,
      critiquePrompt,
      selectedModelId,
      selectedEffort,
      images
    )

    if (/^\s*LOOKS_GOOD\s*$/i.test(rawResponse)) {
      return {
        outcome: 'looks-good',
        message: `${detection.name} inspected the renders and reported the model looks good.`
      }
    }

    const code = extractGeneratorCode(rawResponse)
    const compiled = await compileProceduralCode(code, paramValues)
    const nextValidation = await validateGlbBuffer(compiled.glb, profile)
    return {
      outcome: 'refined',
      message: `${detection.name} refined the model from visual inspection (${nextValidation.totalTriangles.toLocaleString()} tris, score ${nextValidation.score}/100).`,
      output: {
        code,
        compiled,
        validation: nextValidation,
        agentId: selectedAgentId,
        agentName: detection.name,
        modelId: selectedModelId,
        effort: selectedEffort,
        attempts: 1
      }
    }
  }

  private async runGenerateLoop(
    project: Project,
    profile: RobloxAssetProfile,
    initialPrompt: string,
    paramValues: ProceduralParamValues,
    jobId: string,
    selectionOverride?: {
      agentId?: AgentId
      modelId?: string | null
      effort?: string | null
    }
  ): Promise<GeneratedProceduralAssetOutput> {
    const {
      agentId: selectedAgentId,
      modelId: selectedModelId,
      effort: selectedEffort
    } = this.settingsService.resolveAgentSelection('assets', selectionOverride)
    const overridePath = this.settingsService.getAgentOverridePath(selectedAgentId)
    const provider = this.agentService.getProvider(selectedAgentId)
    const detection = await this.agentService.detect(selectedAgentId, overridePath)
    if (detection.status !== 'ready' || !detection.commandPath) {
      throw new Error(
        detection.message ??
          `${provider.name} is not ready. Configure an AI agent in Agent & Settings.`
      )
    }

    let promptText = initialPrompt
    let lastCode = ''
    let lastError = ''

    for (let attempt = 1; attempt <= MAX_REPAIR_ATTEMPTS + 1; attempt += 1) {
      if (this.cancelledJobs.has(jobId)) {
        this.cancelledJobs.delete(jobId)
        this.emitEvent?.({
          jobId,
          projectId: project.id,
          phase: 'cancelled',
          message: 'Generation cancelled.',
          attempt
        })
        throw new Error('Generation cancelled.')
      }

      this.emitEvent?.({
        jobId,
        projectId: project.id,
        phase: attempt === 1 ? 'prompting' : 'repairing',
        message:
          attempt === 1
            ? `Asking ${detection.name} to write procedural 3D code…`
            : `Auto-repairing script (attempt ${attempt - 1}/${MAX_REPAIR_ATTEMPTS})…`,
        attempt
      })

      const rawResponse = await this.invokeAgentOnce(
        jobId,
        detection.commandPath,
        provider.args,
        provider,
        project.path,
        promptText,
        selectedModelId,
        selectedEffort
      )

      if (this.cancelledJobs.has(jobId)) {
        this.cancelledJobs.delete(jobId)
        throw new Error('Generation cancelled.')
      }

      let code: string
      try {
        code = extractGeneratorCode(rawResponse)
        lastCode = code
      } catch (error) {
        lastError = error instanceof Error ? error.message : String(error)
        promptText = this.buildRepairPrompt(rawResponse, lastError, profile)
        continue
      }

      this.emitEvent?.({
        jobId,
        projectId: project.id,
        phase: 'compiling',
        message: 'Compiling procedural 3D geometry in sandbox…',
        attempt
      })

      let compiled: CompileProceduralResult
      try {
        compiled = await compileProceduralCode(code, paramValues)
      } catch (error) {
        lastError = error instanceof Error ? error.message : String(error)
        promptText = this.buildRepairPrompt(code, `Compile/sandbox error: ${lastError}`, profile)
        continue
      }

      this.emitEvent?.({
        jobId,
        projectId: project.id,
        phase: 'validating',
        message: 'Checking Roblox Game-Ready rules…',
        attempt
      })

      const validation = await validateGlbBuffer(compiled.glb, profile)
      if (validation.status === 'blocked' && attempt <= MAX_REPAIR_ATTEMPTS) {
        const failures = summarizeValidationFailures(validation)
        lastError = failures || 'Failed Roblox Game-Ready validation.'
        promptText = this.buildRepairPrompt(code, `Roblox validation blocked:\n${failures}`, profile)
        continue
      }

      this.logger.info('Procedural 3D asset generated via ACP agent', {
        projectId: project.id,
        agentId: selectedAgentId,
        modelId: selectedModelId,
        effort: selectedEffort,
        attempt,
        triangles: compiled.triangleCount,
        status: validation.status
      })

      return {
        code,
        compiled,
        validation,
        agentId: selectedAgentId,
        agentName: detection.name,
        modelId: selectedModelId,
        effort: selectedEffort,
        attempts: attempt
      }
    }

    throw new Error(
      `Failed to generate a valid procedural asset after ${MAX_REPAIR_ATTEMPTS + 1} attempts: ${lastError || 'unknown error'}${lastCode ? '' : ' (no code returned)'}`
    )
  }

  private buildRepairPrompt(previous: string, errorDetail: string, profile: RobloxAssetProfile): string {
    const limits = PROFILE_LIMITS[profile]
    return [
      'ROBLUE_PROCEDURAL_3D_REPAIR',
      'Fix the following Roblue procedural 3D JavaScript script so it compiles cleanly and passes Roblox validation.',
      'Do NOT use any tools, do NOT explain, respond with ONLY a single ```js code block.',
      '',
      DSL_REFERENCE,
      '',
      `Error / issues to fix:\n${errorDetail}`,
      `Profile hard limit: ${limits.hardPerMeshTriangles} tris/mesh, recommended <= ${limits.recommendedTotalTriangles} tris.`,
      '',
      'Previous script:',
      '```js',
      previous.slice(0, 12_000),
      '```'
    ].join('\n')
  }

  private async invokeAgentOnce(
    jobId: string,
    commandPath: string,
    args: string[],
    provider: ReturnType<AgentService['getProvider']>,
    cwd: string,
    promptText: string,
    modelId: string | null = null,
    effort: string | null = null,
    images?: AssetVisualCritiqueImage[]
  ): Promise<string> {
    const collected: string[] = []
    let client: AcpClient | DirectApiClient
    if (provider.id === AGENT_IDS.directApi) {
      const auth = this.getDirectApiAuth?.()
      if (!auth?.apiKey) {
        throw new Error(
          'Built-in API Agent is not configured. Add an API key in Agent & Settings.'
        )
      }
      client = new DirectApiClient({
        processId: `procedural-3d-${jobId}-${randomUUID().slice(0, 8)}`,
        provider: auth.provider,
        apiKey: auth.apiKey,
        baseUrl: auth.baseUrl || undefined,
        defaultModel: modelId || auth.customModel || undefined,
        cwd,
        supervisor: this.supervisor,
        logger: this.logger,
        allowTools: false,
        onPermissionRequest: async () => ({
          outcome: { outcome: 'cancelled' }
        }),
        onSessionUpdate: (notification) => {
          const update = notification.update as unknown as {
            sessionUpdate?: string
            content?: { type?: string; text?: string }
          }
          if (
            update?.sessionUpdate === 'agent_message_chunk' &&
            update.content?.type === 'text' &&
            typeof update.content.text === 'string'
          ) {
            collected.push(update.content.text)
          }
        }
      })
    } else {
      client = new AcpClient({
        processId: `procedural-3d-${jobId}-${randomUUID().slice(0, 8)}`,
        commandPath,
        args,
        cwd,
        supervisor: this.supervisor,
        logger: this.logger,
        appVersion: this.appVersion,
        // Strictly code-only & read-only: refuse all tool execution requests.
        onPermissionRequest: async () => ({
          outcome: { outcome: 'cancelled' }
        }),
        onSessionUpdate: (notification) => {
          const update = notification.update as unknown as {
            sessionUpdate?: string
            content?: { type?: string; text?: string }
          }
          if (
            update?.sessionUpdate === 'agent_message_chunk' &&
            update.content?.type === 'text' &&
            typeof update.content.text === 'string'
          ) {
            collected.push(update.content.text)
          }
        }
      })
    }
    this.activeClients.set(jobId, client)
    try {
      const init = await client.initialize({ timeoutMs: AGENT_TIMEOUT_MS })
      const authMethod = pickAutoAuthenticateMethod(provider, init.authMethods)
      if (authMethod) {
        await client.authenticate(authMethod, { timeoutMs: AGENT_TIMEOUT_MS })
      }
      const session = await client.createSession(cwd, [], { timeoutMs: AGENT_TIMEOUT_MS })
      let activeOptions = session.configOptions
      if (modelId && activeOptions?.length) {
        const updated = await applyDesiredModelToAcpSession(
          client,
          session.sessionId,
          activeOptions,
          modelId,
          this.logger
        )
        if (updated) activeOptions = updated
      }
      if (effort && activeOptions?.length) {
        await applyDesiredEffortToAcpSession(
          client,
          session.sessionId,
          activeOptions,
          effort,
          this.logger
        )
      }
      if (client instanceof DirectApiClient && images && images.length > 0) {
        await client.prompt(session.sessionId, promptText, {
          timeoutMs: AGENT_TIMEOUT_MS,
          images
        })
      } else {
        await client.prompt(session.sessionId, promptText, { timeoutMs: AGENT_TIMEOUT_MS })
      }
    } finally {
      this.activeClients.delete(jobId)
      await client.close().catch(() => undefined)
    }
    return collected.join('')
  }
}
