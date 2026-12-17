import { defineConfig } from "vitest/config"

// Unit tests run on Node and cover the server modules plus the pure logic in
// the CommonJS GUI modules under `gui/`.
export default defineConfig({
  test: {
    environment: "node",
  },
})
