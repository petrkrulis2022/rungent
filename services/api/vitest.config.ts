import { defineConfig } from "vitest/config";
import path from "path";

export default defineConfig({
  resolve: {
    alias: {
      "@rundown/shared": path.resolve(__dirname, "../../packages/shared/src/index.ts"),
      "@rundown/rungent-ai/simulator": path.resolve(
        __dirname,
        "../rungent-ai/src/simulator.ts"
      ),
    },
  },
});
