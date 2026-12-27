/**
 * The page for a phone in the street, built on its own. It goes out through a
 * public address, so nothing of the rest of the app may come along: not its
 * pages, and above all none of the keys in its .env.
 */
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import path from "path";

export default defineConfig({
  // A folder without any .env, and a prefix that no variable on this computer has.
  envDir: path.resolve(__dirname, "src/traveller/ar"),
  envPrefix: "STREET_PAGE_PUBLIC_",
  publicDir: false,
  resolve: { alias: { "@rundown/traveller": path.resolve(__dirname, "../../services/rungent-ai/src/traveller/index.ts") } },
  plugins: [react()],
  build: { outDir: "dist-street", emptyOutDir: true, chunkSizeWarningLimit: 1500, rollupOptions: { input: path.resolve(__dirname, "street.html") } },
});
