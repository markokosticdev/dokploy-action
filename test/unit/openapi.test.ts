import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const PROCEDURES = [
  "project.all",
  "project.one",
  "environment.byProjectId",
  "environment.one",
  "compose.search",
  "compose.one",
  "compose.create",
  "compose.update",
  "compose.saveEnvironment",
  "compose.deploy",
  "compose.redeploy",
  "compose.delete",
  "compose.loadServices",
  "compose.readLogs",
  "application.search",
  "application.one",
  "postgres.search",
  "libsql.one",
  "libsql.create",
  "deployment.allByCompose",
  "deployment.all",
  "deployment.readLogs",
  "docker.getStackContainersByAppName",
  "docker.getServiceContainersByAppName",
  "docker.getContainersByAppNameMatch",
  "docker.getConfig",
  "domain.byComposeId",
];

describe("OpenAPI contract", () => {
  it("pins every procedure used by the action client", () => {
    const snapshot = JSON.parse(readFileSync("openapi/dokploy-openapi.json", "utf8")) as {
      paths: Record<string, unknown>;
    };
    for (const procedure of PROCEDURES) {
      expect(snapshot.paths[`/${procedure}`], procedure).toBeDefined();
    }
    expect(snapshot.paths["/libsql.search"]).toBeUndefined();
  });
});
