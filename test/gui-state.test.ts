import { beforeEach, describe, expect, it } from "vitest"
import state from "../gui/state.js"

type RpcResult = { ok: boolean; json?: any; text?: string; error?: string }

function payload(overrides: Record<string, unknown> = {}) {
  return {
    global: 500_000,
    project: null,
    session: null,
    effective: 500_000,
    source: "config",
    enabled: true,
    projects: [],
    settingsPath: "/tmp/autocompact.json",
    degraded: false,
    ...overrides,
  }
}

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

function fakeCtx(
  rpc: (method: string, input: any) => Promise<RpcResult> | RpcResult,
  extras: { OnEvent?: (prefix: string) => any } = {},
) {
  const calls: Array<{ id: string; method: string; input: any }> = []
  const server = {
    RpcAsync: async (id: string, method: string, input: any) => {
      calls.push({ id, method, input })
      return rpc(method, input)
    },
    OnEvent: extras.OnEvent ?? (() => ({ Connect: () => ({ Disconnect: () => {} }) })),
  }
  return {
    calls,
    ctx: {
      GetService: (name: string) => (name === "Server" ? server : null),
    } as never,
  }
}

describe("GUI settings state", () => {
  beforeEach(() => {
    state.resetSettingsState()
  })

  it("does not let a load started before a save overwrite the saved value", async () => {
    const key = state.settingsKey("/generation", "ses_1")
    const pending = deferred<RpcResult>()
    const { ctx } = fakeCtx((method) => {
      if (method === "get") return pending.promise
      if (method === "setGlobal") return { ok: true, json: { output: payload({ global: 700_000 }) } }
      throw new Error(`unexpected ${method}`)
    })

    const loading = state.loadSettings(ctx, { directory: "/generation", sessionID: "ses_1" })
    await state.saveGlobal(ctx, "/generation", "ses_1", 700_000)
    expect(state.settingsState[key]?.global).toBe(700_000)

    // Tolerate the `{ data: { output } }` response wrapper too.
    pending.resolve({ ok: true, json: { data: { output: payload({ global: 500_000 }) } } })
    await loading
    expect(state.settingsState[key]?.global).toBe(700_000)
  })

  it("drops a page load that started before a project save", async () => {
    const pending = deferred<RpcResult>()
    const project = { directory: "/race", threshold: 700_000 }
    let calls = 0
    const { ctx } = fakeCtx((method) => {
      if (method === "get") {
        calls += 1
        if (calls === 1) return pending.promise
        return { ok: true, json: { output: payload({ projects: [project] }) } }
      }
      if (method === "setProject") return { ok: true, json: { output: payload({ projects: [project] }) } }
      throw new Error(`unexpected ${method}`)
    })

    const loading = state.loadSettings(ctx, {})
    await state.saveProject(ctx, "/race", undefined, 700_000)
    await new Promise((resolve) => setTimeout(resolve, 0))
    pending.resolve({ ok: true, json: { output: payload({ projects: [] }) } })
    await loading

    expect(state.settingsState[state.settingsKey(undefined, undefined)]?.projects).toContainEqual(project)
  })

  it("merges a project save into the page payload", async () => {
    const project = { directory: "/merge", threshold: 650_000 }
    const { ctx, calls } = fakeCtx((method) => {
      if (method === "get") return { ok: true, json: { output: payload() } }
      if (method === "setProject") return { ok: true, json: { output: payload({ projects: [project] }) } }
      throw new Error(`unexpected ${method}`)
    })

    await state.loadSettings(ctx, {})
    await state.saveProject(ctx, "/merge", undefined, 650_000)
    expect(state.settingsState[state.settingsKey(undefined, undefined)]?.projects).toEqual([project])
    expect(calls[0]).toEqual({ id: "autocompact", method: "get", input: {} })
    expect(calls[1]).toEqual({
      id: "autocompact",
      method: "setProject",
      input: { directory: "/merge", sessionID: undefined, threshold: 650_000 },
    })
  })

  it("throws the server's error message when an RPC fails", async () => {
    const failures: RpcResult[] = [
      { ok: false, json: { error: { message: "not found" } }, text: "" },
      { ok: false, json: { message: "bad input" }, text: "" },
      { ok: false, text: "plain failure" },
      { ok: false, error: "network down", text: "" },
    ]
    for (const failure of failures) {
      const { ctx } = fakeCtx(() => failure)
      await expect(state.loadSettings(ctx, {})).rejects.toThrow()
    }

    const { ctx } = fakeCtx(() => ({ ok: false, json: { error: { message: "not found" } }, text: "" }))
    await expect(state.loadSettings(ctx, {})).rejects.toThrow("not found")
    const bad = fakeCtx(() => ({ ok: false, json: { message: "bad input" }, text: "" }))
    await expect(state.loadSettings(bad.ctx, {})).rejects.toThrow("bad input")
    const text = fakeCtx(() => ({ ok: false, text: "plain failure" }))
    await expect(state.loadSettings(text.ctx, {})).rejects.toThrow("plain failure")
    const network = fakeCtx(() => ({ ok: false, error: "network down", text: "" }))
    await expect(state.loadSettings(network.ctx, {})).rejects.toThrow("network down")
  })

  it("resets a chat override through setSession with a null threshold", async () => {
    const { ctx, calls } = fakeCtx((method) => {
      if (method === "setSession") {
        return { ok: true, json: { output: payload({ session: null, source: "config", effective: 500_000 }) } }
      }
      if (method === "get") return { ok: true, json: { output: payload() } }
      throw new Error(`unexpected ${method}`)
    })

    await state.clearSession(ctx, "/chat", "ses_9")
    expect(calls).toContainEqual({
      id: "autocompact",
      method: "setSession",
      input: { directory: "/chat", sessionID: "ses_9", threshold: null },
    })
  })

  it("invalidates the cache and notifies observers when rpc.autocompact.changed fires", async () => {
    let handler: ((event: any) => void) | undefined
    let disconnected = false
    let prefix = ""
    const { ctx } = fakeCtx(() => ({ ok: true, json: { output: payload() } }), {
      OnEvent: (value: string) => {
        prefix = value
        return {
          Connect: (callback: (event: any) => void) => {
            handler = callback
            return {
              Disconnect: () => {
                disconnected = true
              },
            }
          },
        }
      },
    })

    const seen: any[] = []
    const stop = state.observeSettings((detail) => seen.push(detail))
    const unsubscribe = state.subscribeSettings(ctx)
    expect(prefix).toBe("rpc.autocompact.changed")

    await state.loadSettings(ctx, {})
    expect(state.settingsState[state.settingsKey(undefined, undefined)]).toBeDefined()

    // Wrapped payload form: `{ data: { directory, sessionID } }`.
    handler?.({ type: "rpc.autocompact.changed", data: { data: { directory: "/x", sessionID: "ses_1" } } })
    expect(state.settingsState[state.settingsKey(undefined, undefined)]).toBeUndefined()
    expect(
      seen.some(
        (detail) =>
          detail.kind === "invalidate" && detail.directory === "/x" && detail.sessionID === "ses_1",
      ),
    ).toBe(true)

    unsubscribe()
    expect(disconnected).toBe(true)
    stop()
  })
})
