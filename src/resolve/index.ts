import { DokployClient, databaseId } from "../client/dokploy.js";
import { ActionError } from "../errors.js";
import type { ActionInputs } from "../inputs.js";
import type {
  ApplicationRecord,
  ComposeRecord,
  DatabaseRecord,
  DatabaseType,
  EnvironmentRecord,
  ProjectRecord,
  ResolvedTarget,
} from "../types.js";
import { matchesDescriptionFilter } from "../util/description.js";
import { isRecord } from "../util/json.js";
import { composeMatches, matchesNameOrSuffix } from "../util/match.js";

export async function resolveTarget(client: DokployClient, inputs: ActionInputs): Promise<ResolvedTarget> {
  const resolved: ResolvedTarget = {};
  if (inputs.serverId) {
    resolved.serverId = inputs.serverId;
  }

  const project = await resolveProject(client, inputs);
  if (project) {
    resolved.projectId = project.projectId;
    resolved.projectName = project.name;
  }

  const environment = await resolveEnvironment(client, inputs, project);
  if (environment) {
    resolved.environmentId = environment.environmentId;
    resolved.environmentName = environment.name;
  }

  const compose = await resolveCompose(client, inputs, environment);
  if (compose) {
    resolved.composeId = compose.composeId;
    resolved.composeName = compose.name;
    resolved.appName = compose.appName;
    if (compose.serverId) {
      resolved.serverId = compose.serverId;
    }
  }

  const application = await resolveApplication(client, inputs, environment);
  if (application) {
    resolved.applicationId = application.applicationId;
    resolved.applicationName = application.name;
    resolved.appName = application.appName;
    if (application.serverId) {
      resolved.serverId = application.serverId;
    }
  }

  if (inputs.databaseType) {
    const database = await resolveDatabase(client, inputs, inputs.databaseType, environment);
    if (database) {
      resolved.databaseType = inputs.databaseType;
      resolved.databaseId = databaseId(database, inputs.databaseType);
      resolved.databaseName = database.name;
      if (database.appName) {
        resolved.appName = database.appName;
      }
      if (database.serverId) {
        resolved.serverId = database.serverId;
      }
    }
  }

  if (inputs.appName) {
    resolved.appName = inputs.appName;
  }

  return resolved;
}

export async function resolveProject(
  client: DokployClient,
  inputs: ActionInputs,
): Promise<ProjectRecord | undefined> {
  if (inputs.projectId) {
    return client.getProject(inputs.projectId);
  }
  if (!inputs.projectName) {
    return undefined;
  }
  const matches = (await client.listProjects()).filter((project) => project.name === inputs.projectName);
  return uniqueMatch(matches, `project named ${inputs.projectName}`);
}

export async function resolveEnvironment(
  client: DokployClient,
  inputs: ActionInputs,
  project?: ProjectRecord,
): Promise<EnvironmentRecord | undefined> {
  if (inputs.environmentId) {
    return client.getEnvironment(inputs.environmentId);
  }
  if (!inputs.environmentName) {
    return undefined;
  }
  const currentProject = project ?? (await resolveProject(client, inputs));
  if (!currentProject) {
    throw new ActionError("environment-name requires project-id or project-name");
  }
  const environments =
    currentProject.environments && currentProject.environments.length > 0
      ? currentProject.environments
      : await client.listEnvironments(currentProject.projectId);
  const matches = environments.filter((environment) => environment.name === inputs.environmentName);
  return uniqueMatch(matches, `environment named ${inputs.environmentName}`);
}

export async function resolveCompose(
  client: DokployClient,
  inputs: ActionInputs,
  environment?: EnvironmentRecord,
): Promise<ComposeRecord | undefined> {
  if (inputs.composeId) {
    return client.getCompose(inputs.composeId);
  }
  if (!inputs.composeName && !inputs.appName) {
    return undefined;
  }
  const env = environment ?? (await resolveEnvironment(client, inputs));
  const queryName = inputs.composeName ?? inputs.appName;
  const searched = await client.searchCompose({
    q: queryName,
    environmentId: env?.environmentId ?? inputs.environmentId,
    projectId: inputs.projectId,
    limit: 100,
  });
  const hydratedSearch = await hydrateComposeMatches(client, searched);
  const fromSearch = hydratedSearch.filter((compose) => composeMatchesInputs(compose, inputs));
  if (fromSearch.length > 0) {
    return uniqueMatch(fromSearch, "compose");
  }

  const detailed = env?.compose && env.compose.length > 0 ? env : env ? await client.getEnvironment(env.environmentId) : undefined;
  const hydratedEnv = await hydrateComposeMatches(client, detailed?.compose ?? []);
  return uniqueMatch(
    hydratedEnv.filter((compose) => composeMatchesInputs(compose, inputs)),
    "compose",
  );
}

export function composeMatchesInputs(compose: ComposeRecord, inputs: ActionInputs): boolean {
  if (
    !composeMatches({
      name: compose.name,
      appName: compose.appName,
      expectedName: inputs.composeName,
      expectedAppName: inputs.composeName ? undefined : inputs.appName,
      matchBy: inputs.matchBy,
      suffixPattern: inputs.matchSuffixPattern,
    })
  ) {
    return false;
  }
  if (inputs.composeName && inputs.appName) {
    const appHit =
      compose.appName === inputs.appName ||
      matchesNameOrSuffix(compose.appName, inputs.appName, inputs.matchSuffixPattern);
    if (!appHit) {
      return false;
    }
  }
  return matchesDescriptionFilter(compose.description, inputs.descriptionMatch);
}

async function hydrateComposeMatches(client: DokployClient, matches: ComposeRecord[]): Promise<ComposeRecord[]> {
  const hydrated: ComposeRecord[] = [];
  for (const compose of matches) {
    if (compose.description !== undefined && compose.appName && compose.name && compose.env !== undefined) {
      hydrated.push(compose);
      continue;
    }
    hydrated.push(await client.getCompose(compose.composeId));
  }
  return hydrated;
}

export async function resolveApplication(
  client: DokployClient,
  inputs: ActionInputs,
  environment?: EnvironmentRecord,
): Promise<ApplicationRecord | undefined> {
  if (inputs.applicationId) {
    return client.getApplication(inputs.applicationId);
  }
  if (!inputs.applicationName) {
    return undefined;
  }
  const env = environment ?? (await resolveEnvironment(client, inputs));
  const matches = await client.searchApplications({
    name: inputs.applicationName,
    environmentId: env?.environmentId,
    projectId: inputs.projectId,
  });
  const filtered = matches.filter((application) => application.name === inputs.applicationName);
  if (filtered.length === 0 && env?.applications) {
    return uniqueMatch(
      env.applications.filter((application) => application.name === inputs.applicationName),
      `application named ${inputs.applicationName}`,
    );
  }
  return uniqueMatch(filtered, `application named ${inputs.applicationName}`);
}

export async function resolveDatabase(
  client: DokployClient,
  inputs: ActionInputs,
  type: DatabaseType,
  environment?: EnvironmentRecord,
): Promise<DatabaseRecord | undefined> {
  if (inputs.databaseId) {
    return client.getDatabase(type, inputs.databaseId);
  }
  if (!inputs.databaseName) {
    return undefined;
  }
  const env = environment ?? (await resolveEnvironment(client, inputs));
  const searched = await client.searchDatabase(type, {
    name: inputs.databaseName,
    environmentId: env?.environmentId,
    projectId: inputs.projectId,
  });
  const fromSearch = searched.filter((item) => item.name === inputs.databaseName);
  if (fromSearch.length > 0) {
    return uniqueMatch(fromSearch, `${type} database named ${inputs.databaseName}`);
  }
  const fromEnv = env?.[type];
  if (Array.isArray(fromEnv)) {
    return uniqueMatch(
      fromEnv.filter((item) => isRecord(item) && item.name === inputs.databaseName),
      `${type} database named ${inputs.databaseName}`,
    );
  }
  return undefined;
}

export function requireValue<T>(value: T | undefined, message: string): T {
  if (value === undefined || value === "") {
    throw new ActionError(message);
  }
  return value;
}

function uniqueMatch<T>(matches: T[], label: string): T | undefined {
  if (matches.length === 0) {
    return undefined;
  }
  if (matches.length > 1) {
    throw new ActionError(`Multiple matches for ${label}`);
  }
  return matches[0];
}
