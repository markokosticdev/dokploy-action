import { ActionError } from "../errors.js";
import type {
  ApplicationRecord,
  ComposeRecord,
  ContainerRecord,
  DatabaseRecord,
  DatabaseType,
  DeploymentRecord,
  DomainRecord,
  EnvironmentRecord,
  ProjectRecord,
} from "../types.js";
import { asArray, isRecord, stringField, unwrapPayload } from "../util/json.js";
import { HttpClient, type HttpClientOptions } from "./http.js";

const DATABASE_ID_FIELD: Record<DatabaseType, string> = {
  postgres: "postgresId",
  mysql: "mysqlId",
  mariadb: "mariadbId",
  mongo: "mongoId",
  redis: "redisId",
  libsql: "libsqlId",
};

export class DokployClient {
  readonly http: HttpClient;

  constructor(options: HttpClientOptions) {
    this.http = new HttpClient(options);
  }

  get<T = unknown>(
    procedure: string,
    query?: Record<string, string | number | boolean | undefined>,
  ): Promise<T> {
    return this.http.request<T>({ procedure, method: "GET", query });
  }

  post<T = unknown>(procedure: string, body?: unknown, retry = true): Promise<T> {
    return this.http.request<T>({
      procedure,
      method: "POST",
      body,
      retry,
      failFastClientErrors: !retry,
    });
  }

  trigger<T = unknown>(procedure: string, body?: unknown): Promise<T> {
    return this.post<T>(procedure, body, false);
  }

  async listProjects(): Promise<ProjectRecord[]> {
    return asRecords(await this.get("project.all")) as ProjectRecord[];
  }

  async getProject(projectId: string): Promise<ProjectRecord> {
    return asRecord(await this.get("project.one", { projectId }), "project") as ProjectRecord;
  }

  async listEnvironments(projectId: string): Promise<EnvironmentRecord[]> {
    return asRecords(await this.get("environment.byProjectId", { projectId })) as EnvironmentRecord[];
  }

  async getEnvironment(environmentId: string): Promise<EnvironmentRecord> {
    return asRecord(await this.get("environment.one", { environmentId }), "environment") as EnvironmentRecord;
  }

  async searchCompose(query: Record<string, string | number | undefined>): Promise<ComposeRecord[]> {
    return asRecords(await this.get("compose.search", query)) as ComposeRecord[];
  }

  async getCompose(composeId: string): Promise<ComposeRecord> {
    return asRecord(await this.get("compose.one", { composeId }), "compose") as ComposeRecord;
  }

  async searchApplications(query: Record<string, string | number | undefined>): Promise<ApplicationRecord[]> {
    return asRecords(await this.get("application.search", query)) as ApplicationRecord[];
  }

  async getApplication(applicationId: string): Promise<ApplicationRecord> {
    return asRecord(await this.get("application.one", { applicationId }), "application") as ApplicationRecord;
  }

  async getDatabase(type: DatabaseType, id: string): Promise<DatabaseRecord> {
    return asRecord(await this.get(`${type}.one`, { [`${type}Id`]: id }), type) as DatabaseRecord;
  }

  async searchDatabase(type: DatabaseType, query: Record<string, string | number | undefined>): Promise<DatabaseRecord[]> {
    if (type === "libsql") {
      return this.listLibsql(query);
    }
    return asRecords(await this.get(`${type}.search`, query)) as DatabaseRecord[];
  }

  async listLibsql(query: Record<string, string | number | undefined> = {}): Promise<DatabaseRecord[]> {
    const collected: DatabaseRecord[] = [];
    const environmentId = typeof query.environmentId === "string" ? query.environmentId : undefined;
    const projectId = typeof query.projectId === "string" ? query.projectId : undefined;
    const environments: EnvironmentRecord[] = [];

    if (environmentId) {
      environments.push(await this.getEnvironment(environmentId));
    } else if (projectId) {
      const listed = await this.listEnvironments(projectId);
      for (const environment of listed) {
        environments.push(
          environment.libsql && environment.libsql.length > 0
            ? environment
            : await this.getEnvironment(environment.environmentId),
        );
      }
    } else {
      for (const project of await this.listProjects()) {
        const listed = project.environments ?? (await this.listEnvironments(project.projectId));
        for (const environment of listed) {
          environments.push(
            environment.libsql && environment.libsql.length > 0
              ? environment
              : await this.getEnvironment(environment.environmentId),
          );
        }
      }
    }

    for (const environment of environments) {
      for (const database of environment.libsql ?? []) {
        collected.push(database);
      }
    }

    const name = typeof query.name === "string" ? query.name : undefined;
    const q = typeof query.q === "string" ? query.q : undefined;
    return collected.filter((database) => {
      if (name && database.name !== name) {
        return false;
      }
      if (q && !database.name.includes(q) && !(database.appName ?? "").includes(q)) {
        return false;
      }
      return true;
    });
  }

  async listComposeDeployments(composeId: string): Promise<DeploymentRecord[]> {
    return asRecords(await this.get("deployment.allByCompose", { composeId })) as DeploymentRecord[];
  }

  async listApplicationDeployments(applicationId: string): Promise<DeploymentRecord[]> {
    return asRecords(await this.get("deployment.all", { applicationId })) as DeploymentRecord[];
  }

  async listDeploymentsByType(id: string, type: string): Promise<DeploymentRecord[]> {
    return asRecords(await this.get("deployment.allByType", { id, type })) as DeploymentRecord[];
  }

  async readDeploymentLogs(deploymentId: string, tail?: number): Promise<string> {
    const payload = await this.get("deployment.readLogs", { deploymentId, tail });
    return stringifyLogs(payload);
  }

  async listStackContainers(appName: string, serverId?: string): Promise<ContainerRecord[]> {
    const payload = await this.get("docker.getStackContainersByAppName", { appName, serverId });
    return normalizeContainers(payload);
  }

  async listServiceContainers(serviceName: string, serverId?: string): Promise<ContainerRecord[]> {
    const payload = await this.get("docker.getServiceContainersByAppName", { appName: serviceName, serverId });
    return normalizeContainers(payload);
  }

  async listMatchingContainers(
    appName: string,
    appType?: "stack" | "docker-compose",
    serverId?: string,
  ): Promise<ContainerRecord[]> {
    const payload = await this.get("docker.getContainersByAppNameMatch", { appName, appType, serverId });
    return normalizeContainers(payload);
  }

  async getContainerConfig(containerId: string, serverId?: string): Promise<Record<string, unknown>> {
    return asRecord(await this.get("docker.getConfig", { containerId, serverId }), "container config");
  }

  async getInspect(containerId: string, serverId?: string): Promise<unknown> {
    return this.get("docker.getConfig", { containerId, serverId });
  }

  async listDomainsForCompose(composeId: string): Promise<DomainRecord[]> {
    return asRecords(await this.get("domain.byComposeId", { composeId })) as DomainRecord[];
  }

  async listDomainsForApplication(applicationId: string): Promise<DomainRecord[]> {
    return asRecords(await this.get("domain.byApplicationId", { applicationId })) as DomainRecord[];
  }
}

export function databaseId(record: DatabaseRecord, type: DatabaseType): string {
  const field = DATABASE_ID_FIELD[type];
  const value = record[field];
  if (typeof value !== "string" || value.length === 0) {
    throw new ActionError(`Database record is missing ${field}`);
  }
  return value;
}

export function databaseIdField(type: DatabaseType): string {
  return DATABASE_ID_FIELD[type];
}

function asRecords(payload: unknown): Record<string, unknown>[] {
  return asArray(unwrapPayload(payload)).filter(isRecord);
}

function asRecord(payload: unknown, label: string): Record<string, unknown> {
  const value = unwrapPayload(payload);
  if (!isRecord(value)) {
    throw new ActionError(`Unexpected ${label} response`);
  }
  return value;
}

function stringifyLogs(payload: unknown): string {
  const value = unwrapPayload(payload);
  if (typeof value === "string") {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => (typeof item === "string" ? item : JSON.stringify(item))).join("\n");
  }
  if (isRecord(value)) {
    const text = stringField(value, "logs", "log", "data", "message");
    if (text) {
      return text;
    }
  }
  return JSON.stringify(value ?? "");
}

export function normalizeContainers(payload: unknown): ContainerRecord[] {
  return asArray(unwrapPayload(payload))
    .filter(isRecord)
    .map((item) => {
      const containerId =
        stringField(item, "containerId", "ContainerId", "id", "Id", "taskId", "ID") ?? "";
      const name = stringField(item, "name", "Name");
      const taskId =
        stringField(item, "taskId", "TaskId", "ID", "id") ?? taskIdFromName(name);
      return {
        ...item,
        containerId,
        name,
        state: stringField(item, "state", "State", "status", "Status"),
        status: stringField(item, "status", "Status", "currentState", "CurrentState"),
        image: stringField(item, "image", "Image"),
        node: stringField(item, "node", "Node"),
        currentState: stringField(item, "currentState", "CurrentState", "status", "Status"),
        desiredState: stringField(item, "desiredState", "DesiredState", "state", "State"),
        taskId,
        serviceName: stringField(item, "serviceName", "Service", "name"),
      } satisfies ContainerRecord;
    })
    .filter((item) => (item.containerId.length > 0 && item.containerId !== "No container id") || Boolean(item.name));
}

function taskIdFromName(name: string | undefined): string | undefined {
  if (!name) {
    return undefined;
  }
  const match = /\.(\d+)\.([A-Za-z0-9_-]+)$/.exec(name.replace(/^\//, ""));
  return match?.[2];
}
