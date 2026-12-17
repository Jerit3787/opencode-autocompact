"use strict";

const plugin = require("@opencode/plugin");
const pill = require("./pill");
const state = require("./state");
const settingsPage = require("./settings-page");

module.exports = plugin.defineWindow((ctx) => {
  const Sessions = ctx.GetService("Sessions");
  const changed = ctx.CreateSignal();

  function redraw() {
    changed.Fire();
  }

  let page = null;
  const unsubscribeState = state.observeSettings((detail) => {
    if (detail && detail.kind === "invalidate") {
      if (page) page.invalidate();
    } else if (page) {
      page.sync();
    }
    redraw();
  });
  const unsubscribeEvents = state.subscribeSettings(ctx);

  page = settingsPage.create(ctx, {
    version: () => changed.Version(),
    redraw,
  });
  // If settings were cached before this window half set up, sync the editors
  // before the first render.
  page.sync();

  // Session updates change usage tokens; routing changes which composer the
  // pill belongs to. Both re-evaluate the pill's `show`.
  Sessions.Changed.Connect(() => {
    redraw();
  });
  Sessions.RoutedChanged.Connect(() => {
    redraw();
  });

  ctx.Disposing.Connect(() => {
    unsubscribeState();
    unsubscribeEvents();
  });

  ctx.AddComposerPill({
    id: "autocompact",
    order: 0,
    show(props) {
      if (!props || typeof props.sessionId !== "string" || props.sessionId === "") return undefined;
      const session = Sessions.Get(props.sessionId);
      const directory = props.directory || (session && session.directory) || undefined;
      const sessionID = props.sessionId;
      const key = state.settingsKey(directory, sessionID);
      const payload = state.settingsState[key];

      if (!payload) {
        void state.ensureSettings(ctx, { directory, sessionID }).catch(() => {});
        return undefined;
      }

      // `Sessions.Changed` can update the chat override without an RPC event;
      // pick up a stale cached payload without blocking this render.
      void state.ensureSettings(ctx, { directory, sessionID }).catch(() => {});
      return pill.autocompactPillView({
        session,
        payload,
        onReset: () => {
          void state.clearSession(ctx, directory, sessionID).catch(() => {});
        },
      });
    },
  });

  ctx.AddSettingsPage({
    id: "autocompact",
    title: "Autocompact",
    description: "Choose when OpenCode summarizes context.",
    icon: "status",
    render: (view) => page.render(view),
    renderActions: (view) => page.renderActions(view),
  });
});
