import Module, { createRequire } from "node:module"
import { beforeEach, describe, expect, it } from "vitest"

function makeUi() {
  return new Proxy(
    {},
    {
      get(_target, type) {
        return (...args: any[]) => {
          if (type === "text") {
            return { type: "text", content: args[0], props: args[1] || {}, children: [] }
          }
          let props = {}
          let children = []
          for (const arg of args) {
            if (Array.isArray(arg)) children = arg.filter(Boolean)
            else if (arg && typeof arg === "object") {
              if (typeof arg.type === "string") children.push(arg)
              else props = arg
            }
          }
          return { type: String(type), props, children }
        }
      },
    },
  )
}

const activeUi = makeUi()
const originalLoad = (Module as any)._load
;(Module as any)._load = function (request: string, ...rest: any[]) {
  if (request === "@opencode/ui") return activeUi
  return originalLoad.call(this, request, ...rest)
}
const require = createRequire(import.meta.url)
const state = require("../gui/state.js") as any
const settingsPage = require("../gui/settings-page.js") as any

function fakeEditor(initial: string) {
  let text = initial
  return {
    Text: () => text,
    SetText: (next: string) => {
      text = next
    },
    Version: () => 1,
    Changed: { Connect: () => ({ Disconnect: () => {} }) },
  }
}

function fakeCtx() {
  return {
    CreateEditor: (initial: string) => fakeEditor(initial || ""),
  }
}

function makeView() {
  return {
    Memo(_key: string, _version: string, build: () => any) {
      return build()
    },
  }
}

function findNodes(node: any, predicate: (node: any) => boolean, out: any[] = []): any[] {
  if (!node || typeof node !== "object") return out
  if (predicate(node)) out.push(node)
  for (const child of node.children || []) findNodes(child, predicate, out)
  return out
}

function payload(overrides: Record<string, unknown> = {}) {
  return {
    global: 500_000,
    project: null,
    session: null,
    effective: 500_000,
    source: "config",
    enabled: true,
    projects: [{ directory: "/workspace/app", threshold: 600_000 }],
    settingsPath: "/tmp/autocompact.json",
    degraded: false,
    ...overrides,
  }
}

describe("Autocompact settings page", () => {
  beforeEach(() => {
    state.resetSettingsState()
  })

  it("shows a warning badge when the settings file is degraded", () => {
    const page = settingsPage.create(fakeCtx(), {})
    state.settingsState[state.settingsKey(undefined, undefined)] = payload({
      degraded: true,
      backupPath: "/tmp/autocompact.json.bak",
    })
    page.sync()
    const node = page.render(makeView())
    const badges = findNodes(node, (n) => n.type === "badge")
    expect(badges).toHaveLength(1)
    expect(badges[0].props).toMatchObject({
      key: "autocompact-degraded-badge",
      text: "Read-only",
      variant: "warning",
      icon: "circle-exclamation",
    })
    const text = findNodes(node, (n) => n.type === "text")
      .map((n) => String(n.content))
      .join(" | ")
    expect(text).toContain("a backup is at /tmp/autocompact.json.bak")
  })

  it("renders project rows without the degraded badge when healthy", () => {
    const page = settingsPage.create(fakeCtx(), {})
    state.settingsState[state.settingsKey(undefined, undefined)] = payload()
    page.sync()
    const node = page.render(makeView())
    expect(findNodes(node, (n) => n.type === "badge")).toHaveLength(0)
    const rows = findNodes(node, (n) => n.type === "settingsRow")
    const project = rows.find((row) => row.props.key === "autocompact-project-row:/workspace/app")
    expect(project?.props.title).toBe("app")
  })
})
