import { afterEach, describe, expect, it } from 'vitest'
import { ProcessSupervisor } from '../../src/main/process/processSupervisor'

const supervisor = new ProcessSupervisor()

afterEach(async () => {
  await supervisor.terminateAll()
})

function sleeperInvocation(name: string): {
  file: string
  args: string[]
  display: string
} {
  return {
    file: process.execPath,
    args: ['-e', `setInterval(() => {}, 1000) // ${name}`],
    display: `node sleeper ${name}`
  }
}

describe('ProcessSupervisor', () => {
  it('tracks a spawned process and terminates it', async () => {
    const child = supervisor.spawn('sleeper-1', sleeperInvocation('one'), {
      stdio: 'ignore'
    })

    expect(child.pid).toBeTypeOf('number')
    expect(supervisor.list()).toHaveLength(1)
    expect(supervisor.list()[0]).toMatchObject({
      id: 'sleeper-1',
      running: true
    })
    expect(supervisor.getChild('sleeper-1')).toBe(child)

    await supervisor.terminate('sleeper-1')

    expect(supervisor.list()).toHaveLength(0)
    expect(child.exitCode !== null || child.signalCode !== null).toBe(true)
  })

  it('rejects duplicate ids while a process is tracked', async () => {
    supervisor.spawn('duplicate', sleeperInvocation('duplicate'), { stdio: 'ignore' })

    expect(() =>
      supervisor.spawn('duplicate', sleeperInvocation('duplicate-2'), { stdio: 'ignore' })
    ).toThrow(/already registered/i)

    await supervisor.terminateAll()
  })

  it('terminates every child with terminateAll', async () => {
    const first = supervisor.spawn('first', sleeperInvocation('first'), { stdio: 'ignore' })
    const second = supervisor.spawn('second', sleeperInvocation('second'), { stdio: 'ignore' })

    expect(supervisor.list()).toHaveLength(2)
    await supervisor.terminateAll()

    expect(supervisor.list()).toHaveLength(0)
    expect(first.exitCode !== null || first.signalCode !== null).toBe(true)
    expect(second.exitCode !== null || second.signalCode !== null).toBe(true)
  })

  it('treats terminating an unknown id as a no-op', async () => {
    await expect(supervisor.terminate('does-not-exist')).resolves.toBeUndefined()
  })
})
