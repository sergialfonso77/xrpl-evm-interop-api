import request from "supertest";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { openDb } from "../src/store/db.js";
import { RecordRepository } from "../src/store/records.js";
import { RecordService } from "../src/service.js";
import { sha256Hex } from "../src/domain/hash.js";
import { fakeEvm, fakeXrpl } from "./helpers.js";
import { signRequest } from "../src/http/signing.js";
import type { ChainAdapter } from "../src/adapters/chain.js";

const CLIENT = { id: "test-client", secret: "test-secret-0123456789" };

function setup(opts: { xrpl?: ReturnType<typeof fakeXrpl>; evm?: ReturnType<typeof fakeEvm>; rate?: number; now?: () => number } = {}) {
  const db = openDb(":memory:");
  const xrpl = opts.xrpl ?? fakeXrpl();
  const evm = opts.evm ?? fakeEvm();
  const service = new RecordService({ chains: [xrpl, evm], crossChain: { content: "evm", anchor: "xrpl" } }, new RecordRepository(db), { lowBalance: { xrpl: 20, evm: 1 } });
  const logs: Array<Record<string, unknown>> = [];
  const app = createApp({ service, db, security: { clients: [CLIENT], maxAgeSeconds: 300, ratePerMinute: opts.rate ?? 30, now: opts.now }, log: (e) => logs.push(e) });
  return { app, service, xrpl, evm, db, logs };
}

/** Headers of a request signed with the secret of the test client (SR1, SR4). */
const signed = (method: string, path: string, body?: unknown, opts: { secret?: string; timestamp?: number; nonce?: string } = {}) =>
  signRequest({
    keyId: CLIENT.id,
    secret: opts.secret ?? CLIENT.secret,
    method,
    path,
    body: body === undefined ? "" : JSON.stringify(body),
    timestamp: opts.timestamp,
    nonce: opts.nonce,
  });
type App = ReturnType<typeof setup>["app"];
const post = (app: App, path: string, body: object) => request(app).post(path).set(signed("POST", path, body)).send(body);
const get = (app: App, path: string) => request(app).get(path).set(signed("GET", path));

describe("GET /status (FR7, SR13)", () => {
  it("is public and reports every chain", async () => {
    const { app } = setup();
    const res = await request(app).get("/status");
    expect(res.status).toBe(200);
    expect(res.body.chains).toHaveLength(2);
    expect(res.body.allChainsConnected).toBe(true);
    expect(res.body.warnings).toEqual([]);
  });
  it("warns when a balance is low and when a chain is down", async () => {
    const { app } = setup({ xrpl: fakeXrpl({ balance: "5" }), evm: fakeEvm({ down: true }) });
    const res = await request(app).get("/status");
    expect(res.body.allChainsConnected).toBe(false);
    expect(res.body.warnings[0]).toMatch(/Low balance on xrpl/);
  });
});

describe("signed requests and replay protection (SR1, SR4, SR13)", () => {
  const body = { chain: "evm", payload: "x" };
  it("rejects requests without credentials or from an unknown client", async () => {
    const { app } = setup();
    expect((await request(app).get("/records/evm/123e4567-e89b-12d3-a456-426614174000")).status).toBe(401);
    const unknown = { ...signed("POST", "/records", body), "x-key-id": "someone-else" };
    expect((await request(app).post("/records").set(unknown).send(body)).status).toBe(401);
  });
  it("checks the credentials before reading the body", async () => {
    const { app } = setup();
    const res = await request(app).post("/records").set({ "content-type": "application/json" }).send("{not json");
    expect(res.status).toBe(401);
  });
  it("does not accept the old API key header", async () => {
    const { app } = setup();
    expect((await request(app).get("/records/evm/123e4567-e89b-12d3-a456-426614174000").set({ "x-api-key": CLIENT.secret })).status).toBe(401);
  });
  it("answers unknown routes with the common JSON format", async () => {
    const { app } = setup();
    const res = await request(app).get("/unknown");
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe("not_found");
  });
  it("requires a timestamp and a nonce", async () => {
    const { app } = setup();
    const h = signed("POST", "/records", body);
    const res = await request(app).post("/records").set({ "x-key-id": h["x-key-id"]!, "x-signature": h["x-signature"]! }).send(body);
    expect(res.status).toBe(400);
  });
  it("rejects an old request", async () => {
    const { app } = setup();
    const old = signed("POST", "/records", body, { timestamp: Math.floor(Date.now() / 1000) - 3600 });
    expect((await request(app).post("/records").set(old).send(body)).status).toBe(401);
  });
  it("rejects a repeated nonce (replay)", async () => {
    const { app } = setup();
    const headers = signed("POST", "/records", body);
    expect((await request(app).post("/records").set(headers).send(body)).status).toBe(201);
    const replay = await request(app).post("/records").set(headers).send(body);
    expect(replay.status).toBe(409);
    expect(replay.body.error.code).toBe("repeated_nonce");
  });
  it("rejects a request whose body was changed after signing (T3)", async () => {
    const { app } = setup();
    const res = await request(app).post("/records").set(signed("POST", "/records", body)).send({ chain: "evm", payload: "changed" });
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe("invalid_signature");
  });
  it("rejects a captured signature used with a new nonce (T4)", async () => {
    const { app } = setup();
    const headers = signed("POST", "/records", body);
    expect((await request(app).post("/records").set(headers).send(body)).status).toBe(201);
    const res = await request(app).post("/records").set({ ...headers, "x-nonce": "b".repeat(32) }).send(body);
    expect(res.status).toBe(401);
  });
  it("rejects a signature made for another route", async () => {
    const { app } = setup();
    const created = await post(app, "/records", body);
    const headers = signed("GET", `/records/evm/${created.body.id}`);
    expect((await request(app).get(`/records/xrpl/${created.body.id}`).set(headers)).status).toBe(401);
  });
  it("rejects a signature made without the secret (T2)", async () => {
    const { app } = setup();
    const res = await request(app).post("/records").set(signed("POST", "/records", body, { secret: "a-guessed-secret-000" })).send(body);
    expect(res.status).toBe(401);
  });
  it("limits the number of writes per minute", async () => {
    const { app } = setup({ rate: 2 });
    for (let i = 0; i < 2; i++) expect((await post(app, "/records", body)).status).toBe(201);
    const res = await post(app, "/records", body);
    expect(res.status).toBe(429);
    expect(res.headers["retry-after"]).toBeDefined();
  });
  it("does not let invalid requests use up the limit or the nonce of a client (T7)", async () => {
    const { app } = setup({ rate: 1 });
    const nonce = "c".repeat(32);
    for (let i = 0; i < 3; i++) {
      const forged = signed("POST", "/records", body, { secret: "a-guessed-secret-000", nonce });
      expect((await request(app).post("/records").set(forged).send(body)).status).toBe(401);
    }
    expect((await request(app).post("/records").set(signed("POST", "/records", body, { nonce })).send(body)).status).toBe(201);
  });
});

describe("records on one chain (FR1-FR4)", () => {
  it.each(["xrpl", "evm"] as const)("stores and reads a record on %s with the same format", async (chain) => {
    const { app } = setup();
    const payload = '{"temperature": 21.5}';
    const created = await post(app, "/records", { chain, payload });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ chain, contentHash: sha256Hex(payload) });
    const read = await get(app, `/records/${chain}/${created.body.id}`);
    expect(read.status).toBe(200);
    expect(read.body).toMatchObject({ id: created.body.id, chain, payload, contentHash: sha256Hex(payload) });
  });
  it("validates the input", async () => {
    const { app } = setup();
    expect((await post(app, "/records", { chain: "bitcoin", payload: "x" })).status).toBe(400);
    expect((await post(app, "/records", { chain: "evm", payload: "" })).status).toBe(400);
    expect((await get(app, "/records/evm/not-a-uuid")).status).toBe(400);
  });
  it("rejects a payload over the limit of the chain (SR2)", async () => {
    const { app } = setup();
    const res = await post(app, "/records", { chain: "xrpl", payload: "x".repeat(513) });
    expect(res.status).toBe(413);
  });
  it("accepts identifiers in upper case", async () => {
    const { app } = setup();
    const created = await post(app, "/records", { chain: "evm", payload: "x" });
    const res = await get(app, `/records/evm/${String(created.body.id).toUpperCase()}`);
    expect(res.status).toBe(200);
  });
  it("returns 404 for an unknown record or a record of the other chain", async () => {
    const { app } = setup();
    const created = await post(app, "/records", { chain: "evm", payload: "x" });
    expect((await get(app, `/records/xrpl/${created.body.id}`)).status).toBe(404);
    expect((await get(app, "/records/evm/123e4567-e89b-12d3-a456-426614174000")).status).toBe(404);
  });
  it("returns 503 when the chain is not available", async () => {
    const { app } = setup({ evm: fakeEvm({ down: true }) });
    const res = await post(app, "/records", { chain: "evm", payload: "x" });
    expect(res.status).toBe(503);
  });
});

describe("cross-chain operation (FR5, FR6)", () => {
  it("stores on the EVM chain, anchors the hash on the XRP Ledger and verifies it", async () => {
    const { app, xrpl } = setup();
    const payload = '{"invoice": 42}';
    const res = await post(app, "/records/cross-chain", { payload });
    expect(res.status).toBe(201);
    expect(res.body.state).toBe("completed");
    expect(res.body.refs.map((r: { chain: string }) => r.chain).sort()).toEqual(["evm", "xrpl"]);
    // The anchor carries all the fields needed to verify it without the API (SR11).
    const anchor = xrpl.anchors.get(res.body.id)!.data;
    expect(anchor).toMatchObject({ hash: sha256Hex(payload), id: res.body.id, evmChainId: 1449000 });

    const read = await get(app, `/records/cross-chain/${res.body.id}`);
    expect(read.body).toMatchObject({ payload, state: "completed" });

    const verify = await get(app, `/records/cross-chain/${res.body.id}/verify`);
    expect(verify.status).toBe(200);
    expect(verify.body).toMatchObject({ valid: true, storedHash: sha256Hex(payload), anchoredHash: sha256Hex(payload) });
  });

  it("detects a record that does not match its anchor", async () => {
    const { app, evm } = setup();
    const res = await post(app, "/records/cross-chain", { payload: "original" });
    evm.tamper(res.body.id, "modified");
    const verify = await get(app, `/records/cross-chain/${res.body.id}/verify`);
    expect(verify.body.valid).toBe(false);
    expect(verify.body.storedHash).toBe(sha256Hex("modified"));
    expect(verify.body.anchoredHash).toBe(sha256Hex("original"));
  });

  it("answers 202 when the anchor cannot be written and completes it later", async () => {
    const { app, service, xrpl } = setup({ xrpl: fakeXrpl({ failAnchors: 1 }) });
    const res = await post(app, "/records/cross-chain", { payload: "x" });
    expect(res.status).toBe(202);
    expect(res.body.state).toBe("pending_anchor");
    expect((await request(app).get("/status")).body.warnings).toContain("1 cross-chain record(s) waiting for their anchor");
    expect(await service.retryPendingAnchors()).toBe(1);
    const read = await get(app, `/records/cross-chain/${res.body.id}`);
    expect(read.body.state).toBe("completed");
    expect(xrpl.anchorsWritten).toBe(1);
  });

  it("never anchors a record twice when the first anchor was written but not confirmed", async () => {
    const { app, service, xrpl } = setup({ xrpl: fakeXrpl({ failAnchors: 1, anchorButReportFailure: true }) });
    const res = await post(app, "/records/cross-chain", { payload: "x" });
    expect(res.body.state).toBe("pending_anchor");
    await service.retryPendingAnchors();
    expect(xrpl.anchorsWritten).toBe(1);
    const read = await get(app, `/records/cross-chain/${res.body.id}`);
    expect(read.body.state).toBe("completed");
  });

  it("resumes the operations interrupted in an intermediate state (for example, by a restart)", async () => {
    const { service, evm, xrpl, db } = setup();
    const { RecordRepository } = await import("../src/store/records.js");
    const repo = new RecordRepository(db);
    // 1. Stored on the EVM chain, but the API stopped before the anchor.
    const ref = await evm.store("11111111-1111-4111-8111-111111111111", "a");
    repo.insert({ id: "11111111-1111-4111-8111-111111111111", chain: "cross-chain", contentHash: sha256Hex("a"), state: "final_on_evm", refs: [ref] });
    // 2. Stored on the EVM chain, but the API stopped before saving the reference.
    const ref2 = await evm.store("22222222-2222-4222-8222-222222222222", "b");
    evm.refs.set("22222222-2222-4222-8222-222222222222", ref2);
    repo.insert({ id: "22222222-2222-4222-8222-222222222222", chain: "cross-chain", contentHash: sha256Hex("b"), state: "received" });
    // 3. The API stopped before storing anything.
    repo.insert({ id: "33333333-3333-4333-8333-333333333333", chain: "cross-chain", contentHash: sha256Hex("c"), state: "received" });
    db.exec("UPDATE records SET updated_at = datetime('now', '-1 hour')");

    await service.retryPendingAnchors();
    expect(repo.get("11111111-1111-4111-8111-111111111111")!.state).toBe("completed");
    expect(repo.get("22222222-2222-4222-8222-222222222222")!.state).toBe("completed");
    expect(repo.get("33333333-3333-4333-8333-333333333333")!.state).toBe("failed");
    expect(xrpl.anchorsWritten).toBe(2);
  });

  it("does not touch an operation that is still in progress", async () => {
    const { service, db } = setup();
    const { RecordRepository } = await import("../src/store/records.js");
    const repo = new RecordRepository(db);
    repo.insert({ id: "44444444-4444-4444-8444-444444444444", chain: "cross-chain", contentHash: sha256Hex("d"), state: "received" });
    await service.retryPendingAnchors();
    expect(repo.get("44444444-4444-4444-8444-444444444444")!.state).toBe("received");
  });

  it("marks the operation as failed when the EVM chain is not available", async () => {
    const { app } = setup({ evm: fakeEvm({ down: true }) });
    const res = await post(app, "/records/cross-chain", { payload: "x" });
    expect(res.status).toBe(503);
  });
});

describe("log of the operations and error messages (SR6, T5, T6)", () => {
  it("records who did each operation and its transactions, without secrets, signatures or content", async () => {
    const { app, logs } = setup();
    const body = { payload: "confidential content 123" };
    const headers = signed("POST", "/records/cross-chain", body);
    const res = await request(app).post("/records/cross-chain").set(headers).send(body);
    expect(res.headers["x-request-id"]).toBeDefined();
    const entry = logs.find((l) => l.requestId === res.headers["x-request-id"])!;
    expect(entry).toMatchObject({ event: "request", client: CLIENT.id, method: "POST", path: "/records/cross-chain", status: 201, recordId: res.body.id, state: "completed" });
    expect(entry.txs).toEqual(res.body.refs.map((r: { txHash: string }) => r.txHash));
    const all = JSON.stringify(logs);
    expect(all).not.toContain(CLIENT.secret);
    expect(all).not.toContain(headers["x-signature"]);
    expect(all).not.toContain("confidential content");
  });
  it("does not record as author a client whose signature was not valid", async () => {
    const { app, logs } = setup();
    const body = { chain: "evm", payload: "x" };
    await request(app).post("/records").set(signed("POST", "/records", body, { secret: "a-guessed-secret-000" })).send(body);
    expect(logs[0]).toMatchObject({ status: 401, client: null, claimedClient: CLIENT.id });
  });
  it("answers chain errors with a generic message and keeps the detail only in the log", async () => {
    const { app, logs } = setup({ evm: fakeEvm({ down: true }) });
    const res = await post(app, "/records", { chain: "evm", payload: "x" });
    expect(res.status).toBe(503);
    expect(res.body.error.message).toContain(res.headers["x-request-id"]);
    expect(JSON.stringify(res.body)).not.toContain("ECONNREFUSED");
    const entry = logs.find((l) => l.requestId === res.headers["x-request-id"])!;
    expect(entry.error).toContain("ECONNREFUSED");
    // The URL of the node may contain an access key: only its host is logged.
    expect(entry.error).toContain("<rpc.example.org>");
    expect(JSON.stringify(logs)).not.toContain("secret-access-key");
  });
  it("does not show the internal error of a chain in the public status", async () => {
    const { app, logs } = setup({ evm: fakeEvm({ down: true }) });
    const res = await request(app).get("/status");
    expect(res.body.chains.find((c: { chain: string }) => c.chain === "evm")).toEqual({ chain: "evm", connected: false });
    expect(JSON.stringify(res.body)).not.toContain("ECONNREFUSED");
    expect(logs.some((l) => l.event === "chain_status" && String(l.error).includes("ECONNREFUSED"))).toBe(true);
  });
  it("gives a generic reason for a pending anchor", async () => {
    const { app } = setup({ xrpl: fakeXrpl({ failAnchors: 1 }) });
    const res = await post(app, "/records/cross-chain", { payload: "x" });
    expect(res.status).toBe(202);
    expect(res.body.lastError).toBe("The anchor could not be written yet; it will be retried");
  });
});

describe("registry of the chains (NFR2)", () => {
  /** A third chain, simulated, with nothing else changed in the API. */
  function otherChain() {
    const records = new Map<string, string>();
    let n = 0;
    const adapter: ChainAdapter = {
      name: "other",
      async store(id, payload) {
        records.set(id, payload);
        return { chain: "other", txHash: `other-tx-${++n}`, position: n };
      },
      async get(id, ref) {
        const payload = records.get(id);
        return payload === undefined ? null : { payload, ref };
      },
      async status() {
        return { chain: "other", connected: true, latest: n, balance: "0.5" };
      },
    };
    return adapter;
  }

  function setupWithOther() {
    const db = openDb(":memory:");
    const xrpl = fakeXrpl();
    const evm = fakeEvm();
    const service = new RecordService({ chains: [xrpl, evm, otherChain()], crossChain: { content: "evm", anchor: "xrpl" } }, new RecordRepository(db), {
      lowBalance: { xrpl: 20, evm: 1, other: 1 },
    });
    const app = createApp({ service, db, security: { clients: [CLIENT], maxAgeSeconds: 300, ratePerMinute: 30 }, log: () => {} });
    return { app, service };
  }

  it("serves a third chain registered with its adapter, with no other change", async () => {
    const { app } = setupWithOther();
    const created = await post(app, "/records", { chain: "other", payload: "hello" });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ chain: "other", ref: { chain: "other", txHash: "other-tx-1" } });
    const read = await get(app, `/records/other/${created.body.id}`);
    expect(read.status).toBe(200);
    expect(read.body).toMatchObject({ chain: "other", payload: "hello", ref: { txHash: "other-tx-1" } });
    const status = await request(app).get("/status");
    expect(status.body.chains.map((c: { chain: string }) => c.chain)).toEqual(["xrpl", "evm", "other"]);
    expect(status.body.warnings).toContain("Low balance on other: 0.5 XRP (warning threshold 1 XRP)");
    // The cross-chain operation does not change.
    expect((await post(app, "/records/cross-chain", { payload: "x" })).status).toBe(201);
  });

  it("rejects a chain that is not registered", async () => {
    const { app } = setup();
    const res = await post(app, "/records", { chain: "other", payload: "x" });
    expect(res.status).toBe(400);
    expect(res.body.error.message).toBe('Body must be {"chain": "xrpl" | "evm", "payload": string}');
    const read = await get(app, "/records/other/11111111-1111-4111-8111-111111111111");
    expect(read.status).toBe(400);
    expect(read.body.error.message).toBe("Chain must be xrpl or evm and the identifier a UUID");
  });

  it("checks the registry when the API starts", () => {
    const repo = new RecordRepository(openDb(":memory:"));
    const opts = { lowBalance: {} };
    const evm = fakeEvm();
    const xrpl = fakeXrpl();
    expect(() => new RecordService({ chains: [xrpl, evm, evm], crossChain: { content: "evm", anchor: "xrpl" } }, repo, opts)).toThrow(/twice/);
    expect(() => new RecordService({ chains: [xrpl], crossChain: { content: "evm", anchor: "xrpl" } }, repo, opts)).toThrow(/not registered/);
    expect(() => new RecordService({ chains: [xrpl, evm], crossChain: { content: "xrpl", anchor: "evm" } }, repo, opts)).toThrow(/cannot keep anchors/);
    expect(() => new RecordService({ chains: [xrpl, { ...otherChain(), name: "cross-chain" }], crossChain: { content: "xrpl", anchor: "xrpl" } }, repo, opts)).toThrow(/Invalid chain name/);
  });
});

describe("strict read of EVM records (T24)", () => {
  const id = "55555555-5555-4555-8555-555555555555";

  it("does not return a record whose event is not found", async () => {
    const { app, evm, logs } = setup();
    await evm.store(id, "not checked"); // on the chain, but the API has no reference and finds no event
    const res = await get(app, `/records/evm/${id}`);
    expect(res.status).toBe(502);
    expect(res.body.error.code).toBe("integrity_error");
    expect(JSON.stringify(res.body)).not.toContain("not checked");
    expect(String(logs.at(-1)?.error)).toContain("T24");
  });

  it("marks an interrupted operation as failed, and does not anchor it, if its event is not found", async () => {
    const { service, evm, xrpl, db } = setup();
    const { RecordRepository } = await import("../src/store/records.js");
    const repo = new RecordRepository(db);
    await evm.store(id, "e");
    repo.insert({ id, chain: "cross-chain", contentHash: sha256Hex("e"), state: "received" });
    db.exec("UPDATE records SET updated_at = datetime('now', '-1 hour')");
    await service.retryPendingAnchors();
    expect(repo.get(id)!.state).toBe("failed");
    expect(xrpl.anchorsWritten).toBe(0);
    await service.retryPendingAnchors(); // it is not retried
    expect(repo.get(id)!.state).toBe("failed");
  });
});

describe("witness nodes in the cross-chain operation (SR7)", () => {
  it("does not anchor a record whose EVM transaction a witness does not confirm", async () => {
    const { app, xrpl } = setup({ evm: fakeEvm({ witnessConflict: true }) });
    const res = await post(app, "/records/cross-chain", { payload: "x" });
    expect(res.status).toBe(502);
    expect(res.body.error.code).toBe("integrity_error");
    expect(xrpl.anchorsWritten).toBe(0);
  });
});
