import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { parse, parseAllDocuments } from "yaml";
import { describe, expect, it } from "vitest";
import { ALIAS_ACTIONS, OPERATIONS } from "../../src/operations/names.js";

const REPO_ROOT = join(import.meta.dirname, "../..");
const SKIP_DIRS = new Set(["node_modules", "dist", "dist-types", "coverage", ".git"]);

const TOP_LEVEL_KEYS = new Set(["name", "author", "description", "branding", "inputs", "outputs", "runs"]);
const NODE_RUNS_KEYS = new Set(["using", "main", "pre", "pre-if", "post", "post-if"]);
const INPUT_KEYS = new Set(["description", "required", "default", "deprecationMessage"]);
const OUTPUT_KEYS = new Set(["description"]);
const BRANDING_KEYS = new Set(["icon", "color"]);
const BRANDING_COLORS = new Set(["white", "black", "yellow", "blue", "green", "orange", "red", "purple", "gray-dark"]);
const INPUT_ID = /^[A-Za-z_][A-Za-z0-9_-]*$/;

const ACTION_MANIFESTS = [
  "action.yml",
  "compose/deploy/action.yml",
  "compose/ensure/action.yml",
  "compose/destroy/action.yml",
  "compose/cleanup-expired/action.yml",
  "application/deploy/action.yml",
  "domain/ensure/action.yml",
  "preview/cleanup/action.yml",
] as const;

const SUB_ACTIONS = [
  {
    manifest: "compose/deploy/action.yml",
    entrypoint: "compose/deploy/index.js",
    dokployAction: "compose-deploy",
    operation: "compose-deploy",
  },
  {
    manifest: "compose/ensure/action.yml",
    entrypoint: "compose/ensure/index.js",
    dokployAction: "compose-ensure",
    operation: "compose-ensure",
  },
  {
    manifest: "compose/destroy/action.yml",
    entrypoint: "compose/destroy/index.js",
    dokployAction: "compose-destroy",
    operation: "compose-destroy",
  },
  {
    manifest: "compose/cleanup-expired/action.yml",
    entrypoint: "compose/cleanup-expired/index.js",
    dokployAction: "ephemeral-cleanup",
    operation: "ephemeral-cleanup",
  },
  {
    manifest: "application/deploy/action.yml",
    entrypoint: "application/deploy/index.js",
    dokployAction: "application-deploy",
    operation: "application-deploy",
  },
  {
    manifest: "domain/ensure/action.yml",
    entrypoint: "domain/ensure/index.js",
    dokployAction: "domain-ensure",
    operation: "domain-ensure",
  },
  {
    manifest: "preview/cleanup/action.yml",
    entrypoint: "preview/cleanup/index.js",
    dokployAction: "ephemeral-cleanup",
    operation: "ephemeral-cleanup",
  },
] as const;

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

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function unknownKeys(value: Record<string, unknown>, allowed: Set<string>): string[] {
  return Object.keys(value).filter((key) => !allowed.has(key));
}

function loadManifest(relPath: string): Record<string, unknown> {
  const source = readFileSync(join(REPO_ROOT, relPath), "utf8");
  const parsed: unknown = parse(source, { strict: true, prettyErrors: true });
  if (!isRecord(parsed)) {
    throw new Error(`${relPath}: expected a mapping document`);
  }
  return parsed;
}

function validateNode24Manifest(relPath: string, manifest: Record<string, unknown>): string[] {
  const errors: string[] = [];
  const extraTop = unknownKeys(manifest, TOP_LEVEL_KEYS);
  if (extraTop.length > 0) {
    errors.push(`${relPath}: unknown top-level keys: ${extraTop.join(", ")}`);
  }
  for (const required of ["name", "description", "runs"] as const) {
    if (typeof manifest[required] !== "string" && required !== "runs") {
      errors.push(`${relPath}: ${required} must be a string`);
    }
  }
  if (typeof manifest.name !== "string" || manifest.name.trim() === "") {
    errors.push(`${relPath}: name is required`);
  }
  if (typeof manifest.description !== "string" || manifest.description.trim() === "") {
    errors.push(`${relPath}: description is required`);
  }
  if (manifest.author !== undefined && typeof manifest.author !== "string") {
    errors.push(`${relPath}: author must be a string`);
  }

  if (manifest.branding !== undefined) {
    if (!isRecord(manifest.branding)) {
      errors.push(`${relPath}: branding must be a mapping`);
    } else {
      const extraBranding = unknownKeys(manifest.branding, BRANDING_KEYS);
      if (extraBranding.length > 0) {
        errors.push(`${relPath}: unknown branding keys: ${extraBranding.join(", ")}`);
      }
      if (typeof manifest.branding.icon !== "string" || manifest.branding.icon.trim() === "") {
        errors.push(`${relPath}: branding.icon is required`);
      }
      if (typeof manifest.branding.color !== "string" || !BRANDING_COLORS.has(manifest.branding.color)) {
        errors.push(`${relPath}: branding.color must be a supported Marketplace color`);
      }
    }
  }

  if (manifest.inputs !== undefined) {
    if (!isRecord(manifest.inputs)) {
      errors.push(`${relPath}: inputs must be a mapping`);
    } else {
      for (const [inputId, input] of Object.entries(manifest.inputs)) {
        if (!INPUT_ID.test(inputId)) {
          errors.push(`${relPath}: invalid input id ${inputId}`);
        }
        if (!isRecord(input)) {
          errors.push(`${relPath}: inputs.${inputId} must be a mapping`);
          continue;
        }
        const extraInput = unknownKeys(input, INPUT_KEYS);
        if (extraInput.length > 0) {
          errors.push(`${relPath}: inputs.${inputId} has unknown keys: ${extraInput.join(", ")}`);
        }
        if (typeof input.description !== "string" || input.description.trim() === "") {
          errors.push(`${relPath}: inputs.${inputId}.description is required`);
        }
        if (input.required !== undefined && typeof input.required !== "boolean") {
          errors.push(`${relPath}: inputs.${inputId}.required must be a boolean`);
        }
        if (
          input.default !== undefined &&
          typeof input.default !== "string" &&
          typeof input.default !== "number" &&
          typeof input.default !== "boolean"
        ) {
          errors.push(`${relPath}: inputs.${inputId}.default must be a scalar`);
        }
        if (input.deprecationMessage !== undefined && typeof input.deprecationMessage !== "string") {
          errors.push(`${relPath}: inputs.${inputId}.deprecationMessage must be a string`);
        }
      }
    }
  }

  if (manifest.outputs !== undefined) {
    if (!isRecord(manifest.outputs)) {
      errors.push(`${relPath}: outputs must be a mapping`);
    } else {
      for (const [outputId, output] of Object.entries(manifest.outputs)) {
        if (!INPUT_ID.test(outputId)) {
          errors.push(`${relPath}: invalid output id ${outputId}`);
        }
        if (!isRecord(output)) {
          errors.push(`${relPath}: outputs.${outputId} must be a mapping`);
          continue;
        }
        const extraOutput = unknownKeys(output, OUTPUT_KEYS);
        if (extraOutput.length > 0) {
          errors.push(`${relPath}: outputs.${outputId} has unknown keys: ${extraOutput.join(", ")}`);
        }
        if (typeof output.description !== "string" || output.description.trim() === "") {
          errors.push(`${relPath}: outputs.${outputId}.description is required`);
        }
      }
    }
  }

  if (!isRecord(manifest.runs)) {
    errors.push(`${relPath}: runs must be a mapping`);
    return errors;
  }
  const extraRuns = unknownKeys(manifest.runs, NODE_RUNS_KEYS);
  if (extraRuns.length > 0) {
    errors.push(`${relPath}: unknown or disallowed runs keys for node24: ${extraRuns.join(", ")}`);
  }
  if ("env" in manifest.runs) {
    errors.push(`${relPath}: runs.env is only valid for using: docker`);
  }
  if (manifest.runs.using !== "node24") {
    errors.push(`${relPath}: runs.using must be node24`);
  }
  if (typeof manifest.runs.main !== "string" || manifest.runs.main.trim() === "") {
    errors.push(`${relPath}: runs.main is required`);
  } else {
    const mainPath = resolve(dirname(join(REPO_ROOT, relPath)), manifest.runs.main);
    if (!existsSync(mainPath)) {
      errors.push(`${relPath}: runs.main ${manifest.runs.main} does not resolve to an existing file`);
    }
  }
  for (const optionalPathKey of ["pre", "post"] as const) {
    const value = manifest.runs[optionalPathKey];
    if (value === undefined) {
      continue;
    }
    if (typeof value !== "string" || value.trim() === "") {
      errors.push(`${relPath}: runs.${optionalPathKey} must be a file path`);
      continue;
    }
    const filePath = resolve(dirname(join(REPO_ROOT, relPath)), value);
    if (!existsSync(filePath)) {
      errors.push(`${relPath}: runs.${optionalPathKey} ${value} does not resolve to an existing file`);
    }
  }
  for (const optionalCondKey of ["pre-if", "post-if"] as const) {
    const value = manifest.runs[optionalCondKey];
    if (value !== undefined && typeof value !== "string") {
      errors.push(`${relPath}: runs.${optionalCondKey} must be a string`);
    }
  }
  return errors;
}

function cleanActionEnv(): NodeJS.ProcessEnv {
  return Object.fromEntries(
    Object.entries(process.env).filter(
      ([key]) => key !== "DOKPLOY_ACTION" && key !== "GITHUB_ACTION_PATH" && !key.startsWith("INPUT_"),
    ),
  );
}

function runEntrypoint(relPath: string, extraEnv: NodeJS.ProcessEnv = {}): { status: number | null; output: string } {
  const result = spawnSync(process.execPath, [join(REPO_ROOT, relPath)], {
    cwd: REPO_ROOT,
    env: { ...cleanActionEnv(), ...extraEnv },
    encoding: "utf8",
  });
  return {
    status: result.status,
    output: `${result.stdout}${result.stderr}`,
  };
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

describe("GitHub Actions node24 metadata", () => {
  it("finds exactly the eight committed action.yml manifests", () => {
    const manifests = yamlFiles(REPO_ROOT)
      .map((file) => relative(REPO_ROOT, file))
      .filter((file) => file === "action.yml" || file.endsWith("/action.yml"));
    expect(manifests).toEqual([...ACTION_MANIFESTS].sort());
  });

  it("validates every action.yml against the strict node24 metadata schema", () => {
    const failures = ACTION_MANIFESTS.flatMap((relPath) => validateNode24Manifest(relPath, loadManifest(relPath)));
    expect(failures, failures.join("\n")).toEqual([]);
  });

  it("rejects runs.env and other unknown keys on a node24 manifest", () => {
    const valid = loadManifest("action.yml");
    expect(validateNode24Manifest("action.yml", valid)).toEqual([]);

    const withEnv = structuredClone(valid);
    if (!isRecord(withEnv.runs)) {
      throw new Error("expected runs mapping");
    }
    withEnv.runs.env = { DOKPLOY_ACTION: "compose-deploy" };
    expect(validateNode24Manifest("action.yml", withEnv).join("\n")).toMatch(/runs\.env|disallowed runs keys/);

    const withUnknownTop = structuredClone(valid);
    withUnknownTop.unexpected = true;
    expect(validateNode24Manifest("action.yml", withUnknownTop).join("\n")).toMatch(/unknown top-level keys/);

    const withUnknownInput = structuredClone(valid);
    if (!isRecord(withUnknownInput.inputs) || !isRecord(withUnknownInput.inputs.action)) {
      throw new Error("expected action input");
    }
    withUnknownInput.inputs.action.unexpected = "nope";
    expect(validateNode24Manifest("action.yml", withUnknownInput).join("\n")).toMatch(/unknown keys/);

    const withUnknownOutput = structuredClone(valid);
    if (!isRecord(withUnknownOutput.outputs) || !isRecord(withUnknownOutput.outputs.status)) {
      throw new Error("expected status output");
    }
    withUnknownOutput.outputs.status.value = "${{ steps.x.outputs.status }}";
    expect(validateNode24Manifest("action.yml", withUnknownOutput).join("\n")).toMatch(/unknown keys/);

    const withDockerRuns = structuredClone(valid);
    if (!isRecord(withDockerRuns.runs)) {
      throw new Error("expected runs mapping");
    }
    withDockerRuns.runs.args = ["--help"];
    withDockerRuns.runs.image = "Dockerfile";
    withDockerRuns.runs.steps = [];
    expect(validateNode24Manifest("action.yml", withDockerRuns).join("\n")).toMatch(/args|image|steps/);
  });

  it("points the root action at dist/index.js and each sub-action at its local entrypoint", () => {
    const root = loadManifest("action.yml");
    expect(isRecord(root.runs) && root.runs.main).toBe("dist/index.js");
    expect(existsSync(join(REPO_ROOT, "dist/index.js"))).toBe(true);
    expect(readFileSync(join(REPO_ROOT, "dist/package.json"), "utf8")).toBe('{\n  "type": "commonjs"\n}\n');

    for (const subAction of SUB_ACTIONS) {
      const manifest = loadManifest(subAction.manifest);
      expect(isRecord(manifest.runs) && manifest.runs.main).toBe("index.js");
      expect(existsSync(join(REPO_ROOT, subAction.entrypoint))).toBe(true);
      expect(isRecord(manifest.runs) && "env" in manifest.runs).toBe(false);
    }
  });

  it("keeps sub-action action defaults aligned with the operation each alias runs", () => {
    const root = loadManifest("action.yml");
    expect(isRecord(root.inputs) && isRecord(root.inputs.action) && root.inputs.action.default).toBeUndefined();

    for (const subAction of SUB_ACTIONS) {
      const manifest = loadManifest(subAction.manifest);
      expect(isRecord(manifest.inputs) && isRecord(manifest.inputs.action)).toBe(true);
      if (!isRecord(manifest.inputs) || !isRecord(manifest.inputs.action)) {
        continue;
      }
      expect(manifest.inputs.action.default).toBe(subAction.operation);
      expect(OPERATIONS).toContain(subAction.operation);
      const source = readFileSync(join(REPO_ROOT, subAction.entrypoint), "utf8");
      expect(source).toContain(
        `process.env.DOKPLOY_ACTION = process.env.DOKPLOY_ACTION || "${subAction.dokployAction}"`,
      );
      expect(ALIAS_ACTIONS[subAction.dokployAction] ?? subAction.dokployAction).toBe(subAction.operation);
    }
  });
});

describe("sub-action entrypoints", () => {
  it("requires action on the root bundle when no alias env is set", () => {
    const result = runEntrypoint("dist/index.js");
    expect(result.status).not.toBe(0);
    expect(result.output).toContain("Input required and not supplied: action");
  });

  it("resolves each sub-action to the expected operation without an explicit action input", () => {
    for (const subAction of SUB_ACTIONS) {
      const result = runEntrypoint(subAction.entrypoint);
      expect(result.status, `${subAction.entrypoint}: ${result.output}`).not.toBe(0);
      expect(result.output, subAction.entrypoint).not.toContain("Input required and not supplied: action");
      expect(result.output, subAction.entrypoint).not.toContain("Unknown action:");
      expect(result.output, subAction.entrypoint).toContain("Input required and not supplied: dokploy-url");
    }
  });

  it("lets an explicit action input override a sub-action default alias", () => {
    const result = runEntrypoint("compose/deploy/index.js", { INPUT_ACTION: "resolve" });
    expect(result.status).not.toBe(0);
    expect(result.output).not.toContain("Input required and not supplied: action");
    expect(result.output).not.toContain("Unknown action:");
    expect(result.output).toContain("Input required and not supplied: dokploy-url");
  });
});
