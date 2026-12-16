import { describe, expect, it } from "vitest";
import { Wallet, decode, hashes, type Client } from "xrpl";
import { PayloadTooLargeError, XrplAdapter, type XrplWitness } from "../src/adapters/xrpl.js";
import { IntegrityError, WitnessUnavailableError } from "../src/adapters/errors.js";

const api = Wallet.generate();
const dest = Wallet.generate();

/** Minimal fake of the xrpl.js client: it keeps the submitted transactions in memory. */
function fakeClient(opts: { result?: string } = {}) {
  const txs = new Map<string, Record<string, unknown>>();
  let ledger = 10;
  const client = {
    isConnected: () => true,
    connect: async () => {},
    disconnect: async () => {},
    autofill: async (tx: Record<string, unknown>) => ({ ...tx, Fee: "12", Sequence: 1, LastLedgerSequence: ledger + 20 }),
    submit: async () => ({ result: { engine_result: "tesSUCCESS" } }),
    submitAndWait: async (blob: string) => {
      // The submitted transaction is kept, as a node would, so that witnesses can be asked about it.
      const hash = hashes.hashSignedTx(blob);
      txs.set(hash, { ...(decode(blob) as Record<string, unknown>), hash, ledger_index: ledger, meta: { TransactionResult: opts.result ?? "tesSUCCESS" } });
      return { result: { validated: true, ledger_index: ledger, meta: { TransactionResult: opts.result ?? "tesSUCCESS" }, blob } };
    },
    request: async (req: Record<string, unknown>) => {
      switch (req.command) {
        case "ledger_accept":
          ledger++;
          return { result: {} };
        case "tx":
          {
            const t = txs.get(req.transaction as string);
            return { result: t ? { ...t, validated: true, meta: t.meta ?? { TransactionResult: "tesSUCCESS" } } : { validated: false } };
          }
        case "account_tx":
          return {
            result: {
              transactions: [...txs.values()].map((t) => ({
                tx_json: t,
                hash: t.hash,
                validated: true,
                ledger_index: t.ledger_index,
                meta: t.meta ?? { TransactionResult: "tesSUCCESS" },
              })),
            },
          };
        case "server_info":
          return { result: { info: { validated_ledger: { seq: ledger } } } };
        case "account_info":
          return { result: { account_data: { Balance: "25000000" } } };
        default:
          throw new Error(`unexpected ${String(req.command)}`);
      }
    },
  };
  return { client: client as unknown as Client, txs };
}

const baseOpts = { wsUrl: "ws://localhost:6006", seed: api.seed!, anchorDestination: dest.classicAddress, maxPayloadBytes: 512 };

/**
 * Fake witness node (SR7). It answers "tx" from the transactions of the main node, optionally
 * changed (a lying node) or after some attempts (an outdated node).
 */
function witness(source: Map<string, Record<string, unknown>>, opts: { change?: (t: Record<string, unknown>) => Record<string, unknown>; lateBy?: number; down?: boolean } = {}): XrplWitness {
  let asked = 0;
  return {
    name: "witness.example",
    client: {
      isConnected: () => true,
      connect: async () => {},
      request: (async (req: Record<string, unknown>) => {
        if (opts.down) throw new Error("connection refused");
        if (req.command === "server_info") return { result: {} };
        const t = source.get(req.transaction as string);
        // Like rippled, a transaction that the node does not have yet is answered with the error txnNotFound.
        if (!t || asked++ < (opts.lateBy ?? 0)) throw Object.assign(new Error("Transaction not found."), { data: { error: "txnNotFound" } });
        const shown = opts.change ? opts.change(t) : t;
        return { result: { ...shown, validated: true, meta: shown.meta ?? { TransactionResult: "tesSUCCESS" } } };
      }) as unknown as Client["request"],
    },
  };
}
const fast = { ...baseOpts, readAttempts: 3, readRetryMs: 1 };

describe("XrplAdapter", () => {
  it("rejects payloads over the limit (SR2)", async () => {
    const { client } = fakeClient();
    const adapter = new XrplAdapter(baseOpts, client);
    await expect(adapter.store("id", "x".repeat(513))).rejects.toBeInstanceOf(PayloadTooLargeError);
  });

  it("returns the reference only when the transaction is validated with tesSUCCESS (SR9)", async () => {
    const { client } = fakeClient();
    const ref = await new XrplAdapter(baseOpts, client).store("id-1", "hello");
    expect(ref.chain).toBe("xrpl");
    expect(ref.txHash).toMatch(/^[0-9A-F]{64}$/);
  });

  it("fails if the transaction is not successful", async () => {
    const { client } = fakeClient({ result: "tecUNFUNDED_PAYMENT" });
    await expect(new XrplAdapter(baseOpts, client).store("id-1", "hello")).rejects.toThrow(/tecUNFUNDED_PAYMENT/);
  });

  it("finds a record in the account history without the local store", async () => {
    const { client, txs } = fakeClient();
    const adapter = new XrplAdapter(baseOpts, client);
    // Simulate a validated transaction of the API account with a record memo.
    const { encodeRecordMemo } = await import("../src/adapters/xrplMemo.js");
    txs.set("H1", { hash: "H1", Account: api.classicAddress, Memos: [encodeRecordMemo("id-9", "data")], ledger_index: 12 });
    const found = await adapter.get("id-9");
    expect(found?.payload).toBe("data");
    expect(found?.ref?.txHash).toBe("H1");
  });

  it("ignores records written by other accounts (SR12)", async () => {
    const { client, txs } = fakeClient();
    const adapter = new XrplAdapter(baseOpts, client);
    const { encodeRecordMemo } = await import("../src/adapters/xrplMemo.js");
    txs.set("H2", { hash: "H2", Account: dest.classicAddress, Memos: [encodeRecordMemo("id-9", "fake")], ledger_index: 12 });
    expect(await adapter.get("id-9")).toBeNull();
  });

  it("finds the anchor of a record written by the API account, and only that one (SR11, SR12)", async () => {
    const { client, txs } = fakeClient();
    const adapter = new XrplAdapter(baseOpts, client);
    const { encodeAnchorMemo, encodeRecordMemo } = await import("../src/adapters/xrplMemo.js");
    const data = { hash: "c".repeat(64), id: "id-7", evmChainId: 1449000, contract: "0x6fBc2efeb952602f8447640d27Ec145c8Bb83701", evmTx: "0x" + "d".repeat(64) };
    txs.set("F1", { hash: "F1", Account: dest.classicAddress, Memos: [encodeAnchorMemo({ ...data, hash: "e".repeat(64) })], ledger_index: 11 });
    txs.set("R1", { hash: "R1", Account: api.classicAddress, Memos: [encodeRecordMemo("id-7", "not an anchor")], ledger_index: 12 });
    txs.set("A1", { hash: "A1", Account: api.classicAddress, Memos: [encodeAnchorMemo(data)], ledger_index: 13 });
    const found = await adapter.getAnchor("id-7");
    expect(found?.data.hash).toBe(data.hash);
    expect(found?.ref.txHash).toBe("A1");
    expect(await adapter.getAnchor("other")).toBeNull();
  });

  it("ignores a failed transaction of the API account, even if it is in a validated ledger (SR9)", async () => {
    const { client, txs } = fakeClient();
    const adapter = new XrplAdapter(baseOpts, client);
    const { encodeRecordMemo } = await import("../src/adapters/xrplMemo.js");
    txs.set("F9", { hash: "F9", Account: api.classicAddress, Memos: [encodeRecordMemo("id-5", "data")], ledger_index: 12, meta: { TransactionResult: "tecUNFUNDED_PAYMENT" } });
    expect(await adapter.get("id-5")).toBeNull();
    expect(await adapter.get("id-5", { chain: "xrpl", txHash: "F9", position: 12 })).toBeNull();
  });

  it("rejects a payload that fits in 512 bytes but not once encoded in the memo (SR2)", async () => {
    const { client } = fakeClient();
    await expect(new XrplAdapter(baseOpts, client).store("id", '"'.repeat(512))).rejects.toThrow(/once encoded in the memo/);
  });

  it("sends the transactions one after another (no repeated sequence numbers)", async () => {
    const { client } = fakeClient();
    let active = 0;
    let maxActive = 0;
    const realSubmit = client.submitAndWait.bind(client);
    (client as unknown as { submitAndWait: typeof client.submitAndWait }).submitAndWait = (async (...args: Parameters<typeof client.submitAndWait>) => {
      active++;
      maxActive = Math.max(maxActive, active);
      await new Promise((r) => setTimeout(r, 5));
      const res = await realSubmit(...args);
      active--;
      return res;
    }) as typeof client.submitAndWait;
    const adapter = new XrplAdapter(baseOpts, client);
    await Promise.all([adapter.store("a", "1"), adapter.store("b", "2"), adapter.store("c", "3")]);
    expect(maxActive).toBe(1);
  });

  it("reports the status and the balance of the API account", async () => {
    const { client } = fakeClient();
    const s = await new XrplAdapter(baseOpts, client).status();
    expect(s).toMatchObject({ chain: "xrpl", connected: true, balance: "25" });
  });
});

describe("walletFromSeed", () => {
  it("uses secp256k1 for classic seeds (genesis account of a stand-alone ledger)", async () => {
    const { walletFromSeed } = await import("../src/adapters/xrpl.js");
    expect(walletFromSeed("snoPBrXtMeMyMHUVTgbuqAfg1SUTb").classicAddress).toBe("rHb9CJAWyB4rj91VRWn96DkukG4bwdtyTh");
  });
  it("keeps Ed25519 seeds", async () => {
    const { walletFromSeed } = await import("../src/adapters/xrpl.js");
    expect(walletFromSeed(api.seed!).classicAddress).toBe(api.classicAddress);
  });

  describe("witness nodes (SR7)", () => {
    it("reports a record as stored only when a witness confirms its transaction", async () => {
      const { client, txs } = fakeClient();
      const ref = await new XrplAdapter(fast, client, [witness(txs)]).store("id-1", "hello");
      expect(txs.has(ref.txHash)).toBe(true);
    });
    it("rejects the transaction when a witness gives a different answer (a lying node)", async () => {
      const { client, txs } = fakeClient();
      const { encodeRecordMemo } = await import("../src/adapters/xrplMemo.js");
      const liar = witness(txs, { change: (t) => ({ ...t, Memos: [encodeRecordMemo("id-1", "something else")] }) });
      await expect(new XrplAdapter(fast, client, [liar]).store("id-1", "hello")).rejects.toBeInstanceOf(IntegrityError);
    });
    it("rejects a record read from a node whose answer a witness does not confirm", async () => {
      const { client, txs } = fakeClient();
      const { encodeRecordMemo } = await import("../src/adapters/xrplMemo.js");
      txs.set("H1", { hash: "H1", Account: api.classicAddress, Memos: [encodeRecordMemo("id-9", "data")], ledger_index: 12 });
      const liar = witness(txs, { change: (t) => ({ ...t, meta: { TransactionResult: "tecUNFUNDED_PAYMENT" } }) });
      await expect(new XrplAdapter(fast, client, [liar]).get("id-9")).rejects.toBeInstanceOf(IntegrityError);
    });
    it("waits for a witness that is behind", async () => {
      const { client, txs } = fakeClient();
      await expect(new XrplAdapter(fast, client, [witness(txs, { lateBy: 2 })]).store("id-1", "hello")).resolves.toMatchObject({ chain: "xrpl" });
    });
    it("fails closed when no witness can confirm", async () => {
      const { client, txs } = fakeClient();
      await expect(new XrplAdapter(fast, client, [witness(txs, { down: true })]).store("id-1", "hello")).rejects.toBeInstanceOf(WitnessUnavailableError);
    });
    it("is enough that one witness confirms, if the others do not answer", async () => {
      const { client, txs } = fakeClient();
      await expect(new XrplAdapter(fast, client, [witness(txs, { down: true }), witness(txs)]).store("id-1", "hello")).resolves.toBeDefined();
    });
    it("does not use witnesses in stand-alone mode and reports them in the status", async () => {
      const { client, txs } = fakeClient();
      expect(new XrplAdapter({ ...fast, standalone: true }, client, [witness(txs)]).witnessCount).toBe(0);
      const s = await new XrplAdapter(fast, client, [witness(txs), witness(txs, { down: true })]).status();
      expect(s).toMatchObject({ witnesses: 2, witnessesUp: 1 });
    });
  });
});
