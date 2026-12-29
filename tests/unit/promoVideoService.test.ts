import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Logger } from '../../src/main/logging/logger'
import {
  PromoVideoService,
  buildFfmpegRenderArgs,
  buildPromoFiltergraph,
  escapeFfmpegFilterText,
  parseFfmpegProgressTimeSec
} from '../../src/main/media/promoVideoService'
import { ProcessSupervisor } from '../../src/main/process/processSupervisor'

describe('PromoVideoService', () => {
  let tempRoot: string
  let supervisor: ProcessSupervisor

  beforeEach(() => {
    tempRoot = mkdtempSync(path.join(os.tmpdir(), 'roblue-promo-'))
    supervisor = new ProcessSupervisor()
  })

  afterEach(async () => {
    await supervisor.terminateAll()
    rmSync(tempRoot, { recursive: true, force: true })
  })

  it('escapes quotes, colons, backslashes, percents, commas, and Unicode safely', () => {
    const escaped = escapeFfmpegFilterText("Built 'Obby': 100%, C:\\dev [ทดสอบ]\nline2")
    expect(escaped).not.toContain('\n')
    expect(escaped).toContain("\\'")
    expect(escaped).toContain('\\:')
    expect(escaped).toContain('\\%')
    expect(escaped).toContain('\\,')
    expect(escaped).toContain('ทดสอบ')
  })

  it('builds 9:16 filtergraphs for all 3 templates and both framing modes', () => {
    const promptStory = buildPromoFiltergraph({
      templateId: 'prompt-story',
      framing: 'blur-pad',
      hookText: 'I built this',
      subtitleText: 'Watch now'
    })
    expect(promptStory).toContain('boxblur=24:6')
    expect(promptStory).toContain('1080:1920')
    expect(promptStory).toContain('[vout]')

    const showcase = buildPromoFiltergraph({
      templateId: 'showcase',
      framing: 'crop-fill',
      hookText: 'New Boss'
    })
    expect(showcase).toContain('vignette=')

    const teach = buildPromoFiltergraph({
      templateId: 'teach-one-thing',
      framing: 'crop-fill',
      hookText: 'Tip 1'
    })
    expect(teach).toContain('drawtext=')
  })

  it('parses stderr progress timestamps and builds shell-free argv arrays', () => {
    expect(parseFfmpegProgressTimeSec('frame=120 fps=30 time=00:00:04.50 bitrate=1000k')).toBeCloseTo(4.5)
    expect(parseFfmpegProgressTimeSec('no timestamp here')).toBeNull()

    const args = buildFfmpegRenderArgs({
      clipPath: 'in.mp4',
      outputPath: 'out.mp4',
      filtergraph: '[0:v]setsar=1[vout]',
      startSec: 2,
      durationSec: 10
    })
    expect(args).toContain('-filter_complex')
    expect(args).toContain('libx264')
    expect(args[args.length - 1]).toBe('out.mp4')
  })

  it('verifies SHA-256 on managed ffmpeg install and rejects corrupted downloads', async () => {
    const payload = Buffer.from('fake-zip-bytes')
    const validSha = createHash('sha256').update(payload).digest('hex')

    const badService = new PromoVideoService({
      projectService: { findById: () => null },
      supervisor,
      logger: new Logger(),
      env: { ROBLUE_MANAGED_TOOLS_DIR: path.join(tempRoot, 'tools-bad') },
      allowLocalhostHttp: true,
      ffmpegCatalogEntry: {
        version: '7.1',
        url: 'http://127.0.0.1:9999/ffmpeg.zip',
        sha256: 'deadbeef'.repeat(8),
        downloadSizeHint: '1 KB',
        downloadSource: 'localhost',
        verifyRelativePaths: ['bin/ffmpeg.exe']
      },
      fetchFn: (async () => new Response(payload, { status: 200 })) as typeof fetch,
      extractZipFn: vi.fn()
    })
    await expect(badService.installManagedFfmpeg()).rejects.toThrow(/checksum mismatch/i)

    const goodService = new PromoVideoService({
      projectService: { findById: () => null },
      supervisor,
      logger: new Logger(),
      env: { ROBLUE_MANAGED_TOOLS_DIR: path.join(tempRoot, 'tools-ok') },
      platform: 'win32',
      allowLocalhostHttp: true,
      ffmpegCatalogEntry: {
        version: '7.1',
        url: 'http://127.0.0.1:9999/ffmpeg.zip',
        sha256: validSha,
        downloadSizeHint: '1 KB',
        downloadSource: 'localhost',
        verifyRelativePaths: ['bin/ffmpeg.exe']
      },
      fetchFn: (async () => new Response(payload, { status: 200 })) as typeof fetch,
      extractZipFn: async (_zip, dest) => {
        const exe = path.join(dest, 'ffmpeg.exe')
        writeFileSync(exe, 'stub')
      }
    })
    const installed = await goodService.installManagedFfmpeg()
    expect(installed.available).toBe(true)
    expect(installed.source).toBe('managed')
  })

  it('renders via fake ffmpeg emitting progress and cleans up temp file on cancel', async () => {
    const clipPath = path.join(tempRoot, 'clip.mp4')
    writeFileSync(clipPath, 'video')
    const outPath = path.join(tempRoot, 'final.mp4')

    const fakeScript = path.join(tempRoot, 'fake-ffmpeg.mjs')
    writeFileSync(
      fakeScript,
      [
        "import fs from 'node:fs'",
        "const args = process.argv.slice(2)",
        "if (args[0] === '-version') { console.log('ffmpeg version fake-7.1'); process.exit(0) }",
        "const out = args[args.length - 1]",
        "fs.writeFileSync(out, 'partial')",
        "process.stderr.write('time=00:00:02.00\\n')",
        "if (process.env.FAKE_HANG === '1') { setTimeout(() => process.exit(0), 10000) } else { setTimeout(() => { fs.writeFileSync(out, 'done'); process.exit(0) }, 60) }"
      ].join('\n')
    )
    const launcher = path.join(tempRoot, process.platform === 'win32' ? 'fake-ffmpeg.cmd' : 'fake-ffmpeg.sh')
    writeFileSync(
      launcher,
      process.platform === 'win32'
        ? `@echo off\r\n"${process.execPath}" "${fakeScript}" %*\r\n`
        : `#!/bin/sh\nexec "${process.execPath}" "${fakeScript}" "$@"\n`
    )

    const progressEvents: number[] = []
    const service = new PromoVideoService({
      projectService: {
        findById: () => ({
          id: 'p1',
          name: 'Obby',
          path: tempRoot,
          exists: true,
          createdAt: '',
          lastOpenedAt: '',
          isGitRepo: false
        })
      },
      supervisor,
      logger: new Logger(),
      env: { ...process.env, ROBLUE_FFMPEG_PATH: launcher },
      emitProgress: (ev) => {
        if (ev.phase === 'rendering') progressEvents.push(ev.percent)
      }
    })

    const copy = await service.draftPromoCopy({
      projectId: 'p1',
      templateId: 'prompt-story',
      topic: 'Double Jump'
    })
    expect(copy.source).toBe('template')
    expect(copy.hashtags.length).toBeGreaterThan(0)

    const result = await service.renderPromo(
      {
        projectId: 'p1',
        clipPath,
        templateId: 'prompt-story',
        framing: 'blur-pad',
        hookText: 'Double Jump',
        startSec: 0,
        endSec: 4
      },
      outPath
    )
    expect(result.rendered).toBe(true)
    expect(existsSync(outPath)).toBe(true)
    expect(progressEvents.length).toBeGreaterThan(0)

    const cancelService = new PromoVideoService({
      projectService: { findById: () => null },
      supervisor,
      logger: new Logger(),
      env: { ...process.env, ROBLUE_FFMPEG_PATH: launcher, FAKE_HANG: '1' }
    })
    const cancelOut = path.join(tempRoot, 'cancelled.mp4')
    const renderPromise = cancelService.renderPromo(
      {
        projectId: 'p1',
        clipPath,
        templateId: 'showcase',
        framing: 'crop-fill',
        hookText: 'Test',
        startSec: 0,
        endSec: 5
      },
      cancelOut
    )
    await new Promise((resolve) => setTimeout(resolve, 250))
    await cancelService.cancelRender()
    const cancelled = await renderPromise
    expect(cancelled.rendered).toBe(false)
    expect(existsSync(cancelOut)).toBe(false)
  })
})
