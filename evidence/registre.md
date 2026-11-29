# Registre d'evidències de les proves (PAC3)

Criteri: les proves de terminal es documenten amb la comanda i el resultat (en text). Només es fan captures de les evidències concloents, sobretot de les transaccions i els comptes que es poden veure als exploradors públics.

## T3.1 — Entorn de desenvolupament

### Comandes i resultats

| Data | Comanda (a `api/`) | Resultat |
|---|---|---|
| 2026-11-05 | `cd contracts && forge test` | 7/7 tests del contracte `RecordStore` passen |
| 2026-11-05 | `docker compose up -d` i `docker compose ps` | `rippled` (stand-alone) i `anvil` en marxa |
| 2026-11-09 | `npm run xrpl:setup` (local) | Dos comptes creats i finançats des del compte gènesi del node local |
| 2026-11-09 | `XRPL_WS_URL=wss://s.altnet.rippletest.net:51233 XRPL_STANDALONE=false npm run xrpl:setup` | Dos comptes creats i finançats pel faucet de l'XRPL Testnet |
| 2026-11-11 | `cast wallet new` | Compte nou per a l'XRPL EVM Testnet (substitueix la clau d'Anvil, que és pública) |
| 2026-11-11 | `npm test` | Vitest 5.1.0: 5 fitxers, 17/17 tests passen |
| 2026-11-11 | `git commit` | `74a3710` "T3.1: set-up fixes and .gitignore; T3.2: XRPL adapter (draft, untested)" |

### Comptes de les xarxes de prova (publicats per SR12)

| Xarxa | Funció | Adreça | Saldo inicial | Enllaç |
|---|---|---|---|---|
| XRPL Testnet | Compte de l'API | `rJARKG5rvwjoRQ4SdnLy5fnycvWHcijDTi` | 100 XRP (2026-11-09) | https://testnet.xrpl.org/accounts/rJARKG5rvwjoRQ4SdnLy5fnycvWHcijDTi |
| XRPL Testnet | Destí dels ancoratges | `rKk5t8q8ZNomWiNQdL25kCgNgXhxdPAfuW` | 100 XRP (2026-11-09) | https://testnet.xrpl.org/accounts/rKk5t8q8ZNomWiNQdL25kCgNgXhxdPAfuW |
| XRPL EVM Testnet (chainId 1449000) | Compte de l'API | `0x93a6C21B2fCAfa4c7b6A80368081E30eD3C9193b` | 197,66 XRP (2026-11-11) | https://explorer.testnet.xrplevm.org/address/0x93a6C21B2fCAfa4c7b6A80368081E30eD3C9193b |

Notes:
- Només xarxes de prova, sense fons reals (LR2). Les claus privades són a `.env` i `.env.testnet`, fora del repositori (SR3).

## T3.2 — Adaptador de l'XRP Ledger

### Comandes i resultats

| Data (UTC) | Xarxa | Comanda (a `api/`) | Resultat |
|---|---|---|---|
| 2026-11-11 19:16 | Node local stand-alone | `npm run xrpl:smoke` | Connectat (ledger 4, saldo 1000 XRP). `store` en 391 ms, tx `7BA4F30AA5A1614A32AC092D3061A63D8FC6D13EE4E0895119B43736800BFD39`, ledger 5. Lectura amb referència: OK. Lectura des de l'historial del compte (sense magatzem local): OK |
| 2026-11-11 19:17 | XRPL Testnet | `DOTENV_CONFIG_PATH=.env.testnet npm run xrpl:smoke` | Connectat (ledger 22249270, saldo 100 XRP). `store` en 6618 ms fins a ledger validat, tx `899C9867EDEC792F2C6B6BC1CA9CD5E710DDAC134F9F513B99FCC9D8353AED3E`, ledger 22249272. Lectura amb referència: OK. Lectura des de l'historial: OK |

### Evidència a la cadena (concloent — captura recomanada)

Transacció de la Testnet, vista a l'explorador (vista "Detailed"):
https://testnet.xrpl.org/transactions/899C9867EDEC792F2C6B6BC1CA9CD5E710DDAC134F9F513B99FCC9D8353AED3E/detailed

- Tipus Payment, estat Success, validada al ledger 22249272 (2026-11-11 19:17:10 UTC).
- De `rJARKG5r…` (API) a `rKk5t8q8…` (destí), 0,000001 XRP. Cost de la transacció: 0,000012 XRP.
- Memo descodificat: tipus `tfm-api/record/v1`, format `application/json`, dades `{"v":1,"id":"2c2f28e5-cf93-42c4-9464-26cde03e5707","payload":"{\"test\":\"hello XRPL\",\"at\":\"2026-11-11T19:17:03.121Z\"}"}`.
- Captura: `t32_xrpl_testnet_memo.png` (vista "Detailed" de l'explorador, presa el 2026-11-11).

## T3.3 — Adaptador EVM i contracte d'emmagatzematge

### Comandes i resultats

| Data (UTC) | Xarxa | Comanda (a `api/`) | Resultat |
|---|---|---|---|
| 2026-11-15 | — (núvol, node EVM en memòria) | prova prèvia de l'esborrany amb `evm-smoke.ts` | desplegament, `store` (188 ms), lectura amb referència i sense: OK |
| 2026-11-16 | Anvil (local, chainId 31337) | `cd contracts && PRIVATE_KEY=… forge script script/Deploy.s.sol --rpc-url http://127.0.0.1:8545 --broadcast` | `RecordStore` desplegat a `0x5FbDB2315678afecb367f032d93F642f64180aa3`, bloc 1, tx `0x4f69b202c77400c792cd24ef6479cd75d1bef0d7d17f66d1b8d271a0652ed9fc`, 804.539 de gas |
| 2026-11-16 10:31 | — | `npm test` | Vitest: 6 fitxers, 28/28 tests passen (10 de l'adaptador EVM) |
| 2026-11-16 10:31 | Anvil (local) | `npm run evm:smoke` | Compte `0xf39F…2266` (clau de prova d'Anvil, només local), bloc 1. Registre `b554bac1-9eb5-4e77-92f3-06a12d030d0b`, clau `0x2d4cfe74…d0092`, SHA-256 `ea9a6160…b5c0d2fa`. `store` en 187 ms, tx `0x2d51993953461fae3ad8296cb213c7d02fc0111e6dd277ae29b7b6f620e802ac`, bloc 2. Lectura amb referència (esdeveniment del contracte de l'API, hash comprovat): OK. Lectura sense referència (estat del contracte + esdeveniment als logs): OK |
| 2026-11-16 | XRPL EVM Testnet (chainId 1449000) | `cd contracts && PRIVATE_KEY=… forge script script/Deploy.s.sol --rpc-url https://rpc.testnet.xrplevm.org/ --broadcast` | `RecordStore` desplegat a `0x6fBc2efeb952602f8447640d27Ec145c8Bb83701`, bloc 9557799, tx `0xdf4669ad567a153438ba82b8e365a594905df22cfba6f47268079378898fcfea`, 804.539 de gas × 0,571 gwei = 0,000459 XRP (Foundry ho mostra com a "ETH", però el gas de la XRPL EVM es paga en XRP). https://explorer.testnet.xrplevm.org/address/0x6fBc2efeb952602f8447640d27Ec145c8Bb83701 |
| 2026-11-16 10:3x | XRPL EVM Testnet | `DOTENV_CONFIG_PATH=.env.testnet npm run evm:smoke` (1a execució) | Compte `0x93a6…193b`, bloc 9557826, saldo 197,6595 XRP. Registre `f214a2cb-c5f3-418a-b388-316e9fd0df87`. `store` en 4469 ms, tx `0x108f580cbe55a00739c792209b5cad1025a87291df1603029e391cd761f72455`, bloc 9557827. **Lectura amb referència: MISMATCH** (el contracte va respondre "no existeix" just després del desament). Lectura sense referència, un instant després: OK. Causa probable: l'RPC públic té diversos nodes i la lectura va anar a un node que encara no tenia el bloc. |
| 2026-11-16 10:40 | XRPL EVM Testnet | `DOTENV_CONFIG_PATH=.env.testnet npm run evm:smoke` (2a execució, **encara amb el codi sense reintents**: la còpia al Mac no s'havia actualitzat) | Registre `252ac576-635d-4239-96ac-8443a0037f07`. `store` en 7581 ms, tx `0xda1f652e449d83ec12a1524b640fef632b0e2ef24a16b3269ceb3b20ec202ec9`, bloc 9557872. Lectura amb referència: OK. Lectura sense referència: OK. Mostra que el problema és intermitent. |
| 2026-11-16 10:43 | — | `npm test` (codi amb reintents a la lectura amb referència) | 30/30 tests passen |
| 2026-11-16 10:43 | XRPL EVM Testnet | `cast call 0x6fBc…3701 "get(bytes32)(string,uint64,bool)" 0x08488dc2…59863 --rpc-url https://rpc.testnet.xrplevm.org/` | El registre de la 1a execució (el del MISMATCH) existeix: payload `{"test":"hello XRPL EVM","at":"2026-11-16T10:35:51.776Z"}`, timestamp 1794825349, `true`. Confirma que el desament era correcte i que l'error era de lectura |
| 2026-11-16 10:43 | XRPL EVM Testnet | `evm:smoke` (3a execució) | Registre `cecce1a8-ba28-4482-a023-c519cca39f2e`, `store` 4523 ms, tx `0x47c9996058dae1a76854d314e946a1379e296dcbb29ba246dadc891220251e28`, bloc 9557911. Amb referència: OK. **Sense referència: MISMATCH** (els logs encara no mostraven l'esdeveniment) |
| 2026-11-16 10:44 | XRPL EVM Testnet | `evm:smoke` (4a execució) | Registre `24fa0ba3-2f8a-46a7-98b9-a98486787773`, `store` 9392 ms, tx `0x91fe51fd8b0ce6cfe57c5ee448f49557f166204dcd0ad70b8ff0ef875dbc29b8`, bloc 9557913. Totes dues lectures: OK. L'estat inicial informava del bloc 9557911, el mateix de l'execució anterior: un altre indici que la consulta va anar a un node endarrerit |
| 2026-11-16 10:45 | — | `npm test` (reintents també a la cerca als logs) | 31/31 tests passen (13 de l'adaptador EVM) |
| 2026-11-16 10:45 | XRPL EVM Testnet | `evm:smoke` (5a) | Registre `4c5d7d51-e660-4285-be79-0c69f0b0ea7e`, `store` 7704 ms, tx `0x8b338a17dfcdbd1bafb286a698ae7740bc0ddfa7fe2aff4060ddca0af153c90f`, bloc 9557931. Totes dues lectures: OK |
| 2026-11-16 10:46 | XRPL EVM Testnet | `evm:smoke` (6a) | Registre `f04411ae-6eb1-4cab-8e86-7b43f368b03f`, `store` 4469 ms, tx `0x28dcdeb3bfce853574105db2bb13c799d81e4d74530ede7596312b421c0e978e`, bloc 9557933. Totes dues lectures: OK |
| 2026-11-16 10:46 | XRPL EVM Testnet | `evm:smoke` (7a) | Registre `7af95321-5f8b-4d45-ac9a-635a181d0ec2`, `store` 14856 ms, tx `0x7302920627bccc674efbb0602afc7fc9a26ca36f660a8fe7cb18f1a43398540c`, bloc 9557935. Totes dues lectures: OK |

Cost per registre a la XRPL EVM Testnet (diferència de saldo entre execucions): uns 0,0000929 XRP. Temps de `store` a la testnet: 4,5–14,9 s (es mesurarà amb més execucions a la T3.5).

### Verificació del codi del contracte a l'explorador

| Data (UTC) | Acció | Resultat |
|---|---|---|
| 2026-11-16 10:49 | `forge verify-contract … --verifier blockscout --verifier-url https://explorer.testnet.xrplevm.org/api/` (a `contracts/`) | Enviat (GUID `…6afadf99`); `forge verify-check`: `Fail - Unable to verify` |
| 2026-11-16 10:51 | El mateix, amb `--compiler-version v0.8.28+commit.7893614a --evm-version cancun --num-of-optimizations 0 --watch` | `Fail - Unable to verify` |
| 2026-11-16 10:53 | Formulari web "Verify & publish" (Standard JSON input), sense enviar | L'explorador només ofereix 19 versions del compilador (API `/api/v2/smart-contracts/verification/config`), cap de 0.8.x estable i cap 0.8.28. **No es pot verificar en aquesta instància de Blockscout**; no s'ha enviat el formulari |
| 2026-11-16 | Comparació manual | El bytecode compilat al Mac té la mateixa empremta de metadades (CBOR, hash IPFS `…1220 27c0b2a8…37e8`, solc 0.8.28) que el desplegat a `0x6fBc…3701`: el contracte desplegat correspon al codi font del repositori |

### Evidència a la cadena (concloent)

Transacció `0x8b338a17…c90f` (5a execució), pestanya Logs: https://explorer.testnet.xrplevm.org/tx/0x8b338a17dfcdbd1bafb286a698ae7740bc0ddfa7fe2aff4060ddca0af153c90f?tab=logs
- Esdeveniment emès pel contracte `0x6fBc…3701`. Topic 0 = `0x2f4a0734…9f46` (signatura de `RecordStored`), topic 1 = `0x48368de6…c656` (clau = keccak256 de l'id `4c5d7d51-…`), data = `0x4aed4fa2…072b` (SHA-256 del contingut, igual al que va calcular l'script).
- Captura: `t33_xrplevm_testnet_event.png`.

## T3.4 — API unificada i operació creuada

### Comandes i resultats

| Data (UTC) | Xarxa | Comanda (a `api/`) | Resultat |
|---|---|---|---|
| 2026-11-18 | — (núvol) | `npm test`, `tsc`, lint de `openapi.yaml` (Redocly) | 52/52 tests; compilació sense errors; especificació OpenAPI vàlida |
| 2026-11-18 | — (núvol, node EVM en memòria, sense XRPL) | API arrencada + peticions amb `curl` | `POST /records` (evm) 201 i lectura OK; `POST /records/cross-chain` → **202 `pending_anchor`** perquè l'XRPL no estava disponible, com preveu el disseny |
| 2026-11-19 15:31 | Local (rippled stand-alone + Anvil) | `npm run dev` + `npm run api:smoke` | `/status` 200 (totes dues cadenes connectades). Registre xrpl: 201 (170 ms) i lectura OK. Registre evm: 201 (205 ms) i lectura OK. **Operació creuada: 503 `nonce too low`** a l'EVM. Sense API key → 401; 513 bytes a xrpl → 413; nonce repetit → 409 |

Causa de l'error: `ethers.js` comparteix durant 250 ms les peticions idèntiques al node (memòria cau interna). La petició del següent nonce del compte, feta just després de l'escriptura anterior, va rebre el valor antic i Anvil va rebutjar la transacció. Correcció: desactivar aquesta memòria cau (`cacheTimeout: -1`) i enviar les escriptures EVM d'una en una (també protegeix de dues peticions simultànies). 53/53 tests. Reproduït al núvol amb la mateixa seqüència: l'escriptura creuada ja passa.
| 2026-11-19 16:34 | — | `npm test` | 53/53 tests passen (18 de l'API) |
| 2026-11-19 16:34 | Local (rippled stand-alone + Anvil) | `npm run dev` + `npm run api:smoke` | `/status` 200. xrpl: 201 (140 ms), lectura OK. evm: 201 (153 ms), lectura OK. **Operació creuada: 201 `completed` en 173 ms**, registre `992138c0-cac8-4159-bde2-8b5340329c58`, tx EVM `0x802e8c95…bb02` (bloc 5), ancoratge XRPL `952E2C080EB39765B0DCB7B5D7F1C0B9E848CF32138A56F30DE01E1788CE66A2` (ledger 8). Lectura OK. **Verificació: `valid: true`**, hash guardat = hash ancorat = `f4f44f27…a201`. Sense API key → 401; 513 bytes a xrpl → 413; nonce repetit → 409 |
| 2026-11-19 | XRPL Testnet + XRPL EVM Testnet | `DOTENV_CONFIG_PATH=.env.testnet npm run dev` + `DOTENV_CONFIG_PATH=.env.testnet npm run api:smoke` | `/status` 200 (1509 ms), totes dues cadenes connectades (ledger 22450514, bloc 9605111). xrpl: 201 (6291 ms), lectura OK (188 ms). evm: 201 (8023 ms), lectura OK (379 ms). **Operació creuada: 201 `completed` en 9222 ms**, registre `dfa9cd1f-960a-4e3d-9061-a6c4f99de52f`, tx EVM `0xaa6a8ec3d8b8243a088832a0c333312b4ddc82cd64c577b106df612bbc5c765b` (bloc 9605115), ancoratge XRPL `F7C691AEB53F73CA60E516765AAE9BB970B7A2EF058E0843BB9F9867809D64BF` (ledger 22450521). Lectura OK (344 ms). **Verificació: `valid: true`** (524 ms), hash `1829a9ab…4eb9`. Sense API key → 401; 513 bytes → 413; nonce repetit → 409 |

### Evidència a la cadena (concloent)

Ancoratge a l'XRPL Testnet, vista "Detailed": https://testnet.xrpl.org/transactions/F7C691AEB53F73CA60E516765AAE9BB970B7A2EF058E0843BB9F9867809D64BF/detailed
- Payment de `rJARKG5r…` (API) a `rKk5t8q8…`, Success, validat al ledger 22450521 (2026-11-19 15:35:42 UTC), cost 0,000012 XRP.
- Memo `tfm-api/anchor/v1` amb tots els camps de SR11: `v`, `alg: sha256`, `hash: 1829a9ab…4eb9`, `id: dfa9cd1f-…`, `evmChainId: 1449000`, `contract: 0x6fBc…3701`, `evmTx: 0xaa6a8ec3…765b`.
- Captura: `t34_xrpl_testnet_anchor.png`.

### Verificació independent (SR5)

| Data | Xarxa | Comanda | Resultat |
|---|---|---|---|
| 2026-11-19 | XRPL Testnet + XRPL EVM Testnet (nodes públics, sense l'API) | `XRPL_WS_URL=wss://s.altnet.rippletest.net:51233 EVM_RPC_URL=https://rpc.testnet.xrplevm.org/ API_XRPL_ACCOUNT=rJARKG5rvwjoRQ4SdnLy5fnycvWHcijDTi API_EVM_CONTRACT=0x6fBc2efeb952602f8447640d27Ec145c8Bb83701 npm run verify -- F7C691AE…64BF` | 9 comprovacions OK: transacció validada amb tesSUCCESS; enviada pel compte de l'API; memo `tfm-api/anchor/v1`; algoritme sha256; node EVM a la cadena 1449000; contracte de l'ancoratge = contracte publicat; el registre existeix; SHA-256 del contingut (`{"test":"api cross-chain","at":"2026-11-19T15:35:37.894Z"}`) = hash ancorat (`1829a9ab…4eb9`); l'esdeveniment `RecordStored` de la transacció EVM porta el mateix hash. **RESULT: VALID** |

## T3.5 — Proves funcionals i mesures

### Mesures repetides (`npm run measure -- 10 <xarxa>`; 10 execucions per operació, 0 errors)

Fitxers: `t35/testnet-2026-11-23T15-28-10-870Z.{csv,json}` i `t35/local-2026-11-24T10-23-18-705Z.{csv,json}`.

| Operació | Local: mediana (mín–màx) | Testnet: mediana (mín–màx) |
|---|---|---|
| Adaptador XRPL directe (`store`) | 64,5 ms (61–124) | 6,40 s (4,70–8,40) |
| Adaptador EVM directe (`store`) | 115,5 ms (104–252) | 5,83 s (4,40–9,01) |
| API `POST /records` xrpl | 66,5 ms (12–142) | 6,51 s (6,37–11,14) |
| API `POST /records` evm | 111 ms (101–127) | 10,19 s (5,35–17,65) |
| API `POST /records/cross-chain` | 139,5 ms (120–373) | 12,60 s (9,38–18,87) |
| API `GET .../verify` | 34,5 ms (31–48) | 2,53 s (1,16–2,83) |

- Temps afegit per l'API (diferència de medianes, NFR6): **local: +2 ms (xrpl) i −4,5 ms (evm)**, és a dir, inapreciable. Testnet: +115 ms (xrpl) i +4,36 s (evm); a l'EVM la diferència no és processament de l'API (en local és zero) sinó la variabilitat de la xarxa pública entre les dues tandes i que `ethers.js` comprova la inclusió cada 4 s.
- Cost per operació (diferència de saldos): registre XRPL 0,000013 XRP (comissió 12 drops + 1 drop) en local i testnet; registre EVM 0,0000929 XRP a la testnet. A través de l'API, cada iteració (registre xrpl + registre evm + operació creuada) va costar 0,000026 XRP a l'XRPL (2 transaccions) i 0,000205 XRP a l'EVM (2 transaccions).

### Còpia de l'activitat de l'XRPL Testnet abans del reinici del 25/11/2026

`DOTENV_CONFIG_PATH=.env.testnet npm run save-evidence` (2026-11-24 10:22 UTC) → `xrpl-testnet-2026-11-24/`: `server_info.json`, `account_info_api.json`, `account_info_destination.json`, `account_tx_api.json` (historial complet) i `summary.md`. 34 transaccions del compte de l'API, totes `tesSUCCESS`: 1 finançament del faucet, 22 registres (`tfm-api/record/v1`) i 11 ancoratges (`tfm-api/anchor/v1`). Inclou les transaccions de les figures (`899C9867…` i `F7C691AE…`).

### Cobertura de tests (NFR5) i Docker (NFR3)

| Data | On | Comanda | Resultat |
|---|---|---|---|
| 2026-11-24 | Núvol | `npm run coverage` (Vitest 5.1 + `@vitest/coverage-v8`) | 53/53 tests. Codi principal (`src/`, sense `index.ts`): **línies 92,5 %, sentències 89 %, funcions 94,9 %, branques 77,6 %** (objectiu de NFR5: 70 %). `npm audit`: 0 vulnerabilitats |
| 2026-11-24 | Núvol (sense Docker) | Passos del `Dockerfile` reproduïts a mà: `npm ci`, `npm run build`, `npm prune --omit=dev`, `node dist/index.js` | L'API compilada arrenca, respon `/status` i la comprovació de salut (healthcheck) retorna 0 |
| 2026-11-24 | Mac | `npm install` + `npm run coverage` | 53/53 tests; cobertura idèntica a la del núvol (línies 92,5 %, sentències 89 %); 0 vulnerabilitats |
| 2026-11-24 | Mac (Docker) | `docker compose --profile api up -d --build` | Imatge construïda (74,8 s) i contenidor `api-api-1` arrencat |
| 2026-11-24 | Mac (API a Docker) | `npm run api:smoke` | L'API del contenidor respon (401/413/409 correctes), però les xarxes locals s'havien reiniciat: rippled sense els comptes ("Account not found") i Anvil al bloc 0, sense el contracte. L'escriptura EVM a una adreça sense contracte "té èxit" sense fer res; l'adaptador ho va detectar perquè faltava l'esdeveniment `RecordStored` (502, SR8). Millora: en arrencar, l'adaptador comprova que hi ha codi a l'adreça del contracte (54/54 tests) |
| 2026-11-24 | Mac | Diagnòstic: `curl` a `127.0.0.1:8545` (bloc 36) i `docker compose exec api … anvil:8545` (bloc 2); `lsof` dels ports 8545 i 6006 | **Hi havia dos motors de Docker alhora**: Docker Desktop ocupava els ports del Mac (amb les seves pròpies xarxes locals) i el CLI `docker` parlava amb OrbStack, on corria el contenidor de l'API. El Mac i el contenidor parlaven amb nodes diferents. Solució: tancar Docker Desktop, reiniciar els contenidors d'OrbStack (`docker compose --profile api restart`), tornar a crear els comptes XRPL i a desplegar el contracte (`0x5FbDB2315678afecb367f032d93F642f64180aa3`, bloc 1) i recrear només l'API amb `--no-deps` |
| 2026-11-24 | Local, **API dins de Docker** (OrbStack) | `docker compose --profile api up -d --force-recreate --no-deps api` + `npm run api:smoke` | `/status` 200 (totes dues cadenes connectades). xrpl 201 (102 ms), lectura OK. evm 201 (139 ms), lectura OK. Operació creuada 201 `completed` (146 ms), ancoratge `782C05DC4D7851EABB7266DC0CFAE13B772DAEC298D3D8F3E30CE7F4FFC9B279`. Verificació `valid: true`. 401/413/409 correctes. **NFR3 complert** |
| 2026-11-24 | Núvol | `npm run coverage` (amb la comprovació nova del contracte) | 54/54 tests; línies 92,8 %, sentències 89,3 %, funcions 94,9 %, branques 78,2 % |

### Reinici de l'XRPL Testnet

| Data (UTC) | Comprovació | Resultat |
|---|---|---|
| 2026-11-25 18:25 | Explorador: compte `rJARKG5r…` i pàgina principal | Encara no reiniciada: el compte existia amb tot l'historial i la xarxa era al ledger 22.606.656 |
| 2026-11-26 | Explorador: compte `rJARKG5r…` i pàgina principal | **Reiniciada**: el compte ja no té dades i la xarxa torna a començar (ledger ~15.797) |
| 2026-11-26 | API de GitHub | Repositori `sergialfonso77/xrpl-evm-interop-api` **públic** (`"visibility": "public"`), últim commit `f1ba894` |
| 2026-11-26 | `DOTENV_CONFIG_PATH=.env.testnet npm run xrpl:refund` | Compte de l'API `rJARKG5rvwjoRQ4SdnLy5fnycvWHcijDTi` finançat de nou pel faucet (100 XRP). Compte de destí `rKk5t8q8ZNomWiNQdL25kCgNgXhxdPAfuW` creat de nou amb 10 XRP: tesSUCCESS, tx `6B1D8725EDB06E81E08C50B6E78FB9FEAB6E014614B59FD55A6753D9359EAF50`. Mateixes adreces que abans del reinici |
| 2026-11-26 | `DOTENV_CONFIG_PATH=.env.testnet npm run api:smoke` (1r intent) | Totes les peticions 401: el port 3000 l'ocupava el contenidor de l'API local, i el script de la testnet hi va enviar la seva clau. Cal aturar el contenidor (`docker compose --profile api stop api`) abans d'arrencar l'API de la testnet |
| 2026-11-26 | `DOTENV_CONFIG_PATH=.env.testnet npm run dev` + `npm run api:smoke` (després del reinici) | `/status` 200 (XRPL ledger 16117, saldo 89,999988 XRP; XRPL EVM bloc 9708797). xrpl 201 (6109 ms), lectura OK. evm 201 (8067 ms), lectura OK. **Operació creuada 201 `completed` (18966 ms)**, registre `244322ff-d9a6-4d4e-b82b-f2ecb0f38748`, tx EVM `0xe8d12501093151498fb0b0989604e96833cd2a7300a724008cab91c9036f43fb` (bloc 9708801), **ancoratge `4AD29571AC9475ED670B049F2C534DDCD34EF985F31D5C03BE85B7CD31BE7D4C`** (ledger 16127). Lectura OK. Verificació `valid: true` (hash `f403a245…0195`). 401/413/409 correctes |
| 2026-11-26 | `npm run verify -- 4AD29571…7D4C` (nodes públics, sense l'API) | 9 comprovacions OK; SHA-256 del contingut (`{"test":"api cross-chain","at":"2026-11-26T16:05:47.963Z"}`) = hash ancorat = hash de l'esdeveniment (`f403a245…0195`). **RESULT: VALID** |

## Revisió independent i correccions (2026-11-27)

Informe complet: `auditoria-independent-2026-11-27.md`. Corregits al núvol i comprovats (62/62 tests; cobertura línies 92,6 %, sentències 89,4 %; OpenAPI vàlida; prova contra un node EVM local: petició sense clau amb JSON incorrecte → 401, ruta desconeguda → 404 en JSON, id en majúscules → 200, operació creuada sense XRPL → 202):
- Transaccions XRPL enviades d'una en una (cua d'escriptura).
- Lectures XRPL: només transaccions validades i amb `tesSUCCESS`.
- Límit de 512 bytes: també es comprova la mida del memo codificat, amb un missatge clar.
- La clau de l'API es comprova abans de llegir el cos de la petició.
- Les operacions creuades aturades en un estat intermedi (més de 10 minuts sense canvis) es reprenen.
- Identificadors en majúscules acceptats; rutes desconegudes amb resposta JSON.
- README: adreces publicades (SR12), rotació de claus (SR10), limitacions conegudes; OpenAPI amb els codis 500 i 502.
Pendent: repetir la prova completa al Mac (local i testnet) amb aquest codi.
| 2026-11-27 10:07 | Testnet, codi corregit: `npm run dev` + `npm run api:smoke` | `/status` 200. xrpl 201 (4891 ms), lectura OK. evm 201 (8060 ms), lectura OK. Operació creuada 201 `completed` (8551 ms), registre `4b5c6c40-9f4f-4703-a5e8-aecca6400003`, tx EVM `0xec12e7a0…9662` (bloc 9719447), ancoratge `D9D6112055DC5F3317B16464F4262DB0B86BF5F5C356A896F9DA4057D517DBEB` (ledger 36083). Verificació `valid: true`. 401/413/409 correctes |
| 2026-11-27 | `npm run verify -- D9D61120…DBEB` | 9 comprovacions OK. **RESULT: VALID** |
| 2026-11-27 11:06 | Mac: `npm test` (codi corregit) | 62/62 tests passen |
