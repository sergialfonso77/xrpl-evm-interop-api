import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createLogger, errorDetail, redact } from "../src/http/logger.js";

describe("log of the operations (SR6)", () => {
  it("keeps only the host of URLs, which may contain access keys", () => {
    expect(redact("request to https://user:pw@rpc.example.org/v2/ABCDEF?key=1 failed")).toBe("request to <rpc.example.org> failed");
    expect(redact("ws closed wss://s.altnet.rippletest.net:51233/")).toBe("ws closed <s.altnet.rippletest.net>");
  });
  it("hides the data of transactions but keeps their hashes", () => {
    const hash = "0x" + "ab".repeat(32);
    const data = "0x" + "cd".repeat(200);
    expect(redact(`tx ${hash} reverted, data=${data}`)).toBe(`tx ${hash} reverted, data=<hex 200 bytes>`);
  });
  it("limits the length of a message and accepts any thrown value", () => {
    expect(redact("x".repeat(2000))).toHaveLength(500);
    expect(errorDetail("plain text")).toBe("plain text");
  });
  it("writes one JSON line per entry, also to a file", () => {
    const lines: string[] = [];
    const path = join(mkdtempSync(join(tmpdir(), "log-")), "sub", "api.log");
    const log = createLogger(path, (l) => lines.push(l));
    log({ event: "request", status: 201 });
    log({ event: "request", status: 401 });
    expect(lines).toHaveLength(2);
    expect(JSON.parse(lines[0]!)).toMatchObject({ event: "request", status: 201 });
    expect(readFileSync(path, "utf8").trim().split("\n")).toHaveLength(2);
  });
});
