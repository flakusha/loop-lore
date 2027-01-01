// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import type { McpConfig, } from "../schema/mcp";
import { validateMcpConfig, } from "./mcp";

const stdioServer: McpConfig = {
  enabled: true,
  servers: {
    demo: {
      transport: "stdio",
      command: "/usr/local/bin/demo-server",
      args: ["--port", "8080",],
      env: { TOKEN: "secret", },
      timeoutMs: 5000,
      allowlist: ["read", "write",],
    },
  },
};

const httpServer: McpConfig = {
  servers: {
    remote: {
      transport: "http",
      url: "https://mcp.example.com/rpc",
      headers: { Authorization: "Bearer token", },
    },
  },
};

describe("validateMcpConfig", () => {
  test("accepts an absent section", () => {
    expect(() => validateMcpConfig(undefined,)).not.toThrow();
  });

  test("accepts a complete stdio server entry", () => {
    expect(() => validateMcpConfig(stdioServer,)).not.toThrow();
  });

  test("accepts a complete http server entry", () => {
    expect(() => validateMcpConfig(httpServer,)).not.toThrow();
  });

  test("rejects a non-boolean master switch", () => {
    expect(() => validateMcpConfig({ enabled: "yes", servers: {}, } as never,)).toThrow(
      "mcp.enabled must be a boolean",
    );
  });

  test("rejects a non-table servers value", () => {
    expect(() => validateMcpConfig({ servers: null, } as never,)).toThrow("mcp.servers must be a table",);
    expect(() => validateMcpConfig({ servers: [], } as never,)).toThrow("mcp.servers must be a table",);
    expect(() => validateMcpConfig({ servers: "demo", } as never,)).toThrow("mcp.servers must be a table",);
  });

  test("rejects blank and non-table server entries", () => {
    expect(() => validateMcpConfig({ servers: { "  ": { transport: "stdio", command: "srv", }, }, },)).toThrow(
      "server names must be non-empty",
    );

    expect(() => validateMcpConfig({ servers: { demo: "srv", }, } as never,)).toThrow(
      'mcp.servers["demo"] must be a table',
    );

    expect(() => validateMcpConfig({ servers: { demo: null, }, } as never,)).toThrow(
      'mcp.servers["demo"] must be a table',
    );

    expect(() => validateMcpConfig({ servers: { demo: [], }, } as never,)).toThrow(
      'mcp.servers["demo"] must be a table',
    );
  });

  test("rejects a non-boolean server enabled flag", () => {
    const cfg = { servers: { demo: { enabled: 1, transport: "stdio", command: "srv", }, }, } as never;
    expect(() => validateMcpConfig(cfg,)).toThrow(".enabled must be a boolean",);
  });

  test("rejects missing and unknown transports, listing the known ones", () => {
    expect(() => validateMcpConfig({ servers: { demo: { command: "srv", }, }, } as never,)).toThrow(
      ".transport must be one of: stdio, http",
    );

    expect(() => validateMcpConfig({ servers: { demo: { transport: "carrier-pigeon", command: "srv", }, }, } as never,))
      .toThrow(".transport must be one of: stdio, http",);
  });

  test("requires exactly one of command or url", () => {
    expect(() => validateMcpConfig({ servers: { demo: { transport: "stdio", }, }, } as never,)).toThrow(
      "set exactly one of command (stdio) or url (http)",
    );

    expect(() =>
      validateMcpConfig(
        { servers: { demo: { transport: "http", command: "srv", url: "https://example.com", }, }, } as never,
      )
    ).toThrow("set exactly one of command (stdio) or url (http)",);
  });

  test("rejects shell syntax and empty stdio commands", () => {
    for (const command of ["server --flag", "srv;rm -rf /", "srv|tee log", "srv&&other", "",]) {
      expect(() => validateMcpConfig({ servers: { demo: { transport: "stdio", command, }, }, },)).toThrow(
        ".command must be a single executable path",
      );
    }

    expect(() => validateMcpConfig({ servers: { demo: { transport: "stdio", command: 42, }, }, } as never,)).toThrow(
      ".command must be a single executable path",
    );
  });

  test("rejects malformed args and env fields", () => {
    const base = { transport: "stdio", command: "srv", } as const;
    expect(() => validateMcpConfig({ servers: { demo: { ...base, args: "--port", }, }, } as never,)).toThrow(
      ".args must be a string array",
    );

    expect(() => validateMcpConfig({ servers: { demo: { ...base, args: ["",], }, }, },)).toThrow(
      ".args must be a string array",
    );

    expect(() => validateMcpConfig({ servers: { demo: { ...base, args: [42,], }, }, } as never,)).toThrow(
      ".args must be a string array",
    );

    expect(() => validateMcpConfig({ servers: { demo: { ...base, env: ["A=1",], }, }, } as never,)).toThrow(
      ".env must be a string → string table",
    );

    expect(() => validateMcpConfig({ servers: { demo: { ...base, env: { A: 42, }, }, }, } as never,)).toThrow(
      ".env must be a string → string table",
    );
  });

  test("rejects malformed http urls and headers", () => {
    expect(() => validateMcpConfig({ servers: { demo: { transport: "http", url: 42, }, }, } as never,)).toThrow(
      ".url must be a string",
    );

    expect(() => validateMcpConfig({ servers: { demo: { transport: "http", url: "example.com/mcp", }, }, },)).toThrow(
      "must be an absolute http(s) URL",
    );

    expect(() => validateMcpConfig({ servers: { demo: { transport: "http", url: "ftp://example.com/mcp", }, }, },))
      .toThrow("must use http or https",);

    expect(() =>
      validateMcpConfig(
        { servers: { demo: { transport: "http", url: "https://example.com", headers: { A: 1, }, }, }, } as never,
      )
    ).toThrow(".headers must be a string → string table",);
  });

  test("rejects negative and fractional timeouts", () => {
    const base = { transport: "stdio", command: "srv", } as const;
    expect(() => validateMcpConfig({ servers: { demo: { ...base, timeoutMs: -1, }, }, },)).toThrow(
      ".timeoutMs must be a non-negative integer",
    );

    expect(() => validateMcpConfig({ servers: { demo: { ...base, timeoutMs: 1.5, }, }, },)).toThrow(
      ".timeoutMs must be a non-negative integer",
    );

    expect(() => validateMcpConfig({ servers: { demo: { ...base, timeoutMs: 0, }, }, },)).not.toThrow();
  });

  test("rejects wildcard and malformed allowlists", () => {
    const base = { transport: "stdio", command: "srv", } as const;
    expect(() => validateMcpConfig({ servers: { demo: { ...base, allowlist: ["*",], }, }, },)).toThrow(
      '.allowlist must name tools explicitly ("*" is not allowed)',
    );

    expect(() => validateMcpConfig({ servers: { demo: { ...base, allowlist: "read", }, }, } as never,)).toThrow(
      ".allowlist must be a string array",
    );

    expect(() => validateMcpConfig({ servers: { demo: { ...base, allowlist: ["read", "",], }, }, },)).toThrow(
      ".allowlist must be a string array",
    );
  });
});
