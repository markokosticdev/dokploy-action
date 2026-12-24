import * as core from "@actions/core";
import { z } from "zod";
import { ALIAS_ACTIONS, OPERATIONS, type OperationName } from "./operations/names.js";
import { DATABASE_TYPES, type DatabaseType } from "./types.js";
import { parseBoolean } from "./util/bool.js";
import { parseList } from "./util/list.js";
import type { MatchBy } from "./util/match.js";
import { parsePositiveInt } from "./util/time.js";

const operationSchema = z.enum(OPERATIONS);
const databaseTypeSchema = z.enum(DATABASE_TYPES);
const ENV_MERGE_MODES = ["replace", "merge", "merge-keep-existing-keys", "delete"] as const;
const MATCH_BY_VALUES = ["name", "app-name", "name-or-app-name"] as const;
export const DEFAULT_MATCH_SUFFIX_PATTERN = "-[A-Za-z0-9]{6}$";

export interface ActionInputs {
  action: OperationName;
  dokployUrl: string;
  apiKey: string;
  projectId?: string;
  projectName?: string;
  environmentId?: string;
  environmentName?: string;
  composeId?: string;
  composeName?: string;
  applicationId?: string;
  applicationName?: string;
  databaseId?: string;
  databaseName?: string;
  databaseType?: DatabaseType;
  domainId?: string;
  host?: string;
  serverId?: string;
  appName?: string;
  expectedAppName?: string;
  wait: boolean;
  waitTimeout: number;
  pollInterval: number;
  requestTimeout: number;
  retries: number;
  dryRun: boolean;
  protectedComposeIds: string[];
  protectedAppNames: string[];
  protectedApplicationIds: string[];
  confirmDestroy: boolean;
  summary: boolean;
  commentOnPr: boolean;
  commentMarker: string;
  githubToken?: string;
  outputJson: boolean;
  failOnError: boolean;
  allowInsecureHttp: boolean;
  verifySwarmRollout: boolean;
  rolloutVerification: "service" | "tasks";
  rolloutStableSeconds: number;
  expectedImage?: string;
  expectedImageServices?: string;
  swarmServices?: string;
  healthUrl?: string;
  healthTimeout: number;
  healthExpectedStatus: number;
  redeploy: boolean;
  freshVolumes: boolean;
  deleteVolumes: boolean;
  title?: string;
  description?: string;
  env?: string;
  envJson?: string;
  envMergeMode: (typeof ENV_MERGE_MODES)[number];
  envDeleteKeys: string[];
  createEnvFile?: boolean;
  composeFile?: string;
  composeType?: "docker-compose" | "stack";
  sourceType?: string;
  composePath?: string;
  command?: string;
  serviceName?: string;
  containerId?: string;
  containerNamePattern?: string;
  logFile?: string;
  tail: number;
  search?: string;
  payload?: string;
  procedure?: string;
  httpMethod?: "GET" | "POST";
  queryJson?: string;
  name?: string;
  targetEnvironmentId?: string;
  ttlHours: number;
  ephemeralPrefix: string;
  expiresAtKey: string;
  skipWithoutExpiry: boolean;
  matchBy: MatchBy;
  matchSuffixPattern: string;
  descriptionMatch?: string;
  downBeforeDelete: boolean;
  downCommand?: string;
  restoreCommand?: string;
  ignoreMissing: boolean;
  autoDeploy?: boolean;
  pullImages?: boolean;
  databaseNameValue?: string;
  databaseUser?: string;
  databasePassword?: string;
  databaseRootPassword?: string;
  dockerImage?: string;
  externalPort?: number;
  path?: string;
  port?: number;
  https?: boolean;
  certificateType?: "letsencrypt" | "none" | "custom";
  destinationId?: string;
  backupId?: string;
  volumeBackupId?: string;
  scheduleId?: string;
  rollbackId?: string;
  previewDeploymentId?: string;
  deploymentId?: string;
  mountId?: string;
  portId?: string;
  redirectId?: string;
  securityId?: string;
  registryId?: string;
  buildType?: string;
  dockerfile?: string;
  dockerContextPath?: string;
  dockerBuildStage?: string;
  githubId?: string;
  repository?: string;
  owner?: string;
  branch?: string;
  buildPath?: string;
  customGitUrl?: string;
  registryUrl?: string;
  dockerUsername?: string;
  dockerPassword?: string;
  buildArgs?: string;
  buildSecrets?: string;
  schedule?: string;
  prefix?: string;
  keepLatestCount?: number;
  backupDatabase?: string;
  cronExpression?: string;
  volumeName?: string;
  regex?: string;
  replacement?: string;
  permanent?: boolean;
  username?: string;
  password?: string;
  mountType?: string;
  mountPath?: string;
  publishedPort?: number;
  targetPort?: number;
  protocol?: string;
  publishMode?: string;
  scheduleType?: string;
  shellType?: "bash" | "sh";
  enabled?: boolean;
  isolatedDeployment?: boolean;
  extra: Record<string, string>;
}

function optional(name: string): string | undefined {
  const value = core.getInput(name).trim();
  return value === "" ? undefined : value;
}

function required(name: string): string {
  const value = optional(name);
  if (!value) {
    throw new Error(`Input required and not supplied: ${name}`);
  }
  return value;
}

function aliasFromActionPath(): string | undefined {
  const actionPath = process.env.GITHUB_ACTION_PATH?.replace(/\\/g, "/");
  if (!actionPath) {
    return undefined;
  }
  const mappings: Array<[string, string]> = [
    ["/compose/deploy", "compose-deploy"],
    ["/compose/ensure", "compose-ensure"],
    ["/compose/destroy", "compose-destroy"],
    ["/compose/cleanup-expired", "compose-cleanup-expired"],
    ["/application/deploy", "application-deploy"],
    ["/domain/ensure", "domain-ensure"],
    ["/preview/cleanup", "preview-cleanup"],
  ];
  for (const [suffix, alias] of mappings) {
    if (actionPath.endsWith(suffix)) {
      return alias;
    }
  }
  return undefined;
}

function resolveAction(): OperationName {
  const alias = process.env.DOKPLOY_ACTION?.trim() || aliasFromActionPath();
  const raw = optional("action") ?? (alias ? ALIAS_ACTIONS[alias] ?? alias : undefined);
  if (!raw) {
    throw new Error("Input required and not supplied: action");
  }
  const parsed = operationSchema.safeParse(raw);
  if (!parsed.success) {
    throw new Error(`Unknown action: ${raw}`);
  }
  return parsed.data;
}

export function readInputs(): ActionInputs {
  const action = resolveAction();
  const dokployUrl = required("dokploy-url").replace(/\/+$/, "");
  const apiKey = required("api-key");
  const databaseTypeRaw = optional("database-type");
  const envMergeModeRaw = optional("env-merge-mode") ?? "merge";
  if (!ENV_MERGE_MODES.includes(envMergeModeRaw as (typeof ENV_MERGE_MODES)[number])) {
    throw new Error("env-merge-mode must be replace, merge, merge-keep-existing-keys, or delete");
  }
  const matchByRaw = optional("match-by") ?? "name-or-app-name";
  if (!MATCH_BY_VALUES.includes(matchByRaw as MatchBy)) {
    throw new Error("match-by must be name, app-name, or name-or-app-name");
  }

  const waitTimeout = parsePositiveInt(optional("wait-timeout"), 1200, "wait-timeout");
  const inputs: ActionInputs = {
    action,
    dokployUrl,
    apiKey,
    wait: parseBoolean(optional("wait"), true),
    waitTimeout,
    pollInterval: parsePositiveInt(optional("poll-interval"), 10, "poll-interval"),
    requestTimeout: parsePositiveInt(optional("request-timeout"), 60, "request-timeout"),
    retries: parsePositiveInt(optional("retries"), 3, "retries"),
    dryRun: parseBoolean(optional("dry-run"), false),
    protectedComposeIds: parseList(optional("protected-compose-ids")),
    protectedAppNames: parseList(optional("protected-app-names")),
    protectedApplicationIds: parseList(optional("protected-application-ids")),
    confirmDestroy: parseBoolean(optional("confirm-destroy"), false),
    summary: parseBoolean(optional("summary"), true),
    commentOnPr: parseBoolean(optional("comment-on-pr"), false),
    commentMarker: optional("comment-marker") ?? `dokploy-action:${action}`,
    outputJson: parseBoolean(optional("output-json"), true),
    failOnError: parseBoolean(optional("fail-on-error"), true),
    allowInsecureHttp: parseBoolean(optional("allow-insecure-http"), false),
    verifySwarmRollout: parseBoolean(optional("verify-swarm-rollout"), false),
    rolloutVerification: parseRolloutVerification(optional("rollout-verification")),
    rolloutStableSeconds: parsePositiveInt(optional("rollout-stable-seconds"), 30, "rollout-stable-seconds"),
    healthTimeout: parsePositiveInt(optional("health-timeout"), waitTimeout, "health-timeout"),
    healthExpectedStatus: parsePositiveInt(optional("health-expected-status"), 200, "health-expected-status"),
    redeploy: parseBoolean(optional("redeploy"), false),
    freshVolumes: parseBoolean(optional("fresh-volumes"), false),
    deleteVolumes: parseBoolean(optional("delete-volumes"), true),
    envMergeMode: envMergeModeRaw as ActionInputs["envMergeMode"],
    envDeleteKeys: parseList(optional("env-delete-keys")),
    tail: parsePositiveInt(optional("tail"), 200, "tail"),
    ttlHours: parsePositiveInt(optional("ttl-hours"), 72, "ttl-hours"),
    ephemeralPrefix: optional("ephemeral-prefix") ?? "preview-",
    expiresAtKey: optional("expires-at-key") ?? "EPHEMERAL_EXPIRES_AT",
    skipWithoutExpiry: parseBoolean(optional("skip-without-expiry"), true),
    matchBy: matchByRaw as MatchBy,
    matchSuffixPattern: optional("match-suffix-pattern") ?? DEFAULT_MATCH_SUFFIX_PATTERN,
    downBeforeDelete: parseBoolean(optional("down-before-delete"), false),
    ignoreMissing: parseBoolean(optional("ignore-missing"), false),
    extra: {},
  };

  assignOptional(inputs, "projectId", optional("project-id"));
  assignOptional(inputs, "projectName", optional("project-name"));
  assignOptional(inputs, "environmentId", optional("environment-id"));
  assignOptional(inputs, "environmentName", optional("environment-name"));
  assignOptional(inputs, "composeId", optional("compose-id"));
  assignOptional(inputs, "composeName", optional("compose-name"));
  assignOptional(inputs, "applicationId", optional("application-id"));
  assignOptional(inputs, "applicationName", optional("application-name"));
  assignOptional(inputs, "databaseId", optional("database-id"));
  assignOptional(inputs, "databaseName", optional("database-name"));
  if (databaseTypeRaw) {
    inputs.databaseType = databaseTypeSchema.parse(databaseTypeRaw);
  }
  assignOptional(inputs, "domainId", optional("domain-id"));
  assignOptional(inputs, "host", optional("host"));
  assignOptional(inputs, "serverId", optional("server-id"));
  assignOptional(inputs, "appName", optional("app-name"));
  assignOptional(inputs, "expectedAppName", optional("expected-app-name"));
  assignOptional(inputs, "githubToken", optional("github-token"));
  assignOptional(inputs, "expectedImage", optional("expected-image"));
  assignOptional(inputs, "expectedImageServices", optional("expected-image-services"));
  assignOptional(inputs, "swarmServices", optional("swarm-services"));
  assignOptional(inputs, "healthUrl", optional("health-url"));
  assignOptional(inputs, "title", optional("title"));
  assignOptional(inputs, "description", optional("description"));
  assignOptional(inputs, "env", optional("env"));
  assignOptional(inputs, "envJson", optional("env-json"));
  if (optional("create-env-file") !== undefined) {
    inputs.createEnvFile = parseBoolean(optional("create-env-file"), false);
  }
  assignOptional(inputs, "composeFile", optional("compose-file"));
  const composeType = optional("compose-type");
  if (composeType === "docker-compose" || composeType === "stack") {
    inputs.composeType = composeType;
  } else if (composeType) {
    throw new Error("compose-type must be docker-compose or stack");
  }
  assignOptional(inputs, "sourceType", optional("source-type"));
  assignOptional(inputs, "composePath", optional("compose-path"));
  assignOptional(inputs, "command", optional("command"));
  assignOptional(inputs, "serviceName", optional("service-name"));
  assignOptional(inputs, "containerId", optional("container-id"));
  assignOptional(inputs, "containerNamePattern", optional("container-name-pattern"));
  assignOptional(inputs, "logFile", optional("log-file"));
  assignOptional(inputs, "search", optional("search"));
  assignOptional(inputs, "payload", optional("payload"));
  assignOptional(inputs, "procedure", optional("procedure"));
  const method = optional("http-method");
  if (method === "GET" || method === "POST") {
    inputs.httpMethod = method;
  } else if (method) {
    throw new Error("http-method must be GET or POST");
  }
  assignOptional(inputs, "queryJson", optional("query-json"));
  assignOptional(inputs, "name", optional("name"));
  assignOptional(inputs, "targetEnvironmentId", optional("target-environment-id"));
  assignOptional(inputs, "descriptionMatch", optional("description-match"));
  assignOptional(inputs, "downCommand", optional("down-command"));
  assignOptional(inputs, "restoreCommand", optional("restore-command"));
  if (optional("auto-deploy") !== undefined) {
    inputs.autoDeploy = parseBoolean(optional("auto-deploy"), false);
  }
  if (optional("pull-images") !== undefined) {
    inputs.pullImages = parseBoolean(optional("pull-images"), false);
  }
  assignOptional(inputs, "databaseNameValue", optional("db-name"));
  assignOptional(inputs, "databaseUser", optional("database-user"));
  assignOptional(inputs, "databasePassword", optional("database-password"));
  assignOptional(inputs, "databaseRootPassword", optional("database-root-password"));
  assignOptional(inputs, "dockerImage", optional("docker-image"));
  if (optional("external-port")) {
    inputs.externalPort = parsePositiveInt(optional("external-port"), 0, "external-port");
  }
  assignOptional(inputs, "path", optional("path"));
  if (optional("port")) {
    inputs.port = parsePositiveInt(optional("port"), 0, "port");
  }
  if (optional("https") !== undefined) {
    inputs.https = parseBoolean(optional("https"), false);
  }
  const certificateType = optional("certificate-type");
  if (certificateType === "letsencrypt" || certificateType === "none" || certificateType === "custom") {
    inputs.certificateType = certificateType;
  } else if (certificateType) {
    throw new Error("certificate-type must be letsencrypt, none, or custom");
  }
  assignOptional(inputs, "destinationId", optional("destination-id"));
  assignOptional(inputs, "backupId", optional("backup-id"));
  assignOptional(inputs, "volumeBackupId", optional("volume-backup-id"));
  assignOptional(inputs, "scheduleId", optional("schedule-id"));
  assignOptional(inputs, "rollbackId", optional("rollback-id"));
  assignOptional(inputs, "previewDeploymentId", optional("preview-deployment-id"));
  assignOptional(inputs, "deploymentId", optional("deployment-id"));
  assignOptional(inputs, "mountId", optional("mount-id"));
  assignOptional(inputs, "portId", optional("port-id"));
  assignOptional(inputs, "redirectId", optional("redirect-id"));
  assignOptional(inputs, "securityId", optional("security-id"));
  assignOptional(inputs, "registryId", optional("registry-id"));
  assignOptional(inputs, "buildType", optional("build-type"));
  assignOptional(inputs, "dockerfile", optional("dockerfile"));
  assignOptional(inputs, "dockerContextPath", optional("docker-context-path"));
  assignOptional(inputs, "dockerBuildStage", optional("docker-build-stage"));
  assignOptional(inputs, "githubId", optional("github-id"));
  assignOptional(inputs, "repository", optional("repository"));
  assignOptional(inputs, "owner", optional("owner"));
  assignOptional(inputs, "branch", optional("branch"));
  assignOptional(inputs, "buildPath", optional("build-path"));
  assignOptional(inputs, "customGitUrl", optional("custom-git-url"));
  assignOptional(inputs, "registryUrl", optional("registry-url"));
  assignOptional(inputs, "dockerUsername", optional("docker-username"));
  assignOptional(inputs, "dockerPassword", optional("docker-password"));
  assignOptional(inputs, "buildArgs", optional("build-args"));
  assignOptional(inputs, "buildSecrets", optional("build-secrets"));
  assignOptional(inputs, "schedule", optional("schedule"));
  assignOptional(inputs, "prefix", optional("prefix"));
  if (optional("keep-latest-count")) {
    inputs.keepLatestCount = parsePositiveInt(optional("keep-latest-count"), 0, "keep-latest-count");
  }
  assignOptional(inputs, "backupDatabase", optional("backup-database"));
  assignOptional(inputs, "cronExpression", optional("cron-expression"));
  assignOptional(inputs, "volumeName", optional("volume-name"));
  assignOptional(inputs, "regex", optional("regex"));
  assignOptional(inputs, "replacement", optional("replacement"));
  if (optional("permanent") !== undefined) {
    inputs.permanent = parseBoolean(optional("permanent"), false);
  }
  assignOptional(inputs, "username", optional("username"));
  assignOptional(inputs, "password", optional("password"));
  assignOptional(inputs, "mountType", optional("mount-type"));
  assignOptional(inputs, "mountPath", optional("mount-path"));
  if (optional("published-port")) {
    inputs.publishedPort = parsePositiveInt(optional("published-port"), 0, "published-port");
  }
  if (optional("target-port")) {
    inputs.targetPort = parsePositiveInt(optional("target-port"), 0, "target-port");
  }
  assignOptional(inputs, "protocol", optional("protocol"));
  assignOptional(inputs, "publishMode", optional("publish-mode"));
  assignOptional(inputs, "scheduleType", optional("schedule-type"));
  const shellType = optional("shell-type");
  if (shellType === "bash" || shellType === "sh") {
    inputs.shellType = shellType;
  } else if (shellType) {
    throw new Error("shell-type must be bash or sh");
  }
  if (optional("enabled") !== undefined) {
    inputs.enabled = parseBoolean(optional("enabled"), true);
  }
  if (optional("isolated-deployment") !== undefined) {
    inputs.isolatedDeployment = parseBoolean(optional("isolated-deployment"), false);
  }

  return inputs;
}

function parseRolloutVerification(value: string | undefined): "service" | "tasks" {
  if (value === undefined || value === "") {
    return "service";
  }
  if (value === "service" || value === "tasks") {
    return value;
  }
  throw new Error("rollout-verification must be service or tasks");
}

function assignOptional(inputs: ActionInputs, key: keyof ActionInputs, value: string | undefined): void {
  if (value !== undefined) {
    (inputs[key] as string | undefined) = value;
  }
}
