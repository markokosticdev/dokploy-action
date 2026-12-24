import { describe, expect, it } from "vitest";
import { redactText, redactValue } from "../../src/client/redact.js";

describe("redaction", () => {
  it("masks sensitive object keys", () => {
    expect(
      redactValue({
        env: "SECRET=1",
        refreshToken: "abc",
        password: "pw",
        name: "web",
      }),
    ).toEqual({
      env: "***",
      refreshToken: "***",
      password: "***",
      name: "web",
    });
  });

  it("masks inline secrets and known secret values", () => {
    expect(redactText("token=super-secret api-key: abcd1234", ["abcd1234"])).toContain("***");
    expect(redactText("using abcd1234", ["abcd1234"])).toBe("using ***");
  });
});
