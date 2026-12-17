import { describe, expect, it } from "vitest";
import { Interface, Wallet, keccak256, toUtf8Bytes } from "ethers";
import { EvmAdapter, IntegrityError, RECORD_STORE_ABI, WitnessUnavailableError, recordKey, type EvmAdapterOptions, type EvmWitness, type ProviderLike, type ReceiptLike, type RecordStoreLike } from "../src/adapters/evm.js";
import { PayloadTooLargeError } from "../src/adapters/xrpl.js";
import { sha256Hex } from "../src/domain/hash.js";

const iface = new Interface(RECORD_STORE_ABI);
const CONTRACT = "0x5FbDB2315678afecb367f032d93F642f64180aa3";
const OTHER_CONTRACT = "0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512";
const account = Wallet.createRandom();

function eventLog(address: string, id: string, payload: string) {
  const { topics, data } = iface.encodeEventLog(iface.getEvent("RecordStored")!, [recordKey(id), "0x" + sha256Hex(payload)]);
  return { address, topics, data };
}

/** Fake chain: a contract that keeps records in memory and a provider that returns its receipts and logs. */
function fakeChain(opts: { chainId?: bigint; status?: number; eventFrom?: string; tamper?: boolean; noContract?: boolean } = {}) {
  const records = new Map<string, string>();
  const receipts = new Map<string, ReceiptLike>();
  const storedIn = new Map<string, number>();
  let block = 100;
  /** Timestamp of a block: two blocks per second, so some blocks share a timestamp, as in seconds on a real chain. */
  const timeOf = (n: number) => 1_765_000_000 + Math.floor(n / 2);
  const contract: RecordStoreLike = {
    async store(key, payload) {
      if (records.has(key)) throw new Error("RecordAlreadyExists");
      const hash = keccak256(toUtf8Bytes(`tx-${receipts.size}`));
      return {
        hash,
        wait: async () => {
          block++;
          const id = [...pending.entries()].find(([, k]) => k === key)?.[0] ?? "";
          const receipt: ReceiptLike = {
            hash,
            status: opts.status ?? 1,
            blockNumber: block,
            logs: [eventLog(opts.eventFrom ?? CONTRACT, id, opts.tamper ? payload + "x" : payload)],
          };
          if (receipt.status === 1) {
            records.set(key, payload);
            storedIn.set(key, block);
          }
          receipts.set(hash, receipt);
          return receipt;
        },
      };
    },
    async get(key) {
      const p = records.get(key);
      return [p ?? "", p ? BigInt(timeOf(storedIn.get(key)!)) : 0n, p !== undefined];
    },
  };
  const pending = new Map<string, string>();
  const provider: ProviderLike = {
    getNetwork: async () => ({ chainId: opts.chainId ?? 31337n }),
    getBlockNumber: async () => block,
    getBlock: async (n) => (n <= block ? { timestamp: timeOf(n) } : null),
    getCode: async (a) => (opts.noContract || a.toLowerCase() !== CONTRACT.toLowerCase() ? "0x" : "0x6080"),
    getBalance: async () => 5n * 10n ** 18n,
    getTransactionReceipt: async (h) => receipts.get(h) ?? null,
    getLogs: async (f) =>
      [...receipts.values()].flatMap((r) =>
        r.logs
          .filter((l) => l.address.toLowerCase() === f.address.toLowerCase() && l.topics[1] === f.topics[1])
          .map((l) => ({ ...l, transactionHash: r.hash, blockNumber: r.blockNumber })),
      ),
  };
  /** Registers the identifier of a key, so that the fake contract can build the event like the real one. */
  const track = (id: string) => pending.set(id, recordKey(id));
  return { contract, provider, track, records, timeOf };
}

const baseOpts = { rpcUrl: "http://localhost:8545", privateKey: account.privateKey, chainId: 31337, contractAddress: CONTRACT, maxPayloadBytes: 4096 };

function adapterWith(chain: ReturnType<typeof fakeChain>, opts: Partial<EvmAdapterOptions> = {}, witnesses?: EvmWitness[]) {
  return new EvmAdapter({ ...baseOpts, ...opts }, { provider: chain.provider, contract: chain.contract, address: account.address, witnesses });
}

/**
 * Fake witness node (SR7): it reads the same chain as the main node, but it can lie (a different
 * record or a receipt without the event), be behind for some attempts, be down or be on another chain.
 */
function witness(chain: ReturnType<typeof fakeChain>, opts: { forgedRecord?: boolean; noEvent?: boolean; lateBy?: number; down?: boolean; hang?: boolean; chainId?: bigint } = {}): EvmWitness {
  let asked = 0;
  const late = () => asked++ < (opts.lateBy ?? 0);
  return {
    name: "witness.example",
    chainId: async () => {
      if (opts.down) throw new Error("connection refused");
      return opts.chainId ?? 31337n;
    },
    provider: {
      getTransactionReceipt: async (h) => {
        if (opts.down) throw new Error("connection refused");
        if (opts.hang) return new Promise(() => {});
        const r = await chain.provider.getTransactionReceipt(h);
        if (!r || late()) return null;
        return opts.noEvent ? { ...r, logs: [] } : r;
      },
    },
    contract: {
      get: async (key) => {
        if (opts.down) throw new Error("connection refused");
        const [p, t, e] = await chain.contract.get(key);
        if (!e || late()) return ["", 0n, false];
        return [opts.forgedRecord ? "forged" : p, t, e];
      },
    },
  };
}
const fast = { readAttempts: 3, readRetryMs: 1 };

describe("EvmAdapter", () => {
  it("uses the Keccak-256 hash of the identifier as the key of the record", () => {
    expect(recordKey("abc")).toBe(keccak256(toUtf8Bytes("abc")));
  });

  it("rejects payloads over the limit (SR2)", async () => {
    const chain = fakeChain();
    await expect(adapterWith(chain).store("a", "x".repeat(4097))).rejects.toBeInstanceOf(PayloadTooLargeError);
  });

  it("refuses to work with a node of another chain", async () => {
    const chain = fakeChain({ chainId: 1n });
    chain.track("a");
    await expect(adapterWith(chain).store("a", "{}")).rejects.toThrow(/chain 1/);
  });

  it("refuses to work when there is no contract at the configured address", async () => {
    const chain = fakeChain({ noContract: true });
    chain.track("a");
    await expect(adapterWith(chain).store("a", "{}")).rejects.toThrow(/no contract/);
    expect((await adapterWith(fakeChain({ noContract: true })).status()).connected).toBe(false);
  });

  it("stores a record and returns the reference of the transaction (SR9)", async () => {
    const chain = fakeChain();
    chain.track("rec-1");
    const ref = await adapterWith(chain).store("rec-1", '{"a":1}');
    expect(ref).toMatchObject({ chain: "evm", position: 101, chainId: 31337, contractAddress: CONTRACT });
  });

  it("fails if the transaction reverted", async () => {
    const chain = fakeChain({ status: 0 });
    chain.track("rec-1");
    await expect(adapterWith(chain).store("rec-1", "{}")).rejects.toThrow(/failed/);
  });

  it("does not accept an event emitted by another contract (SR8)", async () => {
    const chain = fakeChain({ eventFrom: OTHER_CONTRACT });
    chain.track("rec-1");
    await expect(adapterWith(chain).store("rec-1", "{}")).rejects.toBeInstanceOf(IntegrityError);
  });

  it("detects an event whose hash does not match the payload", async () => {
    const chain = fakeChain({ tamper: true });
    chain.track("rec-1");
    await expect(adapterWith(chain).store("rec-1", "{}")).rejects.toBeInstanceOf(IntegrityError);
  });

  it("reads a record with its reference and without it", async () => {
    const chain = fakeChain();
    chain.track("rec-1");
    const adapter = adapterWith(chain);
    const ref = await adapter.store("rec-1", '{"a":1}');
    expect((await adapter.get("rec-1", ref))?.payload).toBe('{"a":1}');
    const found = await adapter.get("rec-1");
    expect(found?.payload).toBe('{"a":1}');
    expect(found?.ref?.txHash).toBe(ref.txHash);
    expect(await adapter.get("unknown")).toBeNull();
  });

  it("retries a read with reference when the node is still behind", async () => {
    const chain = fakeChain();
    chain.track("rec-1");
    const adapter = adapterWith(chain, { readRetryMs: 1 } as never);
    const ref = await adapter.store("rec-1", '{"a":1}');
    const realGet = chain.contract.get;
    let calls = 0;
    chain.contract.get = async (key) => (++calls < 3 ? ["", 0n, false] : realGet(key));
    expect((await adapter.get("rec-1", ref))?.payload).toBe('{"a":1}');
    expect(calls).toBe(3);
  });

  it("retries the search of the event when the logs of the node are behind", async () => {
    const chain = fakeChain();
    chain.track("rec-1");
    const adapter = adapterWith(chain, { readRetryMs: 1 } as never);
    const ref = await adapter.store("rec-1", "{}");
    const realGetLogs = chain.provider.getLogs;
    let calls = 0;
    chain.provider.getLogs = async (f) => (++calls < 3 ? [] : realGetLogs(f));
    expect((await adapter.get("rec-1"))?.ref?.txHash).toBe(ref.txHash);
    expect(calls).toBe(3);
  });

  it("splits the search of the event into ranges accepted by the node", async () => {
    const chain = fakeChain();
    chain.track("rec-1");
    const adapter = adapterWith(chain, { logsBlockRange: 10 });
    const ref = await adapter.store("rec-1", "{}");
    chain.provider.getBlockNumber = async () => 35;
    chain.provider.getBlock = async () => null; // the fast search fails, so the slow one is used
    const realGetLogs = chain.provider.getLogs;
    const ranges: Array<[number, number | "latest"]> = [];
    chain.provider.getLogs = async (f) => {
      ranges.push([f.fromBlock, f.toBlock]);
      if (f.toBlock === "latest" || Number(f.toBlock) - f.fromBlock >= 10) throw new Error("maximum [from, to] blocks distance: 10");
      return f.fromBlock <= 30 && 30 <= Number(f.toBlock) ? realGetLogs(f) : [];
    };
    expect((await adapter.get("rec-1"))?.ref?.txHash).toBe(ref.txHash);
    expect(ranges).toEqual([[0, 9], [10, 19], [20, 29], [30, 35]]);
  });

  it("finds the event with a binary search on the timestamp of the record", async () => {
    const chain = fakeChain();
    chain.track("rec-1");
    const adapter = adapterWith(chain, { fromBlock: 0, logsBlockRange: 10000 });
    const ref = await adapter.store("rec-1", "{}"); // stored in block 101
    chain.provider.getBlockNumber = async () => 450_000; // the chain has grown a lot since then
    chain.provider.getBlock = async (n) => ({ timestamp: chain.timeOf(n) });
    const realGetBlock = chain.provider.getBlock;
    const realGetLogs = chain.provider.getLogs;
    let blocks = 0;
    const ranges: Array<[number, number | "latest"]> = [];
    chain.provider.getBlock = async (n) => (blocks++, realGetBlock(n));
    chain.provider.getLogs = async (f) => {
      ranges.push([f.fromBlock, f.toBlock]);
      return realGetLogs(f);
    };
    expect((await adapter.get("rec-1"))?.ref?.txHash).toBe(ref.txHash);
    expect(blocks).toBeLessThanOrEqual(21); // about log2(450,000) = 19, instead of 45 ranges of logs
    expect(ranges).toHaveLength(1);
    // Blocks 100 and 101 share the timestamp: the search starts at the first one and covers both.
    expect(ranges[0]).toEqual([100, 10099]);
  });

  it("uses the slow search if the fast one does not find the event", async () => {
    const chain = fakeChain();
    chain.track("rec-1");
    const adapter = adapterWith(chain, { readRetryMs: 1 } as never);
    const ref = await adapter.store("rec-1", "{}");
    const realGetLogs = chain.provider.getLogs;
    let calls = 0;
    chain.provider.getLogs = async (f) => (++calls === 1 ? [] : realGetLogs(f));
    expect((await adapter.get("rec-1"))?.ref?.txHash).toBe(ref.txHash);
    expect(calls).toBe(2);
  });

  it("does not return a record whose event is not found (T24)", async () => {
    const chain = fakeChain();
    chain.track("rec-1");
    const adapter = adapterWith(chain, { readRetryMs: 1, readAttempts: 2 } as never);
    await adapter.store("rec-1", "{}");
    chain.provider.getLogs = async () => []; // a node with incomplete logs
    await expect(adapter.get("rec-1")).rejects.toThrow(/no RecordStored event.*T24/);
  });

  it("reports an error if a referenced record never appears", async () => {
    const chain = fakeChain();
    chain.track("rec-1");
    const adapter = adapterWith(chain, { readRetryMs: 1, readAttempts: 2 } as never);
    const ref = await adapter.store("rec-1", "{}");
    chain.contract.get = async () => ["", 0n, false];
    await expect(adapter.get("rec-1", ref)).rejects.toBeInstanceOf(IntegrityError);
  });

  it("rejects a reference that points to another contract (SR8)", async () => {
    const chain = fakeChain();
    chain.track("rec-1");
    const adapter = adapterWith(chain);
    const ref = await adapter.store("rec-1", "{}");
    await expect(adapter.get("rec-1", { ...ref, contractAddress: OTHER_CONTRACT })).rejects.toBeInstanceOf(IntegrityError);
  });

  it("sends the writes one after another, even if two requests arrive at the same time", async () => {
    const chain = fakeChain();
    chain.track("a");
    chain.track("b");
    let active = 0;
    let maxActive = 0;
    const realStore = chain.contract.store;
    chain.contract.store = async (key, payload) => {
      active++;
      maxActive = Math.max(maxActive, active);
      const tx = await realStore(key, payload);
      return { hash: tx.hash, wait: async (c?: number) => { const r = await tx.wait(c); active--; return r; } };
    };
    const adapter = adapterWith(chain);
    await Promise.all([adapter.store("a", "{}"), adapter.store("b", "{}")]);
    expect(maxActive).toBe(1);
  });

  it("reports the status and the balance of the API account", async () => {
    const status = await adapterWith(fakeChain()).status();
    expect(status).toEqual({ chain: "evm", connected: true, latest: 100, balance: "5.0", witnesses: 0, witnessesUp: 0 });
  });

  describe("witness nodes (SR7)", () => {
    it("reports a record as stored only when a witness confirms its transaction", async () => {
      const chain = fakeChain();
      chain.track("rec-1");
      await expect(adapterWith(chain, fast, [witness(chain)]).store("rec-1", "{}")).resolves.toMatchObject({ chain: "evm" });
    });
    it("rejects a transaction whose event a witness does not see (a lying main node)", async () => {
      const chain = fakeChain();
      chain.track("rec-1");
      await expect(adapterWith(chain, fast, [witness(chain, { noEvent: true })]).store("rec-1", "{}")).rejects.toBeInstanceOf(IntegrityError);
    });
    it("rejects a record when a witness holds a different one", async () => {
      const chain = fakeChain();
      chain.track("rec-1");
      const ref = await adapterWith(chain, fast, [witness(chain)]).store("rec-1", '{"a":1}');
      const reader = adapterWith(chain, fast, [witness(chain, { forgedRecord: true })]);
      await expect(reader.get("rec-1", ref)).rejects.toBeInstanceOf(IntegrityError);
      await expect(reader.get("rec-1")).rejects.toBeInstanceOf(IntegrityError);
    });
    it("waits for a witness that is behind", async () => {
      const chain = fakeChain();
      chain.track("rec-1");
      await expect(adapterWith(chain, fast, [witness(chain, { lateBy: 2 })]).store("rec-1", "{}")).resolves.toBeDefined();
    });
    it("fails closed when no witness can confirm, and accepts one confirmation out of several witnesses", async () => {
      const chain = fakeChain();
      chain.track("rec-1");
      chain.track("rec-2");
      const a = adapterWith(chain, fast, [witness(chain), witness(chain, { down: true })]);
      await expect(a.store("rec-1", "{}")).resolves.toBeDefined();
      const b = adapterWith(chain, fast, [witness(chain, { lateBy: 100 })]);
      await expect(b.store("rec-2", "{}")).rejects.toBeInstanceOf(WitnessUnavailableError);
    });
    it("does not wait forever for a witness that does not answer", async () => {
      const chain = fakeChain();
      chain.track("rec-1");
      const a = adapterWith(chain, { ...fast, witnessTimeoutMs: 20 }, [witness(chain, { hang: true })]);
      await expect(a.store("rec-1", "{}")).rejects.toBeInstanceOf(WitnessUnavailableError);
    });
    it("refuses a witness of another chain", async () => {
      const chain = fakeChain();
      chain.track("rec-1");
      await expect(adapterWith(chain, fast, [witness(chain, { chainId: 1n })]).store("rec-1", "{}")).rejects.toThrow(/witness node .* chain 1/);
    });
    it("reports the witnesses in the status", async () => {
      const chain = fakeChain();
      const s = await adapterWith(chain, fast, [witness(chain), witness(chain, { down: true })]).status();
      expect(s).toMatchObject({ connected: true, witnesses: 2, witnessesUp: 1 });
    });
  });
});
