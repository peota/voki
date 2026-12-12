import { defineConfig } from "vitest/config";

// Separate from vite.config.ts so unit tests don't load the React/Tailwind plugins.
export default defineConfig({
  test: {
    include: ["src/**/*.test.ts"],
    environment: "node",
    passWithNoTests: true,
  },
});
