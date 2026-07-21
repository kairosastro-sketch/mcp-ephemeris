import { defineConfig } from "tsup";

// Build de publication npm (@cosmosos/mcp-ephemeris).
// - Inline le moteur privé @astro-platform/* dans le bundle (noExternal),
//   pour que le package soit autonome et publiable publiquement.
// - Garde swisseph externe + optionnel (addon natif : build où c'est
//   possible, sinon fallback AstraCore au runtime).
// - Garde le SDK MCP, zod et luxon en dépendances déclarées (external).
// - Ajoute le shebang pour que `npx @cosmosos/mcp-ephemeris` soit exécutable.
export default defineConfig({
  entry: { index: "src/index.ts" },
  format: ["esm"],
  target: "node20",
  platform: "node",
  bundle: true,
  clean: true,
  dts: false,
  sourcemap: false,
  minify: false,
  splitting: false,
  shims: false,
  noExternal: [/@astro-platform\//],
  external: ["swisseph", "redis", "@modelcontextprotocol/sdk", "zod", "luxon"],
  // Shebang + vrai `require` (createRequire) : sans lui, le bundle ESM
  // remplace require par un shim esbuild qui jette « Dynamic require not
  // supported » → l'addon natif swisseph ne se charge jamais et on tombe
  // toujours en AstraCore. Avec createRequire, swisseph se charge quand il
  // est installé (précision sub-arcseconde).
  banner: {
    js: [
      "#!/usr/bin/env node",
      "import { createRequire as __createRequire } from 'module';",
      "const require = __createRequire(import.meta.url);",
    ].join("\n"),
  },
});
