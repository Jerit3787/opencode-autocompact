"use strict";

// Settings cache and RPC wrappers shared by the composer pill and the settings
// page. The server's RPC payload is cached per (directory, sessionID) key and
// saves invalidate any in-flight load that started before them.

function settingsKey(directory, sessionID) {
  return `${directory ?? ""}\n${sessionID ?? ""}`;
}

/** @type {Record<string, any>} */
const settingsState = {};

/** @type {Map<string, Promise<any>>} */
const inFlight = new Map();
/** @type {Map<string, number>} */
const versions = new Map();
/** @type {Map<string, number>} */
const loadedAt = new Map();
/** @type {Set<(detail: { kind: string } & Record<string, any>) => void>} */
const listeners = new Set();
let epoch = 0;

function versionOf(key) {
  return versions.get(key) ?? 0;
}

function bump(key) {
  versions.set(key, versionOf(key) + 1);
  inFlight.delete(key);
  // A save/clear for one key can merge into another key (a project save into
  // the page payload), so invalidate every in-flight load.
  epoch += 1;
}

function notify(detail) {
  for (const listener of Array.from(listeners)) {
    try {
      listener(detail);
    } catch (error) {
      console.warn("[autocompact] settings listener failed:", error);
    }
  }
}

function remember(key, payload) {
  settingsState[key] = payload;
  loadedAt.set(key, Date.now());

  // A project save is keyed by its directory, while the Settings page reads
  // the directory-less key. Merge the shared fields so an Add/Save updates the
  // list even if the `changed` event is missed.
  const pageKey = settingsKey(undefined, undefined);
  if (key !== pageKey) {
    // The merge target must not be overwritten by a page load that started
    // before this save/load.
    bump(pageKey);
    if (settingsState[pageKey]) {
      settingsState[pageKey] = {
        ...settingsState[pageKey],
        global: payload.global,
        projects: payload.projects,
        settingsPath: payload.settingsPath,
        degraded: payload.degraded,
        backupPath: payload.backupPath,
      };
    }
  }

  notify({ kind: "remember", key, payload });
  return payload;
}

function serverOf(ctx) {
  if (!ctx) throw new Error("Autocompact: missing plugin context");
  if (typeof ctx.GetService === "function") {
    const server = ctx.GetService("Server");
    if (server) return server;
  }
  if (ctx.Server) return ctx.Server;
  throw new Error("Autocompact: Server service is unavailable");
}

/** Calls an autocompact server RPC method and unwraps its output payload. */
async function callRpc(ctx, method, input) {
  const server = serverOf(ctx);
  const res = await server.RpcAsync("autocompact", method, input);
  if (!res || !res.ok) {
    const candidates = [res?.json?.message, res?.json?.error?.message, res?.text, res?.error];
    let message = "RPC failed";
    for (const candidate of candidates) {
      if (typeof candidate === "string" && candidate.length > 0) {
        message = candidate;
        break;
      }
    }
    throw new Error(message);
  }
  const json = res.json;
  const output =
    json && typeof json === "object"
      ? (json.output ?? (json.data && typeof json.data === "object" ? json.data.output : undefined))
      : undefined;
  if (output === undefined) throw new Error("Autocompact RPC returned no output");
  return output;
}

async function loadSettings(ctx, input, force = false) {
  const key = settingsKey(input.directory, input.sessionID);
  if (force) bump(key);

  const pending = inFlight.get(key);
  if (pending) return pending;

  const capturedEpoch = epoch;
  const capturedVersion = versionOf(key);
  let request;

  request = callRpc(ctx, "get", input)
    .then((payload) => {
      if (capturedEpoch !== epoch || capturedVersion !== versionOf(key)) return payload;
      return remember(key, payload);
    })
    .finally(() => {
      if (inFlight.get(key) === request) inFlight.delete(key);
    });

  inFlight.set(key, request);
  return request;
}

/** Refetch at most once per interval; used by the pill on every render. */
async function ensureSettings(ctx, input, maxAgeMs = 2_000) {
  const key = settingsKey(input.directory, input.sessionID);
  const cached = settingsState[key];
  if (cached && Date.now() - (loadedAt.get(key) ?? 0) < maxAgeMs) return cached;

  const pending = inFlight.get(key);
  if (pending) return pending;
  return loadSettings(ctx, input);
}

async function saveGlobal(ctx, directory, sessionID, threshold) {
  const key = settingsKey(directory, sessionID);
  const payload = await callRpc(ctx, "setGlobal", { directory, sessionID, threshold });
  bump(key);
  return remember(key, payload);
}

async function saveProject(ctx, directory, sessionID, threshold) {
  const key = settingsKey(directory, sessionID);
  const payload = await callRpc(ctx, "setProject", { directory, sessionID, threshold });
  bump(key);
  const result = remember(key, payload);

  const pageKey = settingsKey(undefined, undefined);
  if (key !== pageKey && !settingsState[pageKey]) {
    void loadSettings(ctx, {}).catch(() => {});
  }
  return result;
}

async function clearSession(ctx, directory, sessionID) {
  const key = settingsKey(directory, sessionID);
  const payload = await callRpc(ctx, "setSession", {
    directory,
    sessionID,
    threshold: null,
  });
  bump(key);
  const result = remember(key, payload);

  const pageKey = settingsKey(undefined, undefined);
  if (key !== pageKey && !settingsState[pageKey]) {
    void loadSettings(ctx, {}).catch(() => {});
  }
  return result;
}

const refreshSettings = (ctx, input) => loadSettings(ctx, input, true);

function resetCache() {
  epoch += 1;
  inFlight.clear();
  versions.clear();
  loadedAt.clear();
  for (const key of Object.keys(settingsState)) delete settingsState[key];
}

function unwrapEventData(event) {
  const payload = event && event.data;
  if (
    payload !== null &&
    typeof payload === "object" &&
    payload.sessionID == null &&
    payload.data !== undefined &&
    payload.data !== null &&
    typeof payload.data === "object"
  ) {
    return payload.data;
  }
  return payload;
}

/** Subscribes to `rpc.autocompact.changed` and clears the cache on every change. */
function subscribeSettings(ctx) {
  try {
    const server = serverOf(ctx);
    if (!server || typeof server.OnEvent !== "function") return () => {};
    const signal = server.OnEvent("rpc.autocompact.changed");
    if (!signal || typeof signal.Connect !== "function") return () => {};
    const connection = signal.Connect((event) => {
      const data = unwrapEventData(event);
      const detail =
        data && typeof data === "object"
          ? {
              kind: "invalidate",
              directory: typeof data.directory === "string" ? data.directory : undefined,
              sessionID: typeof data.sessionID === "string" ? data.sessionID : undefined,
            }
          : { kind: "invalidate" };
      resetCache();
      notify(detail);
    });
    return () => {
      try {
        if (connection && typeof connection.Disconnect === "function") connection.Disconnect();
      } catch {
        // The host may already have disconnected it.
      }
    };
  } catch {
    return () => {};
  }
}

/** Listens for cache updates and invalidations made through this module. */
function observeSettings(listener) {
  if (typeof listener !== "function") return () => {};
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Test helper: clears module state, cached data, and listeners. */
function resetSettingsState() {
  resetCache();
  listeners.clear();
}

module.exports = {
  callRpc,
  clearSession,
  ensureSettings,
  loadSettings,
  observeSettings,
  refreshSettings,
  resetSettingsState,
  saveGlobal,
  saveProject,
  settingsKey,
  settingsState,
  subscribeSettings,
};
