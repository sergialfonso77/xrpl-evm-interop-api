import { appendFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";

/**
 * Log of the operations (SR6; threats T5 and T6 of the threat model).
 *
 * Each entry is one line of JSON. The log records who made each request, what it did, when,
 * its result and the transactions it produced, so that the operations can be audited. It
 * never records secrets, signatures, private keys or the content of the records.
 */
export type LogEntry = Record<string, unknown>;
export type Logger = (entry: LogEntry) => void;

/**
 * Removes from a message what must not be logged: the path and the query of URLs, where some
 * providers of RPC nodes put access keys (only the host is kept), and long hexadecimal strings,
 * such as the data of a transaction, which contains the content of a record. Hashes of
 * transactions (32 bytes) are kept, because they are needed to audit the operations.
 */
export function redact(message: string): string {
  return message
    .replace(/\b(?:https?|wss?):\/\/([^/\s?#"'@]+@)?([^/\s:?#"']+)[^\s"']*/gi, (_m, _user, host: string) => `<${host}>`)
    .replace(/\b(0x)?[0-9a-fA-F]{130,}\b/g, (m) => `<hex ${Math.floor(m.replace(/^0x/, "").length / 2)} bytes>`)
    .slice(0, 500);
}

/** Message of an error, without what must not be logged. */
export function errorDetail(e: unknown): string {
  return redact(e instanceof Error ? e.message : String(e));
}

/**
 * Creates the logger of the API: one JSON line per entry on the standard output (collected by
 * Docker) and, if a path is given, also appended to that file.
 */
export function createLogger(path?: string, write: (line: string) => void = (l) => console.log(l)): Logger {
  if (path) mkdirSync(dirname(path), { recursive: true });
  return (entry) => {
    const line = JSON.stringify({ time: new Date().toISOString(), ...entry });
    write(line);
    if (path) appendFileSync(path, line + "\n");
  };
}
