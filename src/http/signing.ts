import { createHash, createHmac, randomBytes } from "node:crypto";

/**
 * Signed requests (SR1, SR4; threats T2-T4 of the threat model).
 *
 * A client has an identifier, which is sent, and a secret, which is never sent. For each
 * request it computes an HMAC-SHA256 of the method, the path, the time, the nonce and the
 * SHA-256 of the body, so that the API can check that none of them was changed and that the
 * request was made by someone who knows the secret.
 */

/** Text that is signed: one field per line. */
export function stringToSign(method: string, path: string, timestamp: string, nonce: string, body: Buffer | string): string {
  const bodyHash = createHash("sha256").update(body).digest("hex");
  return [method.toUpperCase(), path, timestamp, nonce, bodyHash].join("\n");
}

/** HMAC-SHA256 of the text with the secret of the client, in hexadecimal. */
export function computeSignature(secret: string, text: string): string {
  return createHmac("sha256", secret).update(text, "utf8").digest("hex");
}

export interface SignInput {
  keyId: string;
  secret: string;
  method: string;
  /** Path of the request, with its query string if there is one (for example /records/evm/<id>). */
  path: string;
  /** Exact body that will be sent; empty for requests without body. */
  body?: string;
  /** Unix time in seconds; the current time by default. */
  timestamp?: number;
  /** Unique value of the request; a random one by default. */
  nonce?: string;
}

/** Headers of a signed request. Used by the scripts, the tests and any client written in TypeScript. */
export function signRequest(input: SignInput): Record<string, string> {
  const timestamp = String(input.timestamp ?? Math.floor(Date.now() / 1000));
  const nonce = input.nonce ?? randomBytes(16).toString("hex");
  const signature = computeSignature(input.secret, stringToSign(input.method, input.path, timestamp, nonce, input.body ?? ""));
  return { "x-key-id": input.keyId, "x-timestamp": timestamp, "x-nonce": nonce, "x-signature": signature };
}

/** Reads the first client of API_KEYS ("id:secret,...") for the scripts. */
export function firstClient(env: string | undefined): { keyId: string; secret: string } {
  const entry = (env ?? "").split(",")[0]!.trim();
  const i = entry.indexOf(":");
  if (i <= 0) throw new Error("API_KEYS must contain entries in the form id:secret");
  return { keyId: entry.slice(0, i), secret: entry.slice(i + 1) };
}
