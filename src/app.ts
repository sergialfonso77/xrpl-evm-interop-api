import { randomUUID } from "node:crypto";
import express, { type Express, type NextFunction, type Request, type Response } from "express";
import type Database from "better-sqlite3";
import { z } from "zod";
import { IntegrityError } from "./adapters/evm.js";
import { PayloadTooLargeError } from "./adapters/xrpl.js";
import { ChainError, NotFoundError, type RecordService } from "./service.js";
import { createSecurity, sendError, type RequestWithRawBody, type SecurityOptions } from "./http/security.js";
import { createLogger, errorDetail, type Logger } from "./http/logger.js";

export interface AppDeps {
  service: RecordService;
  db: Database.Database;
  security: SecurityOptions;
  /** Log of the operations (SR6). By default, JSON lines on the standard output. */
  log?: Logger;
}

/** What the log records about the result of an operation: identifiers and transactions, never the content. */
function audit(res: Response, result: { id?: string; chain?: string; ref?: { txHash: string }; refs?: Array<{ txHash: string }>; state?: string }): void {
  const txs = [...(result.ref ? [result.ref.txHash] : []), ...(result.refs ?? []).map((r) => r.txHash)];
  res.locals.audit = { recordId: result.id, chain: result.chain, ...(result.state ? { state: result.state } : {}), ...(txs.length ? { txs } : {}) };
}

const storeBody = z.object({ chain: z.string(), payload: z.string().min(1) }).strict();
const crossBody = z.object({ payload: z.string().min(1) }).strict();
// Identifiers are UUIDs; they are compared in lower case, as the API generates them.
const idParam = z.string().uuid().transform((s) => s.toLowerCase());

/** Wraps an async route so that its errors reach the error handler. */
const route = (fn: (req: Request, res: Response) => Promise<void>) => (req: Request, res: Response, next: NextFunction) => fn(req, res).catch(next);

/** Express application: REST interface of the API (Section 3.2.3, Table of the interface). */
export function createApp(deps: AppDeps): Express {
  const { service } = deps;
  // The chains accepted in the requests are the ones of the registry of the service (NFR2).
  const names = service.chainNames();
  const chainList = names.map((n) => `"${n}"`).join(" | ");
  const log = deps.log ?? createLogger();
  const { identify, verifySignature, protectWrite } = createSecurity(deps.db, deps.security);
  const app = express();
  app.disable("x-powered-by");

  // Every response carries an identifier, which also appears in the log, so that an error seen
  // by a client can be found by the operator (SR6). Each request to /records leaves one entry.
  app.use((req: Request, res: Response, next: NextFunction) => {
    const requestId = randomUUID();
    const t0 = Date.now();
    res.locals.requestId = requestId;
    res.setHeader("X-Request-Id", requestId);
    res.on("finish", () => {
      if (!req.originalUrl.startsWith("/records")) return;
      log({
        event: "request",
        requestId,
        // Only a client whose signature was verified is recorded as the author of the request.
        client: res.locals.verified ? res.locals.keyId : null,
        ...(res.locals.verified ? {} : { claimedClient: req.header("x-key-id") ?? null }),
        method: req.method,
        path: req.originalUrl.split("?")[0],
        status: res.statusCode,
        ms: Date.now() - t0,
        ...(res.locals.audit ?? {}),
        ...(res.locals.errorDetail ? { error: res.locals.errorDetail } : {}),
      });
    });
    next();
  });

  // FR7: public status of the API and of each chain.
  app.get(
    "/status",
    route(async (_req, res) => {
      const { chains, warnings } = await service.status();
      // The status is public, so the internal error of a chain is only written to the log (T6).
      for (const c of chains) if (c.error) log({ event: "chain_status", chain: c.chain, connected: c.connected, error: errorDetail(c.error) });
      const publicChains = chains.map(({ error: _error, ...c }) => c);
      res.status(200).json({ api: "ok", chains: publicChains, allChainsConnected: chains.every((c) => c.connected), warnings });
    }),
  );

  // The client and the headers are checked before the body is read, so that requests without
  // credentials are always answered with 401 and their body is never parsed (SR1). The parser
  // keeps the exact bytes of the body, and then the signature is checked against them.
  app.use("/records", identify);
  app.use(
    express.json({
      limit: "16kb",
      verify: (req, _res, buf) => {
        (req as RequestWithRawBody).rawBody = Buffer.from(buf);
      },
    }),
  );
  app.use("/records", verifySignature);

  // The cross-chain routes are declared first, so that "cross-chain" is not taken as a chain name.
  app.post(
    "/records/cross-chain",
    protectWrite,
    route(async (req, res) => {
      const body = crossBody.safeParse(req.body);
      if (!body.success) return sendError(res, 400, "bad_request", "Body must be {\"payload\": string}");
      const result = await service.crossChain(body.data.payload);
      audit(res, result);
      res.status(result.state === "completed" ? 201 : 202).json(result);
    }),
  );

  app.get(
    "/records/cross-chain/:id",
    route(async (req, res) => {
      const id = idParam.safeParse(req.params.id);
      if (!id.success) return sendError(res, 400, "bad_request", "The identifier must be a UUID");
      const result = await service.getCrossChain(id.data);
      audit(res, result);
      res.status(200).json(result);
    }),
  );

  app.get(
    "/records/cross-chain/:id/verify",
    route(async (req, res) => {
      const id = idParam.safeParse(req.params.id);
      if (!id.success) return sendError(res, 400, "bad_request", "The identifier must be a UUID");
      const result = await service.verify(id.data);
      res.locals.audit = { recordId: result.id, valid: result.valid, txs: [result.anchor.txHash, result.evm.txHash] };
      res.status(200).json(result);
    }),
  );

  app.post(
    "/records",
    protectWrite,
    route(async (req, res) => {
      const body = storeBody.safeParse(req.body);
      if (!body.success || !service.hasChain(body.data.chain)) return sendError(res, 400, "bad_request", `Body must be {"chain": ${chainList}, "payload": string}`);
      const result = await service.store(body.data.chain, body.data.payload);
      audit(res, result);
      res.status(201).json(result);
    }),
  );

  app.get(
    "/records/:chain/:id",
    route(async (req, res) => {
      const chain = req.params.chain;
      const id = idParam.safeParse(req.params.id);
      if (!service.hasChain(chain) || !id.success) return sendError(res, 400, "bad_request", `Chain must be ${names.join(" or ")} and the identifier a UUID`);
      const result = await service.get(chain, id.data);
      audit(res, result);
      res.status(200).json(result);
    }),
  );

  // Unknown routes also answer with the common JSON format.
  app.use((_req: Request, res: Response) => sendError(res, 404, "not_found", "Unknown route"));

  // Errors of the body parser and of the service, with the codes of the interface.
  // The errors of the client keep their message, which helps to correct the request. The errors
  // of the chains and the internal ones get a generic message with the identifier of the request,
  // and their detail is only written to the log (T6).
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    const e = err as { type?: string; status?: number; message?: string };
    if (e?.type === "entity.too.large") return sendError(res, 413, "payload_too_large", "Request body too large");
    if (e?.type === "entity.parse.failed") return sendError(res, 400, "bad_request", "Invalid JSON");
    if (err instanceof PayloadTooLargeError) return sendError(res, 413, "payload_too_large", err.message);
    if (err instanceof NotFoundError) return sendError(res, 404, "not_found", err.message);
    const requestId = res.locals.requestId as string;
    res.locals.errorDetail = errorDetail(err);
    if (err instanceof IntegrityError) {
      return sendError(res, 502, "integrity_error", `The data read from the chain did not pass the integrity checks (request ${requestId})`);
    }
    if (err instanceof ChainError) {
      return sendError(res, 503, "chain_unavailable", `The ${err.chain} chain is not available or the operation failed (request ${requestId})`);
    }
    sendError(res, 500, "internal_error", `Internal error (request ${requestId})`);
  });

  return app;
}
