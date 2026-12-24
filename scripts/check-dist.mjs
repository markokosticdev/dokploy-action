import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { build } from "esbuild";

const committed = await readFile("dist/index.js", "utf8");
const dir = await mkdtemp(join(tmpdir(), "dokploy-action-dist-"));
const outfile = join(dir, "index.js");

try {
  await build({
    entryPoints: ["src/index.ts"],
    bundle: true,
    platform: "node",
    target: "node24",
    format: "cjs",
    outfile,
    legalComments: "none",
    logLevel: "silent",
  });
  const rebuilt = await readFile(outfile, "utf8");
  if (rebuilt !== committed) {
    console.error("Committed dist/index.js does not match a fresh build. Run npm run build and commit dist/.");
    process.exit(1);
  }
  console.log("dist/index.js matches a fresh build.");
} finally {
  await rm(dir, { recursive: true, force: true });
}
