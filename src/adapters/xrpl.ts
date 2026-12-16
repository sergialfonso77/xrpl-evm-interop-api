import { Client, Wallet, decodeSeed, dropsToXrp, type ECDSA, type Payment, type TxResponse } from "xrpl";
import type { ChainAdapter, ChainStatus } from "./chain.js";
import type { TxRef } from "../domain/record.js";
import { IntegrityError, WitnessUnavailableError } from "./errors.js";
import { payloadSize } from "../domain/hash.js";
import {
  XRPL_MEMOS_MAX_BYTES,
  decodeAnchorMemo,
  decodeRecordMemo,
  encodeAnchorMemo,
  encodeRecordMemo,
  memoSizeBytes,
  type AnchorMemoData,
  type XrplMemo,
} from "./xrplMemo.js";

export interface XrplAdapterOptions {
  wsUrl: string;
  seed: string;
  /** Second account of the API that receives the minimal payments that carry the memos. */
  anchorDestination: string;
  maxPayloadBytes: number;
  /**
   * Stand-alone mode: ledgers only close when ledger_accept is called, so the adapter
   * closes the ledger itself after submitting a transaction. Only for local development.
   */
  standalone?: boolean;
  /** Maximum number of account_tx pages read when a record has to be found without the local store. */
  maxHistoryPages?: number;
  /** WebSocket URLs of witness nodes of other operators (SR7). Not used in stand-alone mode. */
  witnessUrls?: string[];
  /** Attempts to ask a witness that does not have a transaction yet, and wait between them (ms). */
  readAttempts?: number;
  readRetryMs?: number;
}

/** A witness node of the XRP Ledger (SR7): only its request method is used. */
export interface XrplWitness {
  name: string;
  client: Pick<Client, "request" | "isConnected" | "connect">;
}


/** The memos of a transaction in a form that can be compared (field order and letter case do not matter). */
function memoKey(memos: unknown): string {
  return ((memos as XrplMemo[] | undefined) ?? [])
    .map((m) => [m.Memo.MemoType, m.Memo.MemoFormat, m.Memo.MemoData].map((x) => (x ?? "").toUpperCase()).join("|"))
    .join(";");
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Creates a wallet from a seed, using the key algorithm encoded in the seed
 * (seeds starting with "sEd" are Ed25519; the others are secp256k1).
 */
export function walletFromSeed(seed: string): Wallet {
  const type = decodeSeed(seed).type;
  // ECDSA is a TypeScript enum; xrpl is CommonJS, so Node ESM cannot import it as a value.
  const algorithm = (type === "ed25519" ? "ed25519" : "ecdsa-secp256k1") as ECDSA;
  return Wallet.fromSeed(seed, { algorithm });
}

export class PayloadTooLargeError extends Error {
  constructor(size: number, max: number, message?: string) {
    super(message ?? `Payload of ${size} bytes exceeds the limit of ${max} bytes`);
    this.name = "PayloadTooLargeError";
  }
}

/**
 * Adapter of the XRP Ledger (FR1). Records are written in the Memos field of a minimal
 * payment from the account of the API to its second account.
 */
export class XrplAdapter implements ChainAdapter {
  readonly name = "xrpl" as const;
  private readonly client: Client;
  private readonly wallet: Wallet;
  /**
   * Transactions are sent one after another: each one takes the next sequence number of the
   * account, so two transactions prepared at the same time would get the same one.
   */
  private writeQueue: Promise<unknown> = Promise.resolve();

  private readonly witnesses: XrplWitness[];

  constructor(private readonly opts: XrplAdapterOptions, client?: Client, witnesses?: XrplWitness[]) {
    this.witnesses = opts.standalone
      ? []
      : (witnesses ?? (opts.witnessUrls ?? []).map((url) => ({ name: new URL(url).host, client: new Client(url) })));
    this.client = client ?? new Client(opts.wsUrl);
    this.wallet = walletFromSeed(opts.seed);
  }

  /** Public address of the API account (to be published, SR12). */
  get address(): string {
    return this.wallet.classicAddress;
  }

  async connect(): Promise<void> {
    if (!this.client.isConnected()) await this.client.connect();
  }

  async disconnect(): Promise<void> {
    if (this.client.isConnected()) await this.client.disconnect();
  }

  async store(id: string, payload: string): Promise<TxRef> {
    const size = payloadSize(payload);
    if (size > this.opts.maxPayloadBytes) throw new PayloadTooLargeError(size, this.opts.maxPayloadBytes);
    const memo = encodeRecordMemo(id, payload);
    // The payload is written inside a JSON text, where some characters (quotes, backslashes,
    // control characters) take more than one byte, so the encoded memo is checked too.
    if (memoSizeBytes(memo) > XRPL_MEMOS_MAX_BYTES) {
      throw new PayloadTooLargeError(
        size,
        this.opts.maxPayloadBytes,
        `Payload of ${size} bytes takes ${memoSizeBytes(memo)} bytes once encoded in the memo, over the limit of ${XRPL_MEMOS_MAX_BYTES} bytes of the Memos field (characters such as quotes count twice)`,
      );
    }
    return this.submitMemo(memo);
  }

  /**
   * Submits a payment that carries a memo and returns only when the transaction is in a
   * validated ledger with result tesSUCCESS (SR9). Also used for anchors in T3.4.
   */
  async submitMemo(memo: XrplMemo): Promise<TxRef> {
    const run = this.writeQueue.then(() => this.submitMemoNow(memo));
    this.writeQueue = run.catch(() => undefined);
    return run;
  }

  private async submitMemoNow(memo: XrplMemo): Promise<TxRef> {
    if (memoSizeBytes(memo) > XRPL_MEMOS_MAX_BYTES) {
      throw new PayloadTooLargeError(memoSizeBytes(memo), XRPL_MEMOS_MAX_BYTES);
    }
    await this.connect();
    const tx: Payment = {
      TransactionType: "Payment",
      Account: this.wallet.classicAddress,
      Destination: this.opts.anchorDestination,
      Amount: "1", // 1 drop: the payment is only used to carry the memo
      Memos: [memo],
    };
    const prepared = await this.client.autofill(tx);
    const signed = this.wallet.sign(prepared);

    let response: TxResponse;
    if (this.opts.standalone) {
      await this.client.submit(signed.tx_blob);
      await this.client.request({ command: "ledger_accept" } as never);
      response = await this.client.request({ command: "tx", transaction: signed.hash });
    } else {
      // submitAndWait returns when the transaction is validated or its LastLedgerSequence has passed.
      response = await this.client.submitAndWait(signed.tx_blob);
    }

    const result = response.result as unknown as {
      validated?: boolean;
      ledger_index?: number;
      meta?: { TransactionResult?: string } | string;
    };
    const txResult = typeof result.meta === "object" ? result.meta?.TransactionResult : undefined;
    if (!result.validated || txResult !== "tesSUCCESS") {
      throw new Error(`XRPL transaction ${signed.hash} not validated or failed (${txResult ?? "unknown"})`);
    }
    // A witness must confirm the transaction before it is reported as stored (SR7).
    await this.confirmWithWitnesses(signed.hash, memoKey([memo]));
    return { chain: "xrpl", txHash: signed.hash, position: result.ledger_index ?? 0 };
  }

  /**
   * Reads a record. With the reference of the transaction (from the local store) it reads
   * that transaction directly; without it, it searches the history of the API account,
   * which shows that records can be found without the local store.
   */
  async get(id: string, ref?: TxRef): Promise<{ payload: string; ref?: TxRef } | null> {
    const found = await this.findMemo(id, ref, (memo) => {
      const d = decodeRecordMemo(memo);
      return d && d.id === id ? d.payload : null;
    });
    return found ? { payload: found.data, ref: found.ref } : null;
  }

  /** Writes the anchor of a cross-chain record (FR5, SR11) and waits until it is validated (SR9). */
  async anchor(data: Omit<AnchorMemoData, "v" | "alg">): Promise<TxRef> {
    return this.submitMemo(encodeAnchorMemo(data));
  }

  /**
   * Finds the anchor of a record, written by the API account (SR12). Used to verify a record
   * and, before retrying a pending anchor, to avoid anchoring the same record twice.
   */
  async getAnchor(id: string, ref?: TxRef): Promise<{ data: AnchorMemoData; ref: TxRef } | null> {
    return this.findMemo(id, ref, (memo) => {
      const d = decodeAnchorMemo(memo);
      return d && d.id === id ? d : null;
    });
  }

  /** Finds a memo of the API account, by transaction hash or by searching the account history. */
  private async findMemo<T>(id: string, ref: TxRef | undefined, decode: (memo: XrplMemo) => T | null): Promise<{ data: T; ref: TxRef } | null> {
    await this.connect();
    if (ref?.txHash) {
      const res = await this.client.request({ command: "tx", transaction: ref.txHash });
      const found = this.extractMemo(res.result as never, decode);
      if (found) await this.confirmWithWitnesses(found.ref.txHash, memoKey(this.txOf(res.result as never).Memos));
      return found;
    }
    let marker: unknown = undefined;
    const maxPages = this.opts.maxHistoryPages ?? 10;
    for (let page = 0; page < maxPages; page++) {
      const res: { result: unknown } = await this.client.request({
        command: "account_tx",
        account: this.wallet.classicAddress,
        limit: 200,
        ...(marker ? { marker } : {}),
      } as never);
      const r = res.result as { transactions: Array<Record<string, unknown>>; marker?: unknown };
      for (const entry of r.transactions) {
        const found = this.extractMemo(entry as never, decode);
        if (found) {
          await this.confirmWithWitnesses(found.ref.txHash, memoKey(this.txOf(entry as never).Memos));
          return found;
        }
      }
      if (!r.marker) break;
      marker = r.marker;
    }
    return null;
  }

  /** Fields of a transaction, which are at the top level, in "tx" or in "tx_json" depending on the API version. */
  private txOf(entry: Record<string, unknown>): Record<string, unknown> {
    return (entry.tx_json ?? entry.tx ?? entry) as Record<string, unknown>;
  }

  /** Number of witness nodes configured (shown in the status, SR7). */
  get witnessCount(): number {
    return this.witnesses.length;
  }

  /**
   * Asks the witness nodes to confirm a transaction of the API account (SR7; threat T14): it must
   * be in a validated ledger, with result tesSUCCESS, sent by the API account and with the same
   * memos. A witness that does not have it yet is asked again; a different answer is a conflict.
   * At least one witness must confirm (fail closed). Without witnesses, nothing is checked.
   */
  private async confirmWithWitnesses(hash: string, memos: string): Promise<void> {
    if (this.witnesses.length === 0) return;
    // The witnesses are asked in parallel. Each one gives "agree", a conflict (an error), or no vote.
    const votes = await Promise.all(this.witnesses.map((w) => this.askWitness(w, hash, memos)));
    if (!votes.includes("agree")) throw new WitnessUnavailableError(`No witness node could confirm transaction ${hash} (SR7)`);
  }

  /**
   * Asks one witness. If it does not have the transaction yet, it is asked again; if it does not
   * answer at all, it gives no vote and is not asked again. A different answer is a conflict.
   */
  private async askWitness(w: XrplWitness, hash: string, memos: string): Promise<"agree" | "none"> {
    for (let i = 0; i < (this.opts.readAttempts ?? 10); i++) {
      if (i > 0) await sleep(this.opts.readRetryMs ?? 1000);
      let res: { result: Record<string, unknown> };
      try {
        if (!w.client.isConnected()) await w.client.connect();
        res = (await w.client.request({ command: "tx", transaction: hash } as never)) as { result: Record<string, unknown> };
      } catch (e) {
        // "txnNotFound" means that the witness does not have the transaction yet; any other error, no answer.
        const err = e as { data?: { error?: string }; message?: string };
        if (err?.data?.error === "txnNotFound" || /txnNotFound|not found/i.test(err?.message ?? String(e))) continue;
        return "none";
      }
      const entry = res.result;
      const tx = this.txOf(entry);
      const meta = (entry.meta ?? entry.metaData) as { TransactionResult?: string } | undefined;
      let answer: string;
      if (entry.validated !== true) answer = "missing";
      else if (meta?.TransactionResult !== "tesSUCCESS") answer = `result ${meta?.TransactionResult ?? "unknown"}`;
      else if (tx.Account !== this.wallet.classicAddress) answer = "sent by another account";
      else if (memoKey(tx.Memos) !== memos) answer = "different memos";
      else answer = "agree";
      if (answer === "agree") return "agree";
      if (answer !== "missing") throw new IntegrityError(`The witness node ${w.name} does not confirm transaction ${hash}: ${answer} (SR7)`);
    }
    return "none";
  }


  /** Extracts a memo from a validated transaction, checking that it was sent by the API account (SR12). */
  private extractMemo<T>(entry: Record<string, unknown>, decode: (memo: XrplMemo) => T | null): { data: T; ref: TxRef } | null {
    // Depending on the API version, the transaction fields are at the top level, in "tx" or in "tx_json".
    const tx = (entry.tx_json ?? entry.tx ?? entry) as Record<string, unknown>;
    const hash = (entry.hash ?? tx.hash) as string | undefined;
    const meta = (entry.meta ?? entry.metaData) as { TransactionResult?: string } | undefined;
    // Only transactions of the API account in a validated ledger and with a successful result
    // count: a failed transaction (tec codes) is also kept in the ledger, but it did nothing.
    if (tx.Account !== this.wallet.classicAddress || entry.validated !== true || meta?.TransactionResult !== "tesSUCCESS") return null;
    const memos = (tx.Memos as XrplMemo[] | undefined) ?? [];
    for (const memo of memos) {
      const data = decode(memo);
      if (data !== null) {
        const position = Number(entry.ledger_index ?? tx.ledger_index ?? 0);
        return { data, ref: { chain: "xrpl", txHash: hash ?? "", position } };
      }
    }
    return null;
  }

  async status(): Promise<ChainStatus> {
    try {
      await this.connect();
      const info = await this.client.request({ command: "server_info" });
      const latest = info.result.info.validated_ledger?.seq;
      const acc = await this.client.request({
        command: "account_info",
        account: this.wallet.classicAddress,
        ledger_index: "validated",
      });
      return {
        chain: "xrpl",
        connected: true,
        latest,
        balance: String(dropsToXrp(acc.result.account_data.Balance)),
        witnesses: this.witnesses.length,
        witnessesUp: (
          await Promise.all(
            this.witnesses.map((w) =>
              (w.client.isConnected() ? Promise.resolve() : w.client.connect())
                .then(() => w.client.request({ command: "server_info" } as never))
                .then(
                  () => true,
                  () => false,
                ),
            ),
          )
        ).filter(Boolean).length,
      };
    } catch (e) {
      return { chain: "xrpl", connected: false, error: e instanceof Error ? e.message : String(e) };
    }
  }
}
