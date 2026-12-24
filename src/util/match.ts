export type MatchBy = "name" | "app-name" | "name-or-app-name";

export function matchesNameOrSuffix(
  candidate: string | undefined,
  expected: string,
  suffixPattern: string,
): boolean {
  if (!candidate) {
    return false;
  }
  if (candidate === expected) {
    return true;
  }
  try {
    const suffix = new RegExp(suffixPattern);
    if (!candidate.startsWith(expected)) {
      return false;
    }
    return suffix.test(candidate.slice(expected.length));
  } catch {
    return false;
  }
}

export function composeMatches(options: {
  name?: string;
  appName?: string;
  expectedName?: string;
  expectedAppName?: string;
  matchBy: MatchBy;
  suffixPattern: string;
}): boolean {
  const { matchBy, suffixPattern } = options;
  if (options.expectedName) {
    const nameHit =
      matchBy !== "app-name" &&
      (options.name === options.expectedName ||
        matchesNameOrSuffix(options.appName, options.expectedName, suffixPattern));
    const appHit =
      matchBy !== "name" &&
      matchesNameOrSuffix(options.appName, options.expectedName, suffixPattern);
    if (matchBy === "name") {
      return nameHit;
    }
    if (matchBy === "app-name") {
      return appHit;
    }
    return nameHit || appHit || options.name === options.expectedName;
  }
  if (options.expectedAppName) {
    return matchesNameOrSuffix(options.appName, options.expectedAppName, suffixPattern);
  }
  return true;
}
