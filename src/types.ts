export const OPERATION_STATUSES = [
  "success",
  "failed",
  "rolled-back",
  "timeout",
  "skipped",
  "dry-run",
] as const;

export type OperationStatus = (typeof OPERATION_STATUSES)[number];

export const DATABASE_TYPES = [
  "postgres",
  "mysql",
  "mariadb",
  "mongo",
  "redis",
  "libsql",
] as const;

export type DatabaseType = (typeof DATABASE_TYPES)[number];

export const RESOURCE_TYPES = [
  "project",
  "environment",
  "compose",
  "application",
  "database",
  "domain",
  "deployment",
  "preview-deployment",
  "backup",
  "volume-backup",
  "schedule",
  "redirect",
  "security",
  "mount",
  "port",
  "destination",
  "registry",
  "certificate",
  "server",
  "dokploy",
  "api",
] as const;

export type ResourceType = (typeof RESOURCE_TYPES)[number];

export type Json =
  | null
  | boolean
  | number
  | string
  | Json[]
  | { [key: string]: Json };

export type JsonObject = { [key: string]: Json };

export interface OperationResult {
  status: OperationStatus;
  resourceId?: string;
  resourceType?: ResourceType;
  appName?: string;
  deploymentId?: string;
  deploymentStatus?: string;
  url?: string;
  host?: string;
  created?: boolean;
  result: unknown;
  message?: string;
}

export interface ResolvedTarget {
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
  appName?: string;
  serverId?: string;
}

export interface ComposeRecord {
  composeId: string;
  name: string;
  appName: string;
  environmentId?: string;
  composeStatus?: string;
  composeType?: string;
  env?: string | null;
  command?: string | null;
  serverId?: string | null;
  createdAt?: string;
  description?: string | null;
  domains?: DomainRecord[];
  [key: string]: unknown;
}

export interface ApplicationRecord {
  applicationId: string;
  name: string;
  appName: string;
  environmentId?: string;
  applicationStatus?: string;
  env?: string | null;
  buildArgs?: string | null;
  buildSecrets?: string | null;
  createEnvFile?: boolean;
  serverId?: string | null;
  sourceType?: string;
  buildType?: string;
  dockerfile?: string | null;
  dockerContextPath?: string | null;
  dockerBuildStage?: string | null;
  herokuVersion?: string | null;
  railpackVersion?: string | null;
  publishDirectory?: string | null;
  isStaticSpa?: boolean | null;
  createdAt?: string;
  domains?: DomainRecord[];
  [key: string]: unknown;
}

export interface ProjectRecord {
  projectId: string;
  name: string;
  description?: string | null;
  env?: string | null;
  environments?: EnvironmentRecord[];
  [key: string]: unknown;
}

export interface EnvironmentRecord {
  environmentId: string;
  name: string;
  projectId?: string;
  isDefault?: boolean;
  description?: string | null;
  compose?: ComposeRecord[];
  applications?: ApplicationRecord[];
  postgres?: DatabaseRecord[];
  mysql?: DatabaseRecord[];
  mariadb?: DatabaseRecord[];
  mongo?: DatabaseRecord[];
  redis?: DatabaseRecord[];
  libsql?: DatabaseRecord[];
  [key: string]: unknown;
}

export interface DatabaseRecord {
  name: string;
  appName?: string;
  applicationStatus?: string;
  env?: string | null;
  serverId?: string | null;
  postgresId?: string;
  mysqlId?: string;
  mariadbId?: string;
  mongoId?: string;
  redisId?: string;
  libsqlId?: string;
  [key: string]: unknown;
}

export interface DomainRecord {
  domainId: string;
  host: string;
  path?: string | null;
  port?: number | null;
  https?: boolean;
  composeId?: string | null;
  applicationId?: string | null;
  serviceName?: string | null;
  certificateType?: string | null;
  [key: string]: unknown;
}

export interface DeploymentRecord {
  deploymentId: string;
  title?: string | null;
  description?: string | null;
  status?: string;
  createdAt?: string;
  startedAt?: string | null;
  finishedAt?: string | null;
  logPath?: string | null;
  composeId?: string | null;
  applicationId?: string | null;
  errorMessage?: string | null;
  [key: string]: unknown;
}

export interface ContainerRecord {
  containerId: string;
  name?: string;
  state?: string;
  status?: string;
  image?: string;
  node?: string;
  currentState?: string;
  desiredState?: string;
  taskId?: string;
  serviceName?: string;
  rolloutSource?: "task" | "container";
  [key: string]: unknown;
}

export interface Clock {
  now(): number;
  sleep(ms: number): Promise<void>;
}

export const systemClock: Clock = {
  now: () => Date.now(),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
};
