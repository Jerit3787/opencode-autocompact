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
  let version = 1
  const listeners = new Set<() => void>()
  return {
    Text: () => text,
    SetText: (next: string) => {
      text = next
      version += 1
    },
    Version: () => version,
    Changed: {
      Connect: (listener: () => void) => {
        listeners.add(listener)
        return {
          Disconnect: () => {
            listeners.delete(listener)
          },
        }
      },
    },
    type: (next: string) => {
      text = next
      version += 1
      for (const listener of Array.from(listeners)) listener()
    },
  }
}

function fakeCtx() {
  const editors: ReturnType<typeof fakeEditor>[] = []
  return {
    editors,
    CreateEditor: (initial: string) => {
      const editor = fakeEditor(initial || "")
      editors.push(editor)
      return editor
    },
  }
}

function makeView() {
  const memos = new Map<string, { version: string; node: any }>()
  const view = {
    builds: 0,
    Memo(key: string, version: string, build: () => any) {
      const cached = memos.get(key)
      if (cached && cached.version === version) return cached.node
      const node = build()
      view.builds += 1
      memos.set(key, { version, node })
      return node
    },
  }
  return view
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

  it("accepts typing in the global threshold field", () => {
    let redraws = 0
    const page = settingsPage.create(fakeCtx(), {
      redraw: () => {
        redraws += 1
      },
    })
    state.settingsState[state.settingsKey(undefined, undefined)] = payload()
    page.sync()
    const view = makeView()
    let node = page.render(view)
    const field = findNodes(node, (n) => n.type === "field" && n.props.key === "autocompact-global-field")[0]
    expect(field?.props.editor.Text()).toBe("500k")
    expect(view.builds).toBe(1)

    field.props.editor.type("700k")
    expect(redraws).toBe(1)

    node = page.render(view)
    expect(view.builds).toBe(2)
    const updated = findNodes(node, (n) => n.type === "field" && n.props.key === "autocompact-global-field")[0]
    expect(updated?.props.editor.Text()).toBe("700k")
  })

  it("accepts typing in a project threshold field", () => {
    let redraws = 0
    const page = settingsPage.create(fakeCtx(), {
      redraw: () => {
        redraws += 1
      },
    })
    state.settingsState[state.settingsKey(undefined, undefined)] = payload()
    page.sync()
    const view = makeView()
    let node = page.render(view)
    const fieldKey = "autocompact-project-field:/workspace/app"
    const field = findNodes(node, (n) => n.type === "field" && n.props.key === fieldKey)[0]
    expect(field?.props.editor.Text()).toBe("600k")
    expect(view.builds).toBe(1)

    field.props.editor.type("750k")
    expect(redraws).toBe(1)

    node = page.render(view)
    expect(view.builds).toBe(2)
    const updated = findNodes(node, (n) => n.type === "field" && n.props.key === fieldKey)[0]
    expect(updated?.props.editor.Text()).toBe("750k")
  })
})
