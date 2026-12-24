import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { parseAllDocuments } from "yaml";
import { describe, expect, it } from "vitest";

const REPO_ROOT = join(import.meta.dirname, "../..");
const SKIP_DIRS = new Set(["node_modules", "dist", "dist-types", "coverage", ".git"]);

function yamlFiles(dir: string): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) {
        found.push(...yamlFiles(path));
      }
      continue;
    }
    if (entry.isFile() && (entry.name.endsWith(".yml") || entry.name.endsWith(".yaml"))) {
      found.push(path);
    }
  }
  return found.sort();
}

describe("repository YAML", () => {
  it("parses every .yml and .yaml file with a strict YAML parser", () => {
    const files = yamlFiles(REPO_ROOT);
    expect(files.length).toBeGreaterThan(0);

    const failures: string[] = [];
    for (const file of files) {
      const rel = relative(REPO_ROOT, file);
      const source = readFileSync(file, "utf8");
      const docs = parseAllDocuments(source, { strict: true, prettyErrors: true });
      if (docs.length === 0) {
        failures.push(`${rel}: empty YAML stream`);
        continue;
      }
      for (const doc of docs) {
        for (const error of doc.errors) {
          failures.push(`${rel}: ${error.message}`);
        }
      }
    }

    expect(failures, failures.join("\n")).toEqual([]);
  });
});
