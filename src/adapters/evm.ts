import { Contract, Interface, JsonRpcProvider, Network, Wallet, formatEther, getAddress, keccak256, toUtf8Bytes } from "ethers";
import type { ChainAdapter, ChainStatus } from "./chain.js";
import type { TxRef } from "../domain/record.js";
import { payloadSize, sha256Hex } from "../domain/hash.js";
import { PayloadTooLargeError } from "./xrpl.js";
import { IntegrityError, WitnessUnavailableError } from "./errors.js";

export { IntegrityError, WitnessUnavailableError };

/** Interface of the RecordStore contract used by the API (contracts/src/RecordStore.sol). */
export const RECORD_STORE_ABI = [
  "function store(bytes32 id, string payload)",
  "function get(bytes32 id) view returns (string payload, uint64 timestamp, bool exists)",
  "function writer() view returns (address)",
  "event RecordStored(bytes32 indexed id, bytes32 contentHash)",
];
const iface = new Interface(RECORD_STORE_ABI);
const RECORD_STORED_TOPIC = iface.getEvent("RecordStored")!.topicHash;

/**
 * Key of a record in the contract. The API uses text identifiers (UUID) and the contract
 * uses bytes32 keys, so the key is the Keccak-256 hash of the identifier. Anyone can
 * compute it in the same way to find a record without the API.
 */
export function recordKey(id: string): string {
  return keccak256(toUtf8Bytes(id));
}

/** Minimal parts of a transaction receipt used by the adapter. */
export interface ReceiptLike {
  hash: string;
  status: number | null;
  blockNumber: number;
  logs: ReadonlyArray<{ address: string; topics: ReadonlyArray<string>; data: string }>;
}

/** Minimal parts of the provider (JSON-RPC node) used by the adapter, so that it can be replaced in tests. */
export interface ProviderLike {
  getNetwork(): Promise<{ chainId: bigint }>;
  getBlockNumber(): Promise<number>;
  /** Header of a block; only its timestamp (seconds) is used. */
  getBlock(block: number): Promise<{ timestamp: number } | null>;
  getCode(address: string): Promise<string>;
  getBalance(address: string): Promise<bigint>;
  getTransactionReceipt(hash: string): Promise<ReceiptLike | null>;
  getLogs(filter: { address: string; topics: Array<string | null>; fromBlock: number; toBlock: number | "latest" }): Promise<
    ReadonlyArray<{ address: string; topics: ReadonlyArray<string>; data: string; transactionHash: string; blockNumber: number }>
  >;
}

/** Minimal parts of the contract used by the adapter. */
export interface RecordStoreLike {
  store(id: string, payload: string): Promise<{ hash: string; wait(confirmations?: number): Promise<ReceiptLike | null> }>;
  get(id: string): Promise<[string, bigint, boolean]>;
}

/** A witness node (SR7): a node of another operator used to confirm the answers of the main node. */
export interface EvmWitness {
  /** Name used in messages and in the log (the host of its URL). */
  name: string;
  /** Chain identifier reported by the node itself (eth_chainId). */
  chainId(): Promise<bigint>;
  provider: Pick<ProviderLike, "getTransactionReceipt">;
  contract: Pick<RecordStoreLike, "get">;
}


export interface EvmAdapterOptions {
  rpcUrl: string;
  privateKey: string;
  chainId: number;
  contractAddress: string;
  maxPayloadBytes: number;
  /**
   * Blocks to wait after the block that includes the transaction. The XRPL EVM has
   * deterministic finality (CometBFT), so one block is enough; Anvil confirms immediately.
   */
  confirmations?: number;
  /** First block searched when a record is looked up without the reference of its transaction (deployment block). */
  fromBlock?: number;
  /**
   * Largest range of blocks asked in one eth_getLogs call. Public nodes limit it (the XRPL EVM
   * Testnet node answers "maximum [from, to] blocks distance: 10000"), so the search is split.
   */
  logsBlockRange?: number;
  /**
   * Attempts to read a record that should exist because its transaction is known. Public RPC
   * endpoints are served by several nodes, and a node that is a few blocks behind can still
   * answer that the record does not exist just after it was stored.
   */
  readAttempts?: number;
  /** Wait between those attempts, in milliseconds. */
  readRetryMs?: number;
  /** URLs of witness nodes of other operators (SR7). Empty: only the main node is used. */
  witnessUrls?: string[];
  /** Maximum time to wait for one answer of a witness, in milliseconds (default 10 s). */
  witnessTimeoutMs?: number;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Rejects if the promise does not settle within the given time. */
function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout;
  return Promise.race([p, new Promise<T>((_, reject) => (timer = setTimeout(() => reject(new Error(`no answer in ${ms} ms`)), ms)))]).finally(() =>
    clearTimeout(timer),
  );
}



/**
 * Adapter of the EVM chain (FR2). Records are stored in the RecordStore contract of the API,
 * which emits an event with the SHA-256 hash of each payload.
 */
export class EvmAdapter implements ChainAdapter {
  readonly name = "evm" as const;
  private readonly provider: ProviderLike;
  private readonly contract: RecordStoreLike;
  private readonly contractAddress: string;
  private readonly address: string;
  private networkChecked = false;
  /** Writes are sent one after another, so that two transactions never get the same nonce. */
  private writeQueue: Promise<unknown> = Promise.resolve();

  private readonly witnesses: EvmWitness[];
  private readonly checkedWitnesses = new Set<EvmWitness>();

  constructor(
    private readonly opts: EvmAdapterOptions,
    deps?: { provider: ProviderLike; contract: RecordStoreLike; address: string; witnesses?: EvmWitness[] },
  ) {
    this.contractAddress = getAddress(opts.contractAddress);
    if (deps) {
      this.provider = deps.provider;
      this.contract = deps.contract;
      this.address = getAddress(deps.address);
      this.witnesses = deps.witnesses ?? [];
    } else {
      // Witnesses only read: they get a provider and a read-only instance of the contract.
      this.witnesses = (opts.witnessUrls ?? []).map((url) => {
        // The network is given, so that ethers.js does not wait forever to detect it if the node
        // does not answer, and requests are not batched, because some public nodes do not accept batches.
        const provider = new JsonRpcProvider(url, Network.from(opts.chainId), { staticNetwork: true, batchMaxCount: 1, cacheTimeout: -1 });
        return {
          name: new URL(url).host,
          chainId: async () => BigInt((await provider.send("eth_chainId", [])) as string),
          provider: provider as unknown as EvmWitness["provider"],
          contract: new Contract(this.contractAddress, RECORD_STORE_ABI, provider) as unknown as EvmWitness["contract"],
        };
      });
      // ethers.js shares identical requests made within 250 ms. For the nonce of the account
      // this returns a stale value when two writes are close in time ("nonce too low"), so the
      // cache is disabled.
      const provider = new JsonRpcProvider(opts.rpcUrl, undefined, { cacheTimeout: -1 });
      const wallet = new Wallet(opts.privateKey, provider);
      this.provider = provider as unknown as ProviderLike;
      this.contract = new Contract(this.contractAddress, RECORD_STORE_ABI, wallet) as unknown as RecordStoreLike;
      this.address = wallet.address;
    }
  }

  /** Public address of the API account (to be published, SR12). */
  get accountAddress(): string {
    return this.address;
  }

  /** Checks once that the node belongs to the configured chain, so that nothing is sent to a wrong network. */
  private async checkNetwork(): Promise<void> {
    if (this.networkChecked) return;
    const { chainId } = await this.provider.getNetwork();
    if (Number(chainId) !== this.opts.chainId) {
      throw new Error(`The node is on chain ${chainId}, but the configuration expects chain ${this.opts.chainId}`);
    }
    // A transaction to an address without code succeeds without doing anything, so the
    // address of the contract is checked too (for example, after a local chain is restarted).
    const code = await this.provider.getCode(this.contractAddress);
    if (!code || code === "0x") {
      throw new Error(`There is no contract at ${this.contractAddress} on chain ${chainId}: deploy RecordStore and update EVM_CONTRACT_ADDRESS`);
    }
    this.networkChecked = true;
  }

  /** Number of witness nodes configured (shown in the status, SR7). */
  get witnessCount(): number {
    return this.witnesses.length;
  }

  /**
   * Asks the witness nodes to confirm an answer of the main node (SR7; threats T14 and T21).
   * A witness that does not have the data yet (an outdated node) is asked again; a witness that
   * gives a different answer is a conflict, and the data is not accepted. At least one witness
   * must confirm: if none can, the operation fails (fail closed). Without witnesses, nothing is checked.
   */
  private async confirmWithWitnesses(what: string, check: (w: EvmWitness) => Promise<"agree" | "missing" | string>): Promise<void> {
    if (this.witnesses.length === 0) return;
    // The witnesses are asked in parallel. Each one gives "agree", a conflict (an error), or no vote.
    const votes = await Promise.all(this.witnesses.map((w) => this.askWitness(w, what, check)));
    if (!votes.includes("agree")) throw new WitnessUnavailableError(`No witness node could confirm ${what} (SR7)`);
  }

  /**
   * Asks one witness. If it does not have the data yet (an outdated node), it is asked again;
   * if it does not answer at all (down or too slow), it gives no vote and is not asked again, so
   * that a witness that is down does not delay the operation. A different answer is a conflict.
   */
  private async askWitness(w: EvmWitness, what: string, check: (w: EvmWitness) => Promise<"agree" | "missing" | string>): Promise<"agree" | "none"> {
    const timeout = this.opts.witnessTimeoutMs ?? 10_000;
    for (let i = 0; i < (this.opts.readAttempts ?? 10); i++) {
      if (i > 0) await sleep(this.opts.readRetryMs ?? 1000);
      let answer: string;
      try {
        // A witness must be a node of the same chain; otherwise its answers cannot be compared.
        // This is checked when it first answers, so that a witness that is down does not stop the API.
        if (!this.checkedWitnesses.has(w)) {
          const chainId = await withTimeout(w.chainId(), timeout);
          if (Number(chainId) !== this.opts.chainId) throw new IntegrityError(`The witness node ${w.name} is on chain ${chainId}, not on chain ${this.opts.chainId} (SR7)`);
          this.checkedWitnesses.add(w);
        }
        answer = await withTimeout(check(w), timeout);
      } catch (e) {
        if (e instanceof IntegrityError) throw e;
        return "none"; // not reachable or too slow: no vote
      }
      if (answer === "agree") return "agree";
      if (answer !== "missing") throw new IntegrityError(`The witness node ${w.name} does not confirm ${what}: ${answer} (SR7)`);
    }
    return "none";
  }


  /** Checks on the witnesses that a transaction of the API contract succeeded with the expected event. */
  private confirmTransaction(id: string, payload: string, txHash: string): Promise<void> {
    return this.confirmWithWitnesses(`transaction ${txHash}`, async (w) => {
      const receipt = await w.provider.getTransactionReceipt(txHash);
      if (!receipt) return "missing";
      if (receipt.status !== 1) return "the transaction failed";
      try {
        this.checkEvent(receipt.logs, id, payload, txHash);
      } catch (e) {
        return e instanceof Error ? e.message : String(e);
      }
      return "agree";
    });
  }

  /** Checks on the witnesses that the contract holds the same payload for this record. */
  private confirmRecord(id: string, payload: string): Promise<void> {
    return this.confirmWithWitnesses(`record ${id}`, async (w) => {
      const [wPayload, , exists] = await w.contract.get(recordKey(id));
      if (!exists) return "missing";
      return wPayload === payload ? "agree" : "the record in the contract is different";
    });
  }

  async store(id: string, payload: string): Promise<TxRef> {
    const run = this.writeQueue.then(() => this.storeNow(id, payload));
    this.writeQueue = run.catch(() => undefined);
    return run;
  }

  private async storeNow(id: string, payload: string): Promise<TxRef> {
    const size = payloadSize(payload);
    if (size > this.opts.maxPayloadBytes) throw new PayloadTooLargeError(size, this.opts.maxPayloadBytes);
    await this.checkNetwork();

    const tx = await this.contract.store(recordKey(id), payload);
    // wait() returns when the transaction is included in a block, and throws if it reverted.
    const receipt = await tx.wait(this.opts.confirmations ?? 1);
    if (!receipt || receipt.status !== 1) {
      throw new Error(`EVM transaction ${tx.hash} failed or was not included in a block`);
    }
    // The record is only reported as stored if the event of the API contract carries the expected hash (SR8).
    this.checkEvent(receipt.logs, id, payload, tx.hash);
    // Before the record is reported as stored (and anchored), a witness must confirm the
    // transaction, so that a lying main node cannot make the API anchor something that does not exist.
    await this.confirmTransaction(id, payload, tx.hash);
    return this.ref(tx.hash, receipt.blockNumber);
  }

  /**
   * Reads a record from the contract. With the reference of its transaction, it also checks
   * that the event of that transaction comes from the API contract and carries the hash of
   * the payload. Without it, it looks for the event in the logs of the contract; if the event is
   * not found, the read fails (IntegrityError) instead of returning a payload that is not checked.
   */
  async get(id: string, ref?: TxRef): Promise<{ payload: string; ref?: TxRef } | null> {
    await this.checkNetwork();
    // With a reference the record is known to exist, so a negative answer is retried (see readAttempts).
    const attempts = ref ? (this.opts.readAttempts ?? 10) : 1;
    let payload = "";
    let timestamp = 0n;
    let exists = false;
    for (let i = 0; i < attempts && !exists; i++) {
      if (i > 0) await sleep(this.opts.readRetryMs ?? 1000);
      [payload, timestamp, exists] = await this.contract.get(recordKey(id));
    }
    if (!exists) {
      if (ref) throw new IntegrityError(`Record ${id} not found in the contract, although transaction ${ref.txHash} is referenced`);
      return null;
    }

    if (ref) {
      if (ref.chainId !== undefined && ref.chainId !== this.opts.chainId) {
        throw new IntegrityError(`Reference points to chain ${ref.chainId}, not to chain ${this.opts.chainId}`);
      }
      if (ref.contractAddress && getAddress(ref.contractAddress) !== this.contractAddress) {
        throw new IntegrityError(`Reference points to contract ${ref.contractAddress}, not to the API contract (SR8)`);
      }
      const receipt = await this.provider.getTransactionReceipt(ref.txHash);
      if (!receipt || receipt.status !== 1) throw new IntegrityError(`Transaction ${ref.txHash} not found or failed`);
      this.checkEvent(receipt.logs, id, payload, ref.txHash);
      await this.confirmRecord(id, payload);
      await this.confirmTransaction(id, payload, ref.txHash);
      return { payload, ref: this.ref(ref.txHash, receipt.blockNumber) };
    }

    // The record exists in the contract, so its event exists too. A node that is behind can
    // still return no logs just after the record was stored, so the search is retried.
    const log = (await this.findEventByTime(id, Number(timestamp))) ?? (await this.findEvent(id));
    // The contract always emits the event when it stores a record, so a record without its event
    // means that the node does not answer correctly (it invents the record, or its logs are
    // incomplete). The payload is not returned without the hash of the event (T24, fail closed).
    if (!log) throw new IntegrityError(`Record ${id} is in the contract, but no RecordStored event of the API contract was found for it (T24)`);
    this.checkEvent([log], id, payload, log.transactionHash);
    await this.confirmRecord(id, payload);
    await this.confirmTransaction(id, payload, log.transactionHash);
    return { payload, ref: this.ref(log.transactionHash, log.blockNumber) };
  }

  /**
   * Fast search of the RecordStored event of a record, with the timestamp that the contract
   * stores for it (the timestamp of the block that includes its transaction). Block times only
   * grow (CometBFT, "BFT Time"), so a binary search finds the first block with that timestamp in
   * about log2(blocks) requests; one eth_getLogs from there finds the event. In seconds several
   * blocks can share a timestamp, so the logs are read from the first one, over one whole range.
   * Returns undefined if the event is not found or the node fails: the caller then uses findEvent.
   * The answer is not trusted either way: the event is checked and confirmed by the witnesses.
   */
  private async findEventByTime(id: string, timestamp: number): Promise<Awaited<ReturnType<ProviderLike["getLogs"]>>[number] | undefined> {
    if (!timestamp) return undefined;
    try {
      const time = async (n: number) => {
        const block = await this.provider.getBlock(n);
        if (!block) throw new Error(`block ${n} not found`);
        return block.timestamp;
      };
      const latest = await this.provider.getBlockNumber();
      let low = this.opts.fromBlock ?? 0;
      let high = latest;
      if ((await time(high)) < timestamp) return undefined; // the node is behind
      // First block whose timestamp is not earlier than the one of the record.
      while (low < high) {
        const mid = Math.floor((low + high) / 2);
        if ((await time(mid)) < timestamp) low = mid + 1;
        else high = mid;
      }
      const logs = await this.provider.getLogs({
        address: this.contractAddress,
        topics: [RECORD_STORED_TOPIC, recordKey(id)],
        fromBlock: low,
        toBlock: Math.min(low + (this.opts.logsBlockRange ?? 10000) - 1, latest),
      });
      return logs.find((l) => getAddress(l.address) === this.contractAddress);
    } catch {
      return undefined;
    }
  }

  /**
   * Slow search, used if the fast one fails: searches the RecordStored event of a record in the logs of the API contract, from the
   * deployment block, in ranges of at most logsBlockRange blocks. If it is not found, the search
   * is repeated over the last range only: a node that is behind may not have the newest logs yet.
   */
  private async findEvent(id: string): Promise<Awaited<ReturnType<ProviderLike["getLogs"]>>[number] | undefined> {
    const range = this.opts.logsBlockRange ?? 10000;
    const first = this.opts.fromBlock ?? 0;
    let from = first;
    for (let i = 0; i < (this.opts.readAttempts ?? 10); i++) {
      if (i > 0) await sleep(this.opts.readRetryMs ?? 1000);
      const latest = await this.provider.getBlockNumber();
      while (from <= latest) {
        const to = Math.min(from + range - 1, latest);
        const logs = await this.provider.getLogs({
          address: this.contractAddress,
          topics: [RECORD_STORED_TOPIC, recordKey(id)],
          fromBlock: from,
          toBlock: to,
        });
        const log = logs.find((l) => getAddress(l.address) === this.contractAddress);
        if (log) return log;
        from = to + 1;
      }
      from = Math.max(first, latest - range + 1);
    }
    return undefined;
  }

  /** Finds the RecordStored event of the API contract for this record and compares its hash with the payload. */
  private checkEvent(logs: ReceiptLike["logs"], id: string, payload: string, txHash: string): void {
    const key = recordKey(id).toLowerCase();
    for (const log of logs) {
      // Events emitted by any other contract are ignored, even if they look identical (SR8).
      if (getAddress(log.address) !== this.contractAddress) continue;
      if (log.topics[0] !== RECORD_STORED_TOPIC || log.topics[1]?.toLowerCase() !== key) continue;
      const parsed = iface.parseLog({ topics: [...log.topics], data: log.data });
      const contentHash = String(parsed!.args.contentHash).toLowerCase();
      if (contentHash !== "0x" + sha256Hex(payload)) {
        throw new IntegrityError(`The hash in the event of ${txHash} does not match the payload`);
      }
      return;
    }
    throw new IntegrityError(`No RecordStored event of the API contract for this record in ${txHash} (SR8)`);
  }

  private ref(txHash: string, blockNumber: number): TxRef {
    return { chain: "evm", txHash, position: blockNumber, chainId: this.opts.chainId, contractAddress: this.contractAddress };
  }

  async status(): Promise<ChainStatus> {
    try {
      await this.checkNetwork();
      const [latest, balance] = await Promise.all([this.provider.getBlockNumber(), this.provider.getBalance(this.address)]);
      const up = await Promise.all(this.witnesses.map((w) => withTimeout(w.chainId(), this.opts.witnessTimeoutMs ?? 10_000).then(() => true, () => false)));
      return { chain: "evm", connected: true, latest, balance: formatEther(balance), witnesses: this.witnesses.length, witnessesUp: up.filter(Boolean).length };
    } catch (e) {
      return { chain: "evm", connected: false, error: e instanceof Error ? e.message : String(e) };
    }
  }
}
