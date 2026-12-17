import { z } from "zod";

/**
 * Configuration of the API, read from environment variables (SR3: no secrets in the code).
 * Each variable is validated at start-up, so that a wrong configuration fails early.
 */
/** A comma-separated list of URLs with the given scheme; empty or missing means an empty list. */
const urlList = (scheme: RegExp, description: string) =>
  z
    .string()
    .default("")
    .transform((v, ctx) => {
      const urls = v.split(",").map((u) => u.trim()).filter(Boolean);
      if (urls.some((u) => !scheme.test(u))) {
        ctx.addIssue({ code: "custom", message: `must be a comma-separated list of ${description}` });
        return z.NEVER;
      }
      return urls;
    });

const schema = z.object({
  PORT: z.coerce.number().int().positive().default(3000),
  // Comma-separated list of API keys accepted by the API (SR1).
  // Clients of the API (SR1): "id:secret,id:secret". The secret signs the requests and is never sent.
  API_KEYS: z.string().min(1).transform((v, ctx) => {
    const clients: Array<{ id: string; secret: string }> = [];
    for (const entry of v.split(",").map((e) => e.trim()).filter(Boolean)) {
      const i = entry.indexOf(":");
      const id = i > 0 ? entry.slice(0, i) : "";
      const secret = i > 0 ? entry.slice(i + 1) : "";
      if (!/^[A-Za-z0-9_-]{1,64}$/.test(id) || secret.length < 16 || clients.some((c) => c.id === id)) {
        // The message never shows the secret.
        ctx.addIssue({ code: "custom", message: "each entry must be id:secret, with a unique id of letters, digits, _ or - and a secret of at least 16 characters" });
        return z.NEVER;
      }
      clients.push({ id, secret });
    }
    return clients;
  }),
  // Maximum age of a request timestamp, in seconds (SR4).
  REQUEST_MAX_AGE_SECONDS: z.coerce.number().int().positive().default(300),
  // Write requests allowed per client and minute (SR13).
  RATE_LIMIT_PER_MINUTE: z.coerce.number().int().positive().default(30),
  // Balances under which the status reports a warning, in XRP (SR13).
  XRPL_LOW_BALANCE: z.coerce.number().nonnegative().default(20),
  EVM_LOW_BALANCE: z.coerce.number().nonnegative().default(1),
  // Interval between retries of the pending anchors, in seconds (Section 3.2.4).
  ANCHOR_RETRY_SECONDS: z.coerce.number().int().positive().default(60),
  // Size limits of the payload in bytes (SR2).
  MAX_XRPL_PAYLOAD_BYTES: z.coerce.number().int().positive().default(512),
  MAX_EVM_PAYLOAD_BYTES: z.coerce.number().int().positive().default(4096),

  // XRP Ledger (local rippled in stand-alone mode or XRPL Testnet).
  XRPL_WS_URL: z.string().url(),
  XRPL_SEED: z.string().min(1),
  // Second account of the API that receives the minimal payments used to carry memos.
  XRPL_ANCHOR_DESTINATION: z.string().min(1),
  // true only for a local rippled in stand-alone mode (the adapter closes the ledgers itself).
  XRPL_STANDALONE: z.enum(["true", "false"]).default("false").transform((v) => v === "true"),

  // EVM chain (local Anvil or XRPL EVM testnet).
  EVM_RPC_URL: z.string().url(),
  EVM_PRIVATE_KEY: z.string().regex(/^0x[0-9a-fA-F]{64}$/, "must be a 0x-prefixed 32-byte hex key"),
  EVM_CHAIN_ID: z.coerce.number().int().positive(),
  // Address of the RecordStore contract of the API, written after it is deployed (empty until then).
  EVM_CONTRACT_ADDRESS: z.preprocess((v) => (v === "" ? undefined : v), z.string().regex(/^0x[0-9a-fA-F]{40}$/).optional()),
  // Block in which the contract was deployed: searches without a transaction reference start there.
  EVM_FROM_BLOCK: z.preprocess((v) => (v === "" ? undefined : v), z.coerce.number().int().nonnegative().default(0)),
  EVM_LOGS_BLOCK_RANGE: z.preprocess((v) => (v === "" ? undefined : v), z.coerce.number().int().positive().default(10000)),

  // Local store (SQLite).
  // Witness nodes of other operators (SR7): comma-separated URLs; empty means no witnesses.
  XRPL_WITNESS_URLS: urlList(/^wss?:\/\//, "WebSocket URLs (ws:// or wss://)"),
  EVM_WITNESS_URLS: urlList(/^https?:\/\//, "HTTP URLs (http:// or https://)"),
  DB_PATH: z.string().default("./data/api.sqlite"),
  // Optional file for the log of the operations (SR6); it is always written to the standard output too.
  LOG_PATH: z.preprocess((v) => (v === "" ? undefined : v), z.string().optional()),
});

export type Config = z.infer<typeof schema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = schema.safeParse(env);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
    throw new Error(`Invalid configuration: ${issues}`);
  }
  return parsed.data;
}
