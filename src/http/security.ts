import { createHash, timingSafeEqual } from "node:crypto";
import type Database from "better-sqlite3";
import type { NextFunction, Request, Response } from "express";
import { computeSignature, stringToSign } from "./signing.js";

/** A client of the API: a public identifier and a secret that is never sent (SR1). */
export interface ApiClient {
  id: string;
  secret: string;
}

export interface SecurityOptions {
  clients: ApiClient[];
  /** Maximum age of a request, in seconds (SR4). */
  maxAgeSeconds: number;
  /** Write requests allowed per client and minute (SR13). */
  ratePerMinute: number;
  /** Clock, replaceable in tests. */
  now?: () => number;
}

/** A request with the exact bytes of its body, kept by the JSON parser to check the signature. */
export type RequestWithRawBody = Request & { rawBody?: Buffer };

const sha256Hex = (s: string) => createHash("sha256").update(s, "utf8").digest("hex");

/** Sends an error with the common format of the API. */
export function sendError(res: Response, status: number, code: string, message: string): void {
  res.status(status).json({ error: { code, message } });
}

/**
 * Security of the requests (Sections 3.1.4 and 3.5):
 * - SR1: every request to /records is signed with the secret of a known client (X-Key-Id,
 *   X-Signature). The secret is never sent, so a captured request does not allow new ones (T2),
 *   and a change in the method, path, time, nonce or body breaks the signature (T3, T4).
 * - SR4: requests older than the maximum age are rejected, and the nonce of a write request can
 *   only be used once. The nonce is part of the signature, so it cannot be replaced.
 * - SR13: the number of write requests per client and minute is limited. Only requests with a
 *   valid signature count, so invalid requests do not use up the limit or the nonces (T7).
 */
export function createSecurity(db: Database.Database, opts: SecurityOptions) {
  const secrets = new Map(opts.clients.map((c) => [c.id, c.secret]));
  const now = opts.now ?? (() => Date.now());
  const windows = new Map<string, { start: number; count: number }>();
  const insertNonce = db.prepare("INSERT INTO nonces (api_key_hash, nonce, created_at) VALUES (?, ?, ?)");
  const purgeNonces = db.prepare("DELETE FROM nonces WHERE created_at < ?");

  /**
   * First check, before the body is read: a known client and well-formed headers. Requests
   * without credentials are answered with 401 and their body is never parsed.
   */
  function identify(req: Request, res: Response, next: NextFunction): void {
    const keyId = req.header("x-key-id") ?? "";
    const signature = req.header("x-signature") ?? "";
    if (!secrets.has(keyId) || !/^[0-9a-f]{64}$/.test(signature)) {
      return sendError(res, 401, "unauthorized", "Missing or invalid credentials");
    }
    const timestamp = req.header("x-timestamp") ?? "";
    const nonce = req.header("x-nonce") ?? "";
    if (!/^\d{1,12}$/.test(timestamp) || !/^[A-Za-z0-9_-]{16,128}$/.test(nonce)) {
      return sendError(res, 400, "bad_request", "X-Timestamp (Unix seconds) and X-Nonce (16-128 characters) are required");
    }
    res.locals.keyId = keyId;
    // The tables of nonces and limits keep a hash of the client identifier.
    res.locals.keyHash = sha256Hex(keyId);
    next();
  }

  /** Second check, once the body has been read: age of the request and signature. */
  function verifySignature(req: Request, res: Response, next: NextFunction): void {
    const t = now();
    const timestamp = req.header("x-timestamp")!;
    if (Math.abs(t / 1000 - Number(timestamp)) > opts.maxAgeSeconds) {
      return sendError(res, 401, "stale_request", `The timestamp is more than ${opts.maxAgeSeconds} s away from the time of the server`);
    }
    const body = (req as RequestWithRawBody).rawBody ?? Buffer.alloc(0);
    const text = stringToSign(req.method, req.originalUrl, timestamp, req.header("x-nonce")!, body);
    const expected = Buffer.from(computeSignature(secrets.get(res.locals.keyId as string)!, text), "hex");
    const received = Buffer.from(req.header("x-signature")!, "hex");
    if (expected.length !== received.length || !timingSafeEqual(expected, received)) {
      return sendError(res, 401, "invalid_signature", "The signature does not match the request");
    }
    res.locals.verified = true;
    next();
  }

  /** SR13 and SR4, only for write requests with a valid signature. */
  function protectWrite(req: Request, res: Response, next: NextFunction): void {
    const keyHash = res.locals.keyHash as string;
    const t = now();

    // SR13: fixed window of one minute per client.
    const w = windows.get(keyHash);
    if (!w || t - w.start >= 60_000) windows.set(keyHash, { start: t, count: 1 });
    else if (w.count >= opts.ratePerMinute) {
      res.setHeader("Retry-After", String(Math.ceil((w.start + 60_000 - t) / 1000)));
      return sendError(res, 429, "too_many_requests", `Limit of ${opts.ratePerMinute} write requests per minute`);
    } else w.count++;

    // SR4: the nonce can only be used once by each client. Nonces older than twice the maximum
    // age can no longer be replayed, because their time would be rejected, so they are removed.
    purgeNonces.run(Math.floor(t / 1000) - 2 * opts.maxAgeSeconds);
    try {
      insertNonce.run(keyHash, req.header("x-nonce")!, Math.floor(t / 1000));
    } catch {
      return sendError(res, 409, "repeated_nonce", "This nonce has already been used");
    }
    next();
  }

  return { identify, verifySignature, protectWrite };
}
