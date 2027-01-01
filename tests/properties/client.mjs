// Reuse the same TypeScript module graph as the UI (including extensionless imports).
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const vite = await createServer({
  root: fileURLToPath(new URL("../../", import.meta.url)),
  configFile: false, envFile: false,
  server: { middlewareMode: true, hmr: false, ws: false, watch: null },
  optimizeDeps: { noDiscovery: true, entries: [] },
});
export const closeClient = () => vite.close();
export const ui = file => vite.ssrLoadModule("/src/app/utils/" + file + ".ts");
export const component = file => vite.ssrLoadModule("/src/app/components/" + file + ".tsx");
