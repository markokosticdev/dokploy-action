import { createRequire } from "node:module";

process.env.DOKPLOY_ACTION = process.env.DOKPLOY_ACTION || "compose-deploy";
createRequire(import.meta.url)("../../dist/index.js");
