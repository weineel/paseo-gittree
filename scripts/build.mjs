import { build } from "esbuild";
import { mkdir, rm } from "node:fs/promises";

// Verification bundles. Paseo compiles the shipped TypeScript entries itself.
await rm("dist", { recursive: true, force: true });
await mkdir("dist", { recursive: true });
for (const side of ["client", "server"]) {
  await build({ entryPoints: [side === "client" ? "index.client.tsx" : "index.server.ts"], outfile: `dist/${side}.js`, bundle: true, platform: side === "client" ? "neutral" : "node", format: "esm", target: "es2023", external: ["@getpaseo/*", "react", "react/jsx-runtime", "react-native", "zod", "@tanstack/react-query"], logLevel: "info" });
}
