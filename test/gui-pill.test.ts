import { describe, expect, it, vi } from "vitest"
import { autocompactPillView, format, sourceLabel, usageTokens } from "../gui/pill.js"

const payload = {
  global: 500_000,
  project: 600_000,
  session: null as number | null,
  effective: 600_000,
  source: "project" as const,
  enabled: true,
  projects: [],
  settingsPath: "/tmp/autocompact.json",
  degraded: false,
}

function session(usage?: Record<string, number>) {
  return { id: "ses_1", directory: "/project", usage }
}

describe("pill helpers", () => {
  it("formats compact token counts and labels sources", () => {
    expect(format(243_000)).toBe("243k")
    expect(format(600_000)).toBe("600k")
    expect(sourceLabel("chat")).toBe("Chat")
    expect(sourceLabel("project")).toBe("Project")
    expect(sourceLabel("global")).toBe("Global")
    expect(sourceLabel("config")).toBe("Config")
  })

  it("sums every session usage bucket", () => {
    expect(
      usageTokens({
        input: 100_000,
        output: 43_000,
        reasoning: 5_000,
        cacheRead: 90_000,
        cacheWrite: 5_000,
      }),
    ).toBe(243_000)
    expect(usageTokens(undefined)).toBe(0)
    expect(usageTokens({ input: Number.NaN, cacheRead: -5 })).toBe(0)
  })
})

describe("autocompactPillView", () => {
  it("labels current tokens against the effective threshold", () => {
    const view = autocompactPillView({
      session: session({ input: 243_000 }),
      payload,
    })
    expect(view?.label).toBe("243k / 600k")
    expect(view?.tone).toBeUndefined()
    expect(view?.rows).toEqual([
      { id: "source", label: "Source", detail: "Project" },
      { id: "global", label: "Global", detail: "500k" },
      { id: "project", label: "Project", detail: "600k" },
    ])
  })

  it("shows inherit when no project override applies", () => {
    const view = autocompactPillView({
      session: session({ input: 243_000 }),
      payload: { ...payload, project: null, effective: 500_000, source: "global" },
    })
    expect(view?.label).toBe("243k / 500k")
    expect(view?.rows?.[0]).toEqual({ id: "source", label: "Source", detail: "Global" })
    expect(view?.rows?.[2]).toEqual({ id: "project", label: "Project", detail: "Inherit" })
  })

  it("warns at 80% and turns danger at 90%", () => {
    expect(
      autocompactPillView({
        session: session({ input: 490_000 }),
        payload,
      })?.tone,
    ).toBe("warning")
    expect(
      autocompactPillView({
        session: session({ input: 540_000 }),
        payload,
      })?.tone,
    ).toBe("danger")
  })

  it("uses a chat override and offers a reset", () => {
    const run = vi.fn()
    const view = autocompactPillView({
      session: session({ input: 243_000 }),
      payload: { ...payload, session: 700_000, effective: 700_000, source: "chat" },
      onReset: run,
    })
    expect(view?.label).toBe("243k / 700k")
    expect(view?.rows?.[0]).toEqual({ id: "source", label: "Source", detail: "Chat" })
    const reset = view?.rows?.find((row) => row.id === "reset")
    expect(reset?.label).toBe("Reset chat override")
    reset?.run?.()
    expect(run).toHaveBeenCalled()
  })

  it("renders nothing without usage", () => {
    expect(autocompactPillView({ session: session(), payload })).toBeUndefined()
    expect(autocompactPillView({ session: null, payload })).toBeUndefined()
  })

  it("hides when the settings file is degraded or effective is not positive", () => {
    expect(
      autocompactPillView({
        session: session({ input: 243_000 }),
        payload: { ...payload, degraded: true },
      }),
    ).toBeUndefined()
    expect(
      autocompactPillView({
        session: session({ input: 243_000 }),
        payload: { ...payload, effective: 0 },
      }),
    ).toBeUndefined()
  })
})
