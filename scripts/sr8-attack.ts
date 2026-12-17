/**
 * Test of requirement SR8 against a real network (threat T19; first attack against the
 * communicator of a bridge described by Lee et al., 2023).
 *
 * An attacker deploys its own contract (contracts/src/attack/FakeRecordStore.sol), which emits an
 * event identical to the RecordStored event of the API, with the key of an existing record and the
 * hash of a forged payload. The script then checks that the EVM adapter of the API does not accept it.
 *
 * Usage (first: cd contracts && forge build):
 *   DOTENV_CONFIG_PATH=.env.testnet npm run sr8:attack -- <id of an existing EVM or cross-chain record>
 *
 * The attacker is a new random account, funded with 1 test XRP by the account of the API. Its key
 * only lives in memory and is discarded at the end. Test networks only (LR2).
 */
import "dotenv/config";
import { readFileSync } from "node:fs";
import { ContractFactory, JsonRpcProvider, Network, Wallet, formatEther, parseEther, type Contract } from "ethers";
import { EvmAdapter, IntegrityError, recordKey } from "../src/adapters/evm.js";
import { sha256Hex } from "../src/domain/hash.js";
import type { TxRef } from "../src/domain/record.js";

const id = process.argv[2];
if (!id) throw new Error("Usage: npm run sr8:attack -- <record id>");

const chainId = Number(process.env.EVM_CHAIN_ID);
const contractAddress = process.env.EVM_CONTRACT_ADDRESS!;
const explorer = chainId === 1449000 ? "https://explorer.testnet.xrplevm.org/tx/" : "";
const provider = new JsonRpcProvider(process.env.EVM_RPC_URL!, Network.from(chainId), { staticNetwork: true, cacheTimeout: -1 });
// The adapter of the API, as the API would build it (without witnesses, to test SR8 alone).
const adapter = new EvmAdapter({
  rpcUrl: process.env.EVM_RPC_URL!,
  privateKey: process.env.EVM_PRIVATE_KEY!,
  chainId,
  contractAddress,
  maxPayloadBytes: 4096,
  fromBlock: Number(process.env.EVM_FROM_BLOCK || 0),
  logsBlockRange: Number(process.env.EVM_LOGS_BLOCK_RANGE || 10000),
  readAttempts: 3,
});

let failures = 0;
async function expectRejected(label: string, fn: () => Promise<unknown>) {
  try {
    const r = await fn();
    failures++;
    console.log(`FAIL ${label}: accepted (${JSON.stringify(r)})`);
  } catch (e) {
    const ok = e instanceof IntegrityError;
    if (!ok) failures++;
    console.log(`${ok ? "OK  " : "FAIL"} ${label}: rejected (${e instanceof Error ? e.message : String(e)})`);
  }
}

async function main() {
  // 0. The real record, found by the adapter in the logs of the API contract.
  const real = await adapter.get(id);
  if (!real?.ref) throw new Error(`Record ${id} not found in the contract ${contractAddress}`);
  console.log(`Real record ${id}: ${real.payload}`);
  console.log(`  SHA-256 ${sha256Hex(real.payload)}, transaction ${real.ref.txHash}`);

  // 1. The attacker: a new account, funded with 1 test XRP.
  const api = new Wallet(process.env.EVM_PRIVATE_KEY!, provider);
  const attacker = Wallet.createRandom().connect(provider);
  await (await api.sendTransaction({ to: attacker.address, value: parseEther("1") })).wait();
  console.log(`\nAttacker account ${attacker.address} funded with 1 test XRP`);

  // 2. The attacker deploys its own contract.
  const artifact = JSON.parse(readFileSync("contracts/out/FakeRecordStore.sol/FakeRecordStore.json", "utf8"));
  const factory = new ContractFactory(artifact.abi, artifact.bytecode.object, attacker);
  const fake = (await factory.deploy()) as Contract;
  await fake.waitForDeployment();
  const fakeAddress = await fake.getAddress();
  console.log(`Fake contract deployed at ${fakeAddress} (transaction ${fake.deploymentTransaction()!.hash})`);

  // 3. It emits an event identical to the real one, with the key of the real record and a forged hash.
  const forged = JSON.stringify({ forged: "by an attacker", at: new Date().toISOString() });
  const tx = await fake.getFunction("forge")(recordKey(id), forged, "0x" + sha256Hex(forged));
  const receipt = await tx.wait();
  const fakeLog = receipt.logs[0];
  const realReceipt = await provider.getTransactionReceipt(real.ref.txHash);
  const realLog = realReceipt!.logs.find((l) => l.address.toLowerCase() === contractAddress.toLowerCase())!;
  console.log(`Forged event emitted in transaction ${tx.hash}${explorer ? ` (${explorer}${tx.hash}?tab=logs)` : ""}`);
  console.log(`  topic 0 (event)   real ${realLog.topics[0]}\n                    fake ${fakeLog.topics[0]}  ${realLog.topics[0] === fakeLog.topics[0] ? "IDENTICAL" : "different"}`);
  console.log(`  topic 1 (key)     real ${realLog.topics[1]}\n                    fake ${fakeLog.topics[1]}  ${realLog.topics[1] === fakeLog.topics[1] ? "IDENTICAL" : "different"}`);
  console.log(`  data (hash)       real ${realLog.data}\n                    fake ${fakeLog.data}  (forged)`);
  console.log(`  emitted by        real ${realLog.address}\n                    fake ${fakeLog.address}`);

  // 4. The checks of the adapter (SR8).
  console.log("\nChecks of the adapter of the API (SR8):");
  const base: TxRef = { chain: "evm", txHash: tx.hash, position: receipt.blockNumber, chainId };
  await expectRejected("reference to the forged transaction, with the address of the API contract", () =>
    adapter.get(id, { ...base, contractAddress }),
  );
  await expectRejected("reference to the forged transaction and to the fake contract", () =>
    adapter.get(id, { ...base, contractAddress: fakeAddress }),
  );
  const found = await adapter.get(id);
  const ignored = found?.payload === real.payload && found?.ref?.txHash === real.ref.txHash;
  if (!ignored) failures++;
  console.log(`${ignored ? "OK  " : "FAIL"} search in the logs without reference: ${ignored ? "the forged event is ignored and the real record is returned" : JSON.stringify(found)}`);

  const left = await provider.getBalance(attacker.address);
  console.log(`\nBalance left in the attacker account: ${formatEther(left)} test XRP (its key is discarded)`);
  console.log(failures === 0 ? "\nRESULT: SR8 MET. Events of another contract are not accepted." : `\nRESULT: ${failures} check(s) FAILED`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
