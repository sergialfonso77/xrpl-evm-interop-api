import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";

const valid = {
  API_KEYS: "client1:secret-0123456789abcd, client2:secret-abcdefghijklmn",
  XRPL_WS_URL: "ws://localhost:6006",
  XRPL_SEED: "sEdTestSeedOnly",
  XRPL_ANCHOR_DESTINATION: "rDestination",
  EVM_RPC_URL: "http://localhost:8545",
  EVM_PRIVATE_KEY: "0x" + "11".repeat(32),
  EVM_CHAIN_ID: "31337",
};

describe("loadConfig", () => {
  it("parses a valid configuration and applies defaults", () => {
    const c = loadConfig(valid as NodeJS.ProcessEnv);
    expect(c.API_KEYS).toEqual([
      { id: "client1", secret: "secret-0123456789abcd" },
      { id: "client2", secret: "secret-abcdefghijklmn" },
    ]);
    expect(c.MAX_XRPL_PAYLOAD_BYTES).toBe(512);
    expect(c.MAX_EVM_PAYLOAD_BYTES).toBe(4096);
  });
  it("treats an empty contract address as not deployed yet", () => {
    const c = loadConfig({ ...valid, EVM_CONTRACT_ADDRESS: "", EVM_FROM_BLOCK: "" } as NodeJS.ProcessEnv);
    expect(c.EVM_CONTRACT_ADDRESS).toBeUndefined();
    expect(c.EVM_FROM_BLOCK).toBe(0);
  });
  it("rejects clients without a secret or with a short one, without showing the secret", () => {
    expect(() => loadConfig({ ...valid, API_KEYS: "only-a-key" } as NodeJS.ProcessEnv)).toThrow(/API_KEYS/);
    expect(() => loadConfig({ ...valid, API_KEYS: "client1:short-secret" } as NodeJS.ProcessEnv)).toThrow(/API_KEYS/);
    try {
      loadConfig({ ...valid, API_KEYS: "client1:short-secret" } as NodeJS.ProcessEnv);
    } catch (e) {
      expect(String(e)).not.toContain("short-secret");
    }
  });
  it("reads the witness nodes as lists of URLs and rejects a wrong scheme (SR7)", () => {
    const c = loadConfig({ ...valid, XRPL_WITNESS_URLS: "wss://a.example, wss://b.example", EVM_WITNESS_URLS: "" } as NodeJS.ProcessEnv);
    expect(c.XRPL_WITNESS_URLS).toEqual(["wss://a.example", "wss://b.example"]);
    expect(c.EVM_WITNESS_URLS).toEqual([]);
    expect(() => loadConfig({ ...valid, EVM_WITNESS_URLS: "wss://not-http.example" } as NodeJS.ProcessEnv)).toThrow(/EVM_WITNESS_URLS/);
  });
  it("rejects a malformed private key", () => {
    expect(() => loadConfig({ ...valid, EVM_PRIVATE_KEY: "abc" } as NodeJS.ProcessEnv)).toThrow(/EVM_PRIVATE_KEY/);
  });
});
