import { createRequire } from "node:module";

process.env.DOKPLOY_ACTION = process.env.DOKPLOY_ACTION || "compose-ensure";
createRequire(import.meta.url)("../../dist/index.js");
