import { describe, expect, it } from "vitest"
import tokens from "../gui/tokens.js"

describe("tokens", () => {
  it("parses command token counts like the server", () => {
    expect(tokens.parseCommandTokenCount("500k")).toBe(500_000)
    expect(tokens.parseCommandTokenCount("1M")).toBe(1_000_000)
    expect(tokens.parseCommandTokenCount("500000")).toBe(500_000)
    expect(tokens.parseCommandTokenCount("300")).toBe(300_000)
    expect(tokens.parseCommandTokenCount("90")).toBe(90)
    expect(tokens.parseCommandTokenCount("nope")).toBeUndefined()
  })

  it("enforces the minimum threshold", () => {
    expect(tokens.MIN_THRESHOLD).toBe(100_000)
    expect(tokens.parseThreshold("100k")).toBe(100_000)
    expect(tokens.parseThreshold("99k")).toBeUndefined()
    expect(tokens.parseThreshold("50")).toBeUndefined()
    expect(tokens.invalidThresholdMessage()).toBe("Enter at least 100,000 tokens, for example 500k.")
  })

  it("formats and names project rows", () => {
    expect(tokens.compact(500_000)).toBe("500k")
    expect(tokens.compact(650_000)).toBe("650k")
    expect(tokens.compact(123_456)).toBe("123456")
    expect(tokens.formatTokens(100_000)).toBe("100,000")
    expect(tokens.projectName("/Users/you/project")).toBe("project")
    expect(tokens.projectName("/")).toBe("/")
  })

  it("reads error messages", () => {
    expect(tokens.messageOf(new Error("boom"))).toBe("boom")
    expect(tokens.messageOf({ message: "object" })).toBe("object")
    expect(tokens.messageOf("plain")).toBe("plain")
  })
})
