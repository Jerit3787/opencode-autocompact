"use strict";

// Pure composer pill view builder. The window half passes the session's
// current usage and the settings payload returned by the autocompact RPC.

// The Psychoscript sandbox has no `Intl`, so compact counts are formatted
// directly in the same style as `Intl.NumberFormat("en-US", { notation: "compact" })`.
function format(value) {
  if (!Number.isFinite(value)) return "0";
  const negative = value < 0;
  let scaled = Math.abs(value);
  if (scaled < 1000) {
    const rounded = Math.round(scaled);
    return `${negative && rounded !== 0 ? "-" : ""}${rounded}`;
  }

  const units = [
    { size: 1_000_000_000_000, suffix: "t" },
    { size: 1_000_000_000, suffix: "b" },
    { size: 1_000_000, suffix: "m" },
    { size: 1_000, suffix: "k" },
  ];
  let unitIndex = units.length - 1;
  for (let index = 0; index < units.length; index += 1) {
    if (scaled >= units[index].size) {
      unitIndex = index;
      break;
    }
  }

  let rounded = Math.round(scaled / units[unitIndex].size);
  if (rounded >= 1000 && unitIndex > 0) {
    unitIndex -= 1;
    rounded = Math.round(scaled / units[unitIndex].size);
  }
  return `${negative && rounded !== 0 ? "-" : ""}${rounded}${units[unitIndex].suffix}`;
}

function sourceLabel(source) {
  switch (source) {
    case "chat":
      return "Chat";
    case "project":
      return "Project";
    case "global":
      return "Global";
    case "config":
      return "Config";
    default:
      return String(source ?? "");
  }
}

function positive(value) {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;
}

/** Sums the session usage buckets reported by `Sessions.Get`. */
function usageTokens(usage) {
  if (!usage || typeof usage !== "object") return 0;
  return (
    positive(usage.input) +
    positive(usage.output) +
    positive(usage.reasoning) +
    positive(usage.cacheRead) +
    positive(usage.cacheWrite)
  );
}

/**
 * @param {any} input
 * @returns {ComposerPillView | undefined}
 */
function autocompactPillView(input) {
  try {
    const payload = input && input.payload;
    // The fallback threshold is not the user's value; hide rather than lie.
    if (!payload || payload.degraded) return undefined;

    const tokens =
      typeof input.tokens === "number" ? input.tokens : usageTokens(input.session && input.session.usage);
    const override =
      input.override !== undefined
        ? input.override
        : typeof payload.session === "number"
          ? payload.session
          : null;
    const effective = override ?? payload.effective;
    if (!(effective > 0) || !(tokens > 0)) return undefined;

    const percent = (tokens / effective) * 100;
    const source = override !== null ? "Chat" : sourceLabel(payload.source);
    /** @type {"danger" | "warning" | undefined} */
    const tone = percent >= 90 ? "danger" : percent >= 80 ? "warning" : undefined;
    /** @type {Array<{ id: string, label: string, detail?: string, run?: () => void }>} */
    const rows = [
      { id: "source", label: "Source", detail: source },
      { id: "global", label: "Global", detail: format(payload.global) },
      {
        id: "project",
        label: "Project",
        detail: payload.project === null || payload.project === undefined ? "Inherit" : format(payload.project),
      },
    ];

    if (override !== null && typeof input.onReset === "function") {
      rows.push({ id: "reset", label: "Reset chat override", run: input.onReset });
    }

    return {
      label: `${format(tokens)} / ${format(effective)}`,
      tone,
      title: `Autocompact: ${format(tokens)} of ${format(effective)} tokens (${source})`,
      rows,
    };
  } catch {
    return undefined;
  }
}

module.exports = {
  autocompactPillView,
  format,
  sourceLabel,
  usageTokens,
};
