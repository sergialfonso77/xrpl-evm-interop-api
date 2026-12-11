import { createHash, createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { computeSignature, firstClient, signRequest, stringToSign } from "../src/http/signing.js";

describe("signed requests (SR1, SR4)", () => {
  it("signs the method, path, time, nonce and SHA-256 of the body, one per line", () => {
    const body = '{"chain":"evm","payload":"x"}';
    const text = stringToSign("post", "/records", "1797000000", "n".repeat(16), body);
    expect(text).toBe(["POST", "/records", "1797000000", "n".repeat(16), createHash("sha256").update(body).digest("hex")].join("\n"));
    expect(computeSignature("secret-0123456789", text)).toBe(createHmac("sha256", "secret-0123456789").update(text).digest("hex"));
  });
  it("produces the headers of a request, and the same input gives the same signature", () => {
    const input = { keyId: "c1", secret: "secret-0123456789", method: "GET", path: "/records/evm/x", timestamp: 1797000000, nonce: "n".repeat(16) };
    const h = signRequest(input);
    expect(Object.keys(h).sort()).toEqual(["x-key-id", "x-nonce", "x-signature", "x-timestamp"]);
    expect(h["x-signature"]).toMatch(/^[0-9a-f]{64}$/);
    expect(signRequest(input)["x-signature"]).toBe(h["x-signature"]);
    expect(signRequest({ ...input, path: "/records/xrpl/x" })["x-signature"]).not.toBe(h["x-signature"]);
  });
  it("reads the first client of API_KEYS for the scripts", () => {
    expect(firstClient("c1:secret-0123456789, c2:other-secret-000")).toEqual({ keyId: "c1", secret: "secret-0123456789" });
    expect(() => firstClient("only-a-key")).toThrow(/id:secret/);
  });
});
