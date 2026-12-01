import { describe, expect, it } from "vitest";
import { sessionEnv } from "../lib/session.mjs";

describe("sessionEnv", () => {
  const env = {
    PATH: "/usr/bin:/bin",
    HOME: "/Users/op",
    USER: "op",
    LANG: "en_GB.UTF-8",
    LC_ALL: "en_GB.UTF-8",
    TMPDIR: "/var/folders/xy/T/",
    XDG_CACHE_HOME: "/Users/op/.cache",
    GH_TOKEN: "gh-secret",
    GITHUB_TOKEN: "github-secret",
    CLOUDFLARE_API_TOKEN: "cf-secret",
    OPENROUTER_API_KEY: "or-secret",
    ANTHROPIC_API_KEY: "anthropic-secret",
    CLAUDE_CODE_OAUTH_TOKEN: "oauth-secret",
    CLAUDE_CONFIG_DIR: "/Users/op/.claude-alt",
    HTTPS_PROXY: "http://proxy:8080",
    NODE_EXTRA_CA_CERTS: "/etc/ca.pem",
    FOO: "bar",
  };

  it("keeps exactly the allowed variables, with their values", () => {
    expect(sessionEnv(env)).toEqual({
      PATH: "/usr/bin:/bin",
      HOME: "/Users/op",
      USER: "op",
      LANG: "en_GB.UTF-8",
      LC_ALL: "en_GB.UTF-8",
      TMPDIR: "/var/folders/xy/T/",
      XDG_CACHE_HOME: "/Users/op/.cache",
    });
  });

  it("drops tokens, Claude Code settings, proxies and unrelated variables", () => {
    const out = sessionEnv(env);
    for (const name of [
      "GH_TOKEN",
      "GITHUB_TOKEN",
      "CLOUDFLARE_API_TOKEN",
      "OPENROUTER_API_KEY",
      "ANTHROPIC_API_KEY",
      "CLAUDE_CODE_OAUTH_TOKEN",
      "CLAUDE_CONFIG_DIR",
      "HTTPS_PROXY",
      "NODE_EXTRA_CA_CERTS",
      "FOO",
    ])
      expect(out).not.toHaveProperty(name);
  });

  it("leaves out unset variables instead of setting them to undefined", () => {
    const out = sessionEnv({ PATH: "/bin", SHELL: undefined });
    expect(out).toEqual({ PATH: "/bin" });
    expect(Object.keys(out)).toEqual(["PATH"]);
  });
});
