# Independent review of the repository (2026-11-27)

Reviewer: a separate AI agent (Claude) with no context of the project, given only the public repository
(commit 6716be6) and the list of requirements. It ran: npm ci, typecheck, tests (54/54), coverage (92.8 % lines),
npm audit (0), Redocly lint (valid, 1 warning), a secrets scan of the git history (clean) and an end-to-end run
against a local EVM node (ganache) with the XRP Ledger unavailable. No Docker, no XRPL node, no public test networks.

## Requirements (reviewer's verdict)
Met: FR2, FR4, FR7, NFR5, SR1, SR3, SR8, SR11, LR1, LR3; FR3 (EVM end to end, XRPL with mocks); FR1, FR6 (with mocks/fakes)
Met with caveats: NFR1 (undocumented 500/502 in some routes), SR4 (nonce not bound to the body), SR13 (in-memory fixed window), LR2
Partly: FR5 (anchor only with fakes here), NFR2 (chain names hard-coded outside the adapters), NFR6 (measured in a script, not in tests),
        SR2 (512-byte limit wrong with JSON escaping), SR9 (XRPL reads ignore the transaction result), SR10 (rotation not documented),
        SR12 (addresses printed, not published in the README)
Not met (deferred by the author): SR6, SR7
Not verifiable here: NFR3 (no Docker), NFR4, SR5 (script reviewed, not run)

## Bugs and risks (most severe first)
1. XRPL writes are not serialised (xrpl.ts): concurrent stores/anchors/retry can get the same Sequence.
2. 512-byte limit checks raw bytes, but the memo JSON-escapes the payload: 512 '"' characters → 413.
3. XRPL reads (extractMemo) do not check meta.TransactionResult: a failed (tec) anchor could be accepted. Confirmed by reading the code.
4. Internal error details (node URLs, connection errors) returned in /status, 503 messages and lastError.
5. Body parsed before authentication (express.json before authenticate): unauthenticated bad JSON → 400 instead of 401. Confirmed.
6. Rate limit and nonce applied before body validation: invalid requests use the budget and burn the nonce.
7. Operations left in received/final_on_evm after a crash are never retried.
8. "Never anchored twice" only within the history-page limit (10×200 transactions).
9. Search without index uses getLogs from block 0 to latest: may hit range limits on public RPCs.
10. Minor: case-sensitive ids; HTML 404 for unknown routes; network check cached forever; measure.ts NaN if all runs fail and shares the XRPL account with the running API.

## Documentation claims not fully supported
README "finality checks tested on the public test networks" (no automated test); "never anchored twice" (bounded);
SR10/SR12 presented as covered; "secrets only read from .env" (env variables also work); NFR6 "measured in the tests".
