import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: { alias: { "@": fileURLToPath(new URL(".", import.meta.url)) } },
  // Next's tsconfig keeps JSX as-is; tests need it compiled.
  oxc: { jsx: { runtime: "automatic", importSource: "react" } },
  test: { include: ["tests/**/*.test.ts", "tests/**/*.test.tsx"] },
});
