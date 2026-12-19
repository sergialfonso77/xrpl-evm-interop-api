import type { ChainName, TxRef } from "../domain/record.js";

/** Status of the connection with one chain (FR7). */
export interface ChainStatus {
  chain: ChainName;
  connected: boolean;
  /** Last validated ledger (XRPL) or latest block (EVM), if connected. */
  latest?: number;
  /** Balance of the API account, in the native unit (XRP), used for the low-balance warning (SR13). */
  balance?: string;
  /** Witness nodes configured and witness nodes that answered (SR7). */
  witnesses?: number;
  witnessesUp?: number;
  error?: string;
}

/**
 * Common interface implemented by every chain adapter (Adapter pattern, NFR2).
 * The code that talks to each chain is in a class that implements this interface. A new chain
 * needs a new class and one line in the registry of the chains (src/index.ts); the routes,
 * the status and the local store take its name from the registry.
 */
export interface ChainAdapter {
  readonly name: ChainName;
  /** Stores a record and returns the reference of the final transaction (SR9). */
  store(id: string, payload: string): Promise<TxRef>;
  /**
   * Reads a record by its identifier, or returns null if it does not exist.
   * The reference of the transaction (from the local store) is optional.
   */
  get(id: string, ref?: TxRef): Promise<{ payload: string; ref?: TxRef } | null>;
  status(): Promise<ChainStatus>;
}
