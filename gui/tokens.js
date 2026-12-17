"use strict";

// Pure parsing/formatting helpers shared by the GUI modules. Kept in plain
// CommonJS so the plugin runs in the host sandbox without the TypeScript
// server modules.

const MIN_THRESHOLD = 100_000;
const TOKEN_PATTERN = /^(\d+(?:\.\d+)?)\s*([km])?$/i;

/** Accepts `500k`, `1M`, `500000`, or a bare `300` (meaning 300,000). */
function parseCommandTokenCount(value) {
  if (typeof value !== "string") return undefined;
  const match = TOKEN_PATTERN.exec(value.trim());
  if (!match) return undefined;

  let amount = Number(match[1]);
  const unit = match[2] ? match[2].toLowerCase() : undefined;
  if (!unit && Number.isInteger(amount) && amount >= 100 && amount <= 1000) {
    amount *= 1_000;
  }
  const scale = unit === "m" ? 1_000_000 : unit === "k" ? 1_000 : 1;
  const tokens = Math.floor(amount * scale);
  return tokens > 0 ? tokens : undefined;
}

/** Parses a settings input and enforces the minimum threshold. */
function parseThreshold(value) {
  const tokens = parseCommandTokenCount(value);
  if (tokens === undefined || tokens < MIN_THRESHOLD) return undefined;
  return tokens;
}

function formatTokens(value) {
  const rounded = Math.max(0, Math.round(Number.isFinite(value) ? value : 0));
  const digits = String(rounded);
  let out = "";
  for (let index = 0; index < digits.length; index += 1) {
    if (index > 0 && (digits.length - index) % 3 === 0) out += ",";
    out += digits.charAt(index);
  }
  return out;
}

/** The compact form shown in settings inputs (`500000` -> `500k`). */
function compact(value) {
  return value % 1_000 === 0 ? `${value / 1_000}k` : String(value);
}

function projectName(directory) {
  return String(directory).split("/").filter(Boolean).pop() ?? String(directory);
}

function messageOf(cause) {
  if (cause instanceof Error) return cause.message;
  if (cause && typeof cause === "object" && "message" in cause) {
    const message = cause.message;
    if (typeof message === "string") return message;
  }
  return String(cause);
}

function invalidThresholdMessage() {
  return `Enter at least ${formatTokens(MIN_THRESHOLD)} tokens, for example 500k.`;
}

module.exports = {
  MIN_THRESHOLD,
  compact,
  formatTokens,
  invalidThresholdMessage,
  messageOf,
  parseCommandTokenCount,
  parseThreshold,
  projectName,
};
