import { existsSync } from "node:fs";
import { resolve } from "node:path";

export function withPlayerBuild(serve: string, outDir?: string): string {
  if (process.env.MEDLEYPLAY_E2E_PREBUILT_CLIENT === "1") {
    const index = resolve(
      import.meta.dirname,
      "..",
      outDir ?? "../src/medleyplay/web/client",
      "index.html",
    );
    if (!existsSync(index)) throw new Error(`Missing built web player: ${index}`);
    return serve;
  }
  const build = outDir === undefined ? "npm run build" : `npm run build -- --outDir ${outDir}`;
  return `${build} && ${serve}`;
}
