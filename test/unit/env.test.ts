import { describe, expect, it } from "vitest";
import { mergeEnv } from "../../src/env/merge.js";
import { parseEnv } from "../../src/env/parse.js";
import { renderEnv, renderValue } from "../../src/env/render.js";

describe("Dokploy env rendering", () => {
  it("doubles dollar signs", () => {
    expect(renderValue("price$5")).toBe("price$$5");
  });

  it("leaves JSON objects unquoted and rewrites newlines", () => {
    const rendered = renderValue('{\n  "ok": true\n}');
    expect(rendered).toBe('{\\u000a  "ok": true\\u000a}');
    expect(rendered.startsWith("{")).toBe(true);
    expect(rendered.includes("\\u000a")).toBe(true);
    expect(rendered.includes('"')).toBe(true);
    expect(rendered.startsWith('"')).toBe(false);
  });

  it("quotes values with spaces, hashes, or quotes", () => {
    expect(renderValue("hello world")).toBe('"hello world"');
    expect(renderValue("a#b")).toBe('"a#b"');
    expect(renderValue('say "hi"')).toBe('"say \\"hi\\""');
  });

  it("renders multiline PEM values in the Dokploy wrapper form", () => {
    const pem = "-----BEGIN KEY-----\nabc\n-----END KEY-----";
    expect(renderValue(pem)).toBe(`'"-----BEGIN KEY-----\\nabc\\n-----END KEY-----"'`);
  });

  it("parses quoted and wrapped values", () => {
    const parsed = parseEnv(['FOO="bar baz"', "BAZ='" + "qux" + "'", `PEM='"-----BEGIN KEY-----\\nabc-----END KEY-----"'`, "PLAIN=one"].join("\n"));
    expect(parsed).toEqual([
      { key: "FOO", value: "bar baz" },
      { key: "BAZ", value: "qux" },
      { key: "PEM", value: "-----BEGIN KEY-----\nabc-----END KEY-----" },
      { key: "PLAIN", value: "one" },
    ]);
  });

  it("keeps existing keys in merge-keep-existing-keys mode", () => {
    const merged = mergeEnv({
      current: "A=1\nB=2",
      incoming: "B=3\nC=4",
      mode: "merge-keep-existing-keys",
    });
    expect(parseEnv(merged)).toEqual([
      { key: "A", value: "1" },
      { key: "B", value: "2" },
      { key: "C", value: "4" },
    ]);
  });

  it("merges and deletes keys", () => {
    const merged = mergeEnv({
      current: "A=1\nB=2",
      incoming: "B=3\nC=4",
      deleteKeys: ["A"],
      mode: "merge",
    });
    expect(parseEnv(merged)).toEqual([
      { key: "B", value: "3" },
      { key: "C", value: "4" },
    ]);
  });

  it("round-trips rendered env", () => {
    const text = renderEnv([
      { key: "JSON", value: '{"a":1}' },
      { key: "SPACE", value: "hello world" },
    ]);
    expect(parseEnv(text)).toEqual([
      { key: "JSON", value: '{"a":1}' },
      { key: "SPACE", value: "hello world" },
    ]);
  });
});
