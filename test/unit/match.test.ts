import { describe, expect, it } from "vitest";
import { composeMatchesInputs } from "../../src/resolve/index.js";
import { matchesNameOrSuffix } from "../../src/util/match.js";
import { actionInputs } from "./fixtures.js";

describe("Dokploy suffix matching", () => {
  it("matches an exact name or a random appName suffix", () => {
    expect(matchesNameOrSuffix("preview-42", "preview-42", "-[A-Za-z0-9]{6}$")).toBe(true);
    expect(matchesNameOrSuffix("preview-42-ab12cd", "preview-42", "-[A-Za-z0-9]{6}$")).toBe(true);
    expect(matchesNameOrSuffix("preview-42-toolong", "preview-42", "-[A-Za-z0-9]{6}$")).toBe(false);
  });

  it("requires description-match when provided", () => {
    const inputs = actionInputs({
      action: "compose-ensure",
      composeName: "preview-42",
      descriptionMatch: "branch=feature",
    });
    expect(
      composeMatchesInputs(
        {
          composeId: "c1",
          name: "preview-42",
          appName: "preview-42-ab12cd",
          description: "kind=preview\nbranch=feature\nexpiresAt=2026-12-27T00:00:00Z",
        },
        inputs,
      ),
    ).toBe(true);
    expect(
      composeMatchesInputs(
        {
          composeId: "c1",
          name: "preview-42",
          appName: "preview-42-ab12cd",
          description: "kind=preview\nbranch=other",
        },
        inputs,
      ),
    ).toBe(false);
    expect(
      composeMatchesInputs(
        {
          composeId: "c1",
          name: "preview-42",
          appName: "preview-42-ab12cd",
          description: "expiresAt=2026-12-27T00:00:00Z; branch=feature; kind=preview; uid=pr-42",
        },
        inputs,
      ),
    ).toBe(true);
  });
});
