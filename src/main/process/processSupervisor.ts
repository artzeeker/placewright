import { spawn, type ChildProcess, type SpawnOptions } from 'node:child_process'
import type { CommandInvocation } from './command'

export interface ManagedProcessInfo {
  id: string
  pid: number | null
  display: string
  startedAt: number
  running: boolean
}

interface Entry {
  info: ManagedProcessInfo
  child: ChildProcess
}

function hasExited(child: ChildProcess): boolean {
  return child.exitCode !== null || child.signalCode !== null
}

function isStdinClosed(child: ChildProcess): boolean {
  const stdin = child.stdin
  if (!stdin) {
    return true
  }
  return stdin.destroyed || stdin.writableEnded || !stdin.writable
}

function waitForExit(child: ChildProcess, timeoutMs: number): Promise<boolean> {
  if (hasExited(child)) {
    return Promise.resolve(true)
  }

  return new Promise((resolve) => {
    const onExit = (): void => {
      cleanup()
      resolve(true)
    }
    const timer = setTimeout(() => {
      cleanup()
      resolve(hasExited(child))
    }, timeoutMs)
    const cleanup = (): void => {
      clearTimeout(timer)
      child.removeListener('exit', onExit)
    }

    child.once('exit', onExit)
  })
}

function runTaskkill(pid: number): Promise<void> {
  return new Promise((resolve) => {
    let settled = false
    let timer: NodeJS.Timeout | undefined
    const done = (): void => {
      if (settled) {
        return
      }
      settled = true
      if (timer) {
        clearTimeout(timer)
      }
      resolve()
    }
    const killer = spawn('taskkill', ['/PID', String(pid), '/T', '/F'], {
      stdio: 'ignore',
      windowsHide: true
    })
    killer.once('error', done)
    killer.once('close', done)
    killer.unref?.()
    timer = setTimeout(done, 5000)
    timer.unref?.()
  })
}

export class ProcessSupervisor {
  private readonly entries = new Map<string, Entry>()

  spawn(id: string, invocation: CommandInvocation, options: SpawnOptions = {}): ChildProcess {
    if (this.entries.has(id)) {
      throw new Error(`Process "${id}" is already registered.`)
    }

    const child = spawn(invocation.file, invocation.args, {
      ...options,
      windowsHide: options.windowsHide ?? true,
      windowsVerbatimArguments:
        invocation.windowsVerbatimArguments ?? options.windowsVerbatimArguments
    })

    const entry: Entry = {
      info: {
        id,
        pid: child.pid ?? null,
        display: invocation.display,
        startedAt: Date.now(),
        running: true
      },
      child
    }
    this.entries.set(id, entry)

    const removeEntry = (): void => {
      entry.info.running = false
      if (this.entries.get(id) === entry) {
        this.entries.delete(id)
      }
    }

    child.once('exit', removeEntry)
    child.once('error', removeEntry)

    return child
  }

  getChild(id: string): ChildProcess | undefined {
    return this.entries.get(id)?.child
  }

  list(): ManagedProcessInfo[] {
    return [...this.entries.values()].map((entry) => ({ ...entry.info }))
  }

  async terminate(id: string, graceMs = 1000): Promise<void> {
    const entry = this.entries.get(id)
    if (!entry) {
      return
    }

    const { child } = entry
    if (!hasExited(child)) {
      if (process.platform === 'win32') {
        let exited = false
        if (graceMs > 0 && isStdinClosed(child)) {
          exited = await waitForExit(child, Math.min(graceMs, 300))
        }
        if (!exited) {
          if (child.pid) {
            await runTaskkill(child.pid)
          } else {
            child.kill()
          }
          exited = await waitForExit(child, 1500)
        }
        if (!exited && !hasExited(child)) {
          // Keep the entry so callers can observe that the process is still
          // running instead of silently pretending it exited cleanly.
          entry.info.running = true
          return
        }
      } else {
        child.kill('SIGTERM')
        const exited = await waitForExit(child, graceMs)
        if (!exited) {
          child.kill('SIGKILL')
          await waitForExit(child, 500)
        }
      }
    }

    if (this.entries.get(id) === entry) {
      this.entries.delete(id)
    }
  }

  async terminateAll(): Promise<void> {
    const ids = [...this.entries.keys()]
    await Promise.all(ids.map((id) => this.terminate(id)))
  }
}
