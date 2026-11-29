# Evidence of the tests (PAC3)

This folder contains the evidence of the functional tests of the API described in the report of the
master's thesis (Chapter 4 and Appendix A). Only test networks were used, without real funds (LR2).
No private key, seed or API key appears in these files (SR3).

| File or folder | Content |
|---|---|
| `registre.md` | Record of evidence: every test run, with its date, network, command and result (transaction hashes, times, number of tests). Written in Catalan during the work. |
| `screenshots/` | Screenshots of the public explorers used in the report: a record on the XRPL Testnet (`t32`), the `RecordStored` event on the XRPL EVM Testnet (`t33`), and an anchor before (`t34`) and after (`t36`) the reset of the XRPL Testnet. |
| `measurements/` | Results of `npm run measure -- 10` (10 executions per operation) on the local networks and on the public test networks, in CSV and JSON. |
| `xrpl-testnet-history-2026-11-24/` | Complete history of the XRPL Testnet account of the API, saved with `npm run save-evidence` on 24 November 2026, before the reset of that network: 34 transactions, all `tesSUCCESS` (1 faucet funding, 22 records and 11 anchors). `summary.md` lists them. |
| `independent-review-2026-11-27.md` | Report of the independent review of the repository and what was done with each finding. |

## Published addresses (SR12)

| Network | Role | Address |
|---|---|---|
| XRPL Testnet | API account | `rJARKG5rvwjoRQ4SdnLy5fnycvWHcijDTi` |
| XRPL Testnet | Destination of the memo payments | `rKk5t8q8ZNomWiNQdL25kCgNgXhxdPAfuW` |
| XRPL EVM Testnet (chain 1449000) | API account (writer) | `0x93a6C21B2fCAfa4c7b6A80368081E30eD3C9193b` |
| XRPL EVM Testnet (chain 1449000) | `RecordStore` contract (deployed in block 9557799) | `0x6fBc2efeb952602f8447640d27Ec145c8Bb83701` |

Explorers: https://testnet.xrpl.org and https://explorer.testnet.xrplevm.org

## Reset of the XRPL Testnet

The XRPL Testnet was reset on 25 November 2026 and its previous transactions were deleted. The transactions
of the API before that date can no longer be found in the explorer; they are documented by the saved
history in `xrpl-testnet-history-2026-11-24/`. The accounts were funded again with the same addresses, and
the transactions after the reset (for example the anchors `4AD29571…7D4C` and `D9D61120…DBEB`) can be checked
in the explorer and with `npm run verify`. The XRPL EVM Testnet was not affected.
