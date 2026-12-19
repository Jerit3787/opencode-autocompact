import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import plugin from "./index"

const SESSION_ID = "ses_a"

type Subscriber = {
  push: (event: any) => void
  close: () => void
}

class EventBus {
  private subscribers = new Set<Subscriber>()

  subscribe(options?: { signal?: AbortSignal }) {
    const queue: any[] = []
    let wake: (() => void) | undefined
    let closed = false
    const signal = options?.signal

    const close = () => {
      closed = true
      wake?.()
    }
    const subscriber: Subscriber = {
      push: (event) => {
        queue.push(event)
        wake?.()
      },
      close,
    }
    this.subscribers.add(subscriber)
    signal?.addEventListener("abort", close, { once: true })

    const bus = this
    return {
      async *[Symbol.asyncIterator]() {
        try {
          while (!closed) {
            if (queue.length > 0) {
              yield queue.shift()
              continue
            }
            await new Promise<void>((resolve) => {
              wake = resolve
            })
            wake = undefined
          }
        } finally {
          bus.subscribers.delete(subscriber)
          signal?.removeEventListener("abort", close)
        }
      },
      return: async () => {
        close()
        return { done: true as const, value: undefined }
      },
    }
  }

  emit(event: any) {
    for (const subscriber of Array.from(this.subscribers)) subscriber.push(event)
  }

  get subscriberCount() {
    return this.subscribers.size
  }
}

const cleanupFns: Array<() => Promise<void> | void> = []

afterEach(async () => {
  await Promise.all(cleanupFns.splice(0).map((fn) => fn()))
})

const sleep = (ms = 30) => new Promise((resolve) => setTimeout(resolve, ms))

async function waitFor(predicate: () => boolean, timeout = 1_000) {
  const started = Date.now()
  while (!predicate()) {
    if (Date.now() - started > timeout) throw new Error("timed out waiting for condition")
    await sleep(5)
  }
}

async function setupTest() {
  const dir = await mkdtemp(path.join(tmpdir(), "autocompact-plugin-"))
  cleanupFns.push(() => rm(dir, { recursive: true, force: true }))
  const settingsPath = path.join(dir, "autocompact.json")
  const projectA = path.join(dir, "project-a")
  const projectB = path.join(dir, "project-b")

  await writeFile(
    settingsPath,
    JSON.stringify({
      version: 1,
      global: { threshold: 500_000 },
      projects: { [projectA]: { threshold: 600_000 } },
    }),
    "utf8",
  )

  const bus = new EventBus()
  const sessions = new Map<string, any>([
    [
      SESSION_ID,
      {
        id: SESSION_ID,
        metadata: {},
        model: { providerID: "provider", id: "model" },
        location: { directory: projectA },
      },
    ],
  ])

  async function start(locationDirectory: string) {
    const compactCalls: string[] = []
    const ctx = {
      options: { threshold: 500_000, settingsPath },
      location: {
        directory: locationDirectory,
        project: { canonical: locationDirectory },
      },
      storage: {
        get: async () => undefined,
        remove: async () => {},
      },
      session: {
        get: async ({ sessionID }: { sessionID: string }) => {
          const session = sessions.get(sessionID)
          if (!session) throw new Error(`Session not found: ${sessionID}`)
          return session
        },
        context: async () => [],
        compact: async ({ sessionID }: { sessionID: string }) => {
          compactCalls.push(sessionID)
          return {}
        },
        update: async () => {},
        synthetic: async () => {},
      },
      model: { list: async () => ({ data: [] }) },
      event: { subscribe: (options?: { signal?: AbortSignal }) => bus.subscribe(options) },
      rpc: {
        register: async () => ({
          dispose: () => {},
          events: { emit: async () => {} },
        }),
      },
      command: { transform: async (callback: (editor: any) => void) => callback({ add: () => {} }) },
      tool: { transform: async (callback: (editor: any) => void) => callback({ add: () => {} }) },
    } as any

    const cleanup = await plugin.setup(ctx)
    if (cleanup) cleanupFns.push(() => cleanup())
    return { ctx, compactCalls }
  }

  return { bus, projectA, projectB, settingsPath, sessions, start }
}

describe("autocompact plugin events", () => {
  it("does not let another project's instance compact with the global fallback", async () => {
    const { bus, projectA, projectB, start } = await setupTest()
    const a = await start(projectA)
    const b = await start(projectB)
    await waitFor(() => bus.subscriberCount === 2)

    bus.emit({
      type: "session.step.ended",
      location: { directory: projectA },
      data: { sessionID: SESSION_ID, tokens: { input: 550_000 } },
    })
    await sleep()

    expect(a.compactCalls).toEqual([])
    expect(b.compactCalls).toEqual([])

    bus.emit({
      type: "session.step.ended",
      location: { directory: projectA },
      data: { sessionID: SESSION_ID, tokens: { input: 610_000 } },
    })
    await waitFor(() => a.compactCalls.length === 1)

    expect(a.compactCalls).toEqual([SESSION_ID])
    expect(b.compactCalls).toEqual([])
  })

  it("ignores another location's session when the event carries no location", async () => {
    const { bus, projectA, projectB, start } = await setupTest()
    const a = await start(projectA)
    const b = await start(projectB)
    await waitFor(() => bus.subscriberCount === 2)

    bus.emit({
      type: "session.step.ended",
      data: { sessionID: SESSION_ID, tokens: { input: 550_000 } },
    })
    await sleep()

    expect(a.compactCalls).toEqual([])
    expect(b.compactCalls).toEqual([])

    bus.emit({
      type: "session.step.ended",
      data: { sessionID: SESSION_ID, tokens: { input: 610_000 } },
    })
    await waitFor(() => a.compactCalls.length === 1)

    expect(a.compactCalls).toEqual([SESSION_ID])
    expect(b.compactCalls).toEqual([])
  })
})
