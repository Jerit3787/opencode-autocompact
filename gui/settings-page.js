"use strict";

const ui = require("@opencode/ui");
const state = require("./state");
const tokens = require("./tokens");

/**
 * Builds the Autocompact settings page renderer.
 *
 * Editors are created here during setup (global and Add project) or lazily as
 * project rows arrive in deterministic sorted directory order, never inside a
 * render callback.
 *
 * @param {any} ctx
 * @param {{ version?: () => number, redraw?: () => void }} [options]
 */
function create(ctx, options) {
  const version = options && typeof options.version === "function" ? options.version : () => 0;
  const redraw = options && typeof options.redraw === "function" ? options.redraw : () => {};

  const globalEditor = ctx.CreateEditor("");
  const newProjectEditor = ctx.CreateEditor("");
  /** @type {Map<string, any>} */
  const projectEditors = new Map();
  /** @type {Map<string, number>} */
  const syncedThresholds = new Map();
  let syncedGlobal;

  let error;
  /** @type {string | undefined} */
  let busy;
  let requesting = false;
  let loadFailed = false;
  let started = false;

  function onEditorChanged() {
    redraw();
  }

  globalEditor.Changed.Connect(onEditorChanged);
  newProjectEditor.Changed.Connect(onEditorChanged);

  function currentPayload() {
    return state.settingsState[state.settingsKey(undefined, undefined)];
  }

  function degraded() {
    const payload = currentPayload();
    return Boolean(payload && payload.degraded === true);
  }

  function projectList() {
    const payload = currentPayload();
    if (!payload || !Array.isArray(payload.projects)) return [];
    return payload.projects
      .filter((project) => project && typeof project.directory === "string")
      .slice()
      .sort((a, b) => {
        const left = String(a.directory);
        const right = String(b.directory);
        return left < right ? -1 : left > right ? 1 : 0;
      });
  }

  function syncFromState() {
    const payload = currentPayload();
    if (!payload) return;

    if (syncedGlobal !== payload.global) {
      syncedGlobal = payload.global;
      const desired = tokens.compact(payload.global);
      if (globalEditor.Text() !== desired) globalEditor.SetText(desired);
    }

    const projects = projectList();
    const present = new Set();
    for (const project of projects) {
      const directory = project.directory;
      present.add(directory);
      const desired = tokens.compact(project.threshold);
      let editor = projectEditors.get(directory);
      if (!editor) {
        editor = ctx.CreateEditor(desired);
        editor.Changed.Connect(onEditorChanged);
        projectEditors.set(directory, editor);
        syncedThresholds.set(directory, project.threshold);
        continue;
      }
      if (syncedThresholds.get(directory) !== project.threshold) {
        syncedThresholds.set(directory, project.threshold);
        if (editor.Text() !== desired) editor.SetText(desired);
      }
    }
    for (const directory of Array.from(projectEditors.keys())) {
      if (!present.has(directory)) syncedThresholds.delete(directory);
    }
  }

  function invalidate() {
    loadFailed = false;
  }

  function start() {
    if (started) return;
    started = true;
    requesting = true;
    void state
      .refreshSettings(ctx, {})
      .then(() => {
        error = undefined;
        loadFailed = false;
      })
      .catch((cause) => {
        loadFailed = true;
        error = tokens.messageOf(cause);
      })
      .finally(() => {
        requesting = false;
        redraw();
      });
  }

  function loadMissing() {
    if (requesting || loadFailed) return;
    requesting = true;
    void state
      .loadSettings(ctx, {})
      .then(() => {
        loadFailed = false;
      })
      .catch((cause) => {
        loadFailed = true;
        error = tokens.messageOf(cause);
      })
      .finally(() => {
        requesting = false;
        redraw();
      });
  }

  async function refresh() {
    busy = "refresh";
    loadFailed = false;
    redraw();
    try {
      await state.refreshSettings(ctx, {});
      error = undefined;
      loadFailed = false;
    } catch (cause) {
      loadFailed = true;
      error = tokens.messageOf(cause);
    } finally {
      busy = undefined;
      redraw();
    }
  }

  function blocked() {
    if (!degraded()) return false;
    error = "The settings file could not be read, so it was not changed.";
    redraw();
    return true;
  }

  async function saveGlobalValue() {
    if (blocked()) return;
    const threshold = tokens.parseThreshold(globalEditor.Text());
    if (threshold === undefined) {
      error = tokens.invalidThresholdMessage();
      redraw();
      return;
    }

    error = undefined;
    busy = "global";
    redraw();
    try {
      const payload = await state.saveGlobal(ctx, undefined, undefined, threshold);
      globalEditor.SetText(tokens.compact(payload.global));
    } catch (cause) {
      error = tokens.messageOf(cause);
    } finally {
      busy = undefined;
      redraw();
    }
  }

  async function saveProjectValue(directory) {
    if (blocked()) return;
    const editor = projectEditors.get(directory);
    const threshold = tokens.parseThreshold(editor ? editor.Text() : "");
    if (threshold === undefined) {
      error = tokens.invalidThresholdMessage();
      redraw();
      return;
    }

    error = undefined;
    busy = directory;
    redraw();
    try {
      await state.saveProject(ctx, directory, undefined, threshold);
      if (editor) editor.SetText(tokens.compact(threshold));
    } catch (cause) {
      error = tokens.messageOf(cause);
    } finally {
      busy = undefined;
      redraw();
    }
  }

  async function useGlobal(directory) {
    if (blocked()) return;
    error = undefined;
    busy = directory;
    redraw();
    try {
      await state.saveProject(ctx, directory, undefined, null);
    } catch (cause) {
      error = tokens.messageOf(cause);
    } finally {
      busy = undefined;
      redraw();
    }
  }

  async function addProject() {
    if (blocked()) return;
    const directory = newProjectEditor.Text().trim();
    const current = currentPayload();
    const fallback = current ? current.global : undefined;
    if (!directory || fallback === undefined) {
      error = "Enter an absolute project directory, for example /Users/you/project.";
      redraw();
      return;
    }

    error = undefined;
    busy = "new";
    redraw();
    try {
      const existing = await state.loadSettings(ctx, { directory }, true);
      if (existing.project !== null) {
        error = "That project already has an override. Edit its row instead.";
        redraw();
        // The forced lookup advanced the store epoch; restart the page load
        // it may have invalidated before returning.
        void state.loadSettings(ctx, {}).catch(() => {});
        return;
      }
      await state.saveProject(ctx, directory, undefined, fallback);
      newProjectEditor.SetText("");
    } catch (cause) {
      error = tokens.messageOf(cause);
    } finally {
      busy = undefined;
      redraw();
    }
  }

  function controlsRow(key, children) {
    return ui.row({ key, w: "full", maxW: 360, gap: 8, align: "center", wrap: true }, children);
  }

  function pageNode() {
    const current = currentPayload();
    const isDegraded = Boolean(current && current.degraded === true);
    const children = [];

    if (error) {
      children.push(
        ui.text(error, {
          key: "autocompact-error",
          size: 12,
          weight: "regular",
          lineHeight: 16,
          color: "status-danger",
          role: "alert",
          wrap: true,
        })
      );
    }

    if (isDegraded) {
      const path = current && current.settingsPath ? String(current.settingsPath) : "";
      const backup = current && current.backupPath ? `; a backup is at ${current.backupPath}` : "";
      children.push(
        ui.row(
          { key: "autocompact-degraded-row", w: "full", gap: 8, align: "start", wrap: true },
          [
            ui.badge({
              key: "autocompact-degraded-badge",
              text: "Read-only",
              variant: "warning",
              icon: "circle-exclamation",
              shrink: false,
            }),
            ui.text(
              `The settings file could not be read, so saves are disabled. Fix or remove ${path}${backup}.`,
              {
                key: "autocompact-degraded",
                size: 12,
                weight: "regular",
                lineHeight: 16,
                color: "status-warning",
                role: "alert",
                wrap: true,
                grow: 1,
                minW: 0,
              }
            ),
          ]
        )
      );
    }

    const globalControl = controlsRow("autocompact-global-controls", [
      ui.field({
        key: "autocompact-global-field",
        editor: globalEditor,
        label: "Global threshold",
        placeholder: "500k",
        disabled: isDegraded,
        grow: 1,
        minW: 0,
        shrink: true,
        onSubmit: () => {
          void saveGlobalValue();
        },
      }),
      ui.button({
        key: "autocompact-global-save",
        text: "Save",
        variant: "neutral",
        size: "small",
        disabled: isDegraded,
        loading: busy === "global",
        onPress: () => {
          void saveGlobalValue();
        },
      }),
    ]);

    children.push(
      ui.settingsList({ key: "autocompact-global", title: "Global default" }, [
        ui.settingsRow(
          {
            key: "autocompact-global-row",
            id: "autocompact-global-default",
            title: "Default threshold",
            description: "Used when a project has no override.",
          },
          globalControl
        ),
      ])
    );

    const projectRows = projectList().map((project) => {
      const directory = project.directory;
      const editor = projectEditors.get(directory);
      const rowBusy = busy === directory;
      const controls = [];
      if (editor) {
        controls.push(
          ui.field({
            key: `autocompact-project-field:${directory}`,
            editor,
            label: `Threshold for ${directory}`,
            placeholder: "Use global",
            disabled: isDegraded,
            grow: 1,
            minW: 0,
            shrink: true,
            onSubmit: () => {
              void saveProjectValue(directory);
            },
          })
        );
      }
      controls.push(
        ui.button({
          key: `autocompact-project-save:${directory}`,
          text: "Save",
          variant: "neutral",
          size: "small",
          disabled: isDegraded,
          loading: rowBusy,
          onPress: () => {
            void saveProjectValue(directory);
          },
        }),
        ui.button({
          key: `autocompact-project-use-global:${directory}`,
          text: "Use global",
          variant: "ghost",
          size: "small",
          disabled: isDegraded || rowBusy,
          onPress: () => {
            void useGlobal(directory);
          },
        })
      );

      return ui.settingsRow(
        {
          key: `autocompact-project-row:${directory}`,
          id: `autocompact-project:${directory}`,
          title: tokens.projectName(directory),
          description: directory,
        },
        controlsRow(`autocompact-project-controls:${directory}`, controls)
      );
    });

    const addControl = controlsRow("autocompact-add-controls", [
      ui.field({
        key: "autocompact-add-field",
        editor: newProjectEditor,
        label: "Project directory",
        placeholder: "/Users/you/project",
        disabled: isDegraded,
        grow: 1,
        minW: 0,
        shrink: true,
        onSubmit: () => {
          void addProject();
        },
      }),
      ui.button({
        key: "autocompact-add-button",
        text: "Add",
        variant: "neutral",
        size: "small",
        disabled: isDegraded || !newProjectEditor.Text().trim(),
        loading: busy === "new",
        onPress: () => {
          void addProject();
        },
      }),
    ]);

    const addRow = ui.settingsRow(
      {
        key: "autocompact-add-row",
        id: "autocompact-add-project",
        title: "Add project",
        description: "Add an absolute directory, then edit its threshold above. Project keys are canonical.",
      },
      addControl
    );

    children.push(ui.settingsList({ key: "autocompact-projects", title: "Projects" }, projectRows.concat([addRow])));

    return ui.col({ key: "autocompact-page", w: "full", gap: 16 }, children);
  }

  function memoVersion() {
    const projects = Array.from(projectEditors.keys())
      .sort()
      .map((directory) => `${directory}=${projectEditors.get(directory).Version()}`)
      .join("|");
    return `${version()}:${globalEditor.Version()}:${newProjectEditor.Version()}:${projects}`;
  }

  function render(view) {
    const payload = currentPayload();
    if (!started) {
      start();
    } else if (!payload && !requesting && !loadFailed) {
      loadMissing();
    }
    return view.Memo("autocompact-page", memoVersion(), () => pageNode());
  }

  function renderActions(view) {
    return view.Memo("autocompact-actions", memoVersion(), () =>
      ui.button({
        key: "autocompact-refresh",
        text: "Refresh",
        variant: "neutral",
        size: "small",
        loading: busy === "refresh",
        onPress: () => {
          void refresh();
        },
      })
    );
  }

  return {
    invalidate,
    render,
    renderActions,
    sync: syncFromState,
  };
}

module.exports = { create };
