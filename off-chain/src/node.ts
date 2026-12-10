import { existsSync, readFileSync, writeFileSync } from "node:fs";

import { config as loadDotenv } from "dotenv";
import {
  BlockfrostProvider,
  KoiosProvider,
  MeshWallet,
  YaciProvider,
  customNetwork,
  type IFetcher,
  type NetworkInput,
} from "@meshsdk/core";

import type { CoopDeployment } from "./deployment.js";
import { chainTime } from "./cooplimit.js";

const NETWORK_IDS = { preview: 0, preprod: 0, mainnet: 1 } as const;
export type NetworkName = keyof typeof NETWORK_IDS;

export type ChainProvider = BlockfrostProvider | YaciProvider | KoiosProvider;

export type ProviderConfig =
  | { kind: "yaci"; url: string; adminUrl?: string }
  | { kind: "blockfrost"; projectId: string }
  | { kind: "koios"; token: string; network: NetworkName }
  | { kind: "demeter"; url: string };

export type CoopEnv = {
  network: NetworkName;
  networkId: 0 | 1;
  provider: ProviderConfig;
  mnemonic: string[];
  officers: string[][];
  suppliers: string[];
};

export type EnvResult = { ok: true; env: CoopEnv } | { ok: false; missing: string[] };

const demeterUrl = (network: NetworkName, apiKey: string) =>
  `https://${apiKey}.cardano-${network}.blockfrost-m1.demeter.run/api/v0`;

export function loadEnv(envFiles = ["../.env", ".env.local", ".env", "../.env.local"]): EnvResult {
  for (const path of envFiles) {
    if (existsSync(path)) loadDotenv({ path, override: false });
  }

  const network = (process.env.CARDANO_NETWORK ?? "preprod") as NetworkName;
  const mnemonicRaw = process.env.MNEMONIC ?? "";
  const indexerUrl = (process.env.INDEXER_URL ?? "").trim();
  const blockfrost = (process.env.BLOCKFROST_PROJECT_ID ?? "").trim();
  const koios = (process.env.KOIOS_TOKEN ?? process.env.KOIOS_API_KEY ?? "").trim();
  const demeter = (process.env.DEMETER_API_KEY ?? "").trim();

  const missing: string[] = [];
  if (!(network in NETWORK_IDS)) missing.push("CARDANO_NETWORK (preview, preprod, or mainnet)");

  let provider: ProviderConfig;
  if (indexerUrl) {
    const adminUrl = (process.env.YACI_ADMIN_URL ?? "").trim();
    provider = { kind: "yaci", url: indexerUrl, adminUrl: adminUrl || undefined };
  } else if (blockfrost) {
    provider = { kind: "blockfrost", projectId: blockfrost };
  } else if (koios) {
    provider = { kind: "koios", token: koios, network: network in NETWORK_IDS ? network : "preprod" };
  } else if (demeter) {
    provider = { kind: "demeter", url: demeterUrl(network in NETWORK_IDS ? network : "preprod", demeter) };
  } else {
    // Public Koios answers without a token. An empty Bearer header is rejected.
    provider = {
      kind: "koios",
      token: "",
      network: network in NETWORK_IDS ? network : "preprod",
    };
  }

  if (!mnemonicRaw.trim()) missing.push("MNEMONIC");
  if (missing.length > 0) return { ok: false, missing };

  const officers = [1, 2, 3].map((index) => {
    const raw = process.env[`OFFICER${index}_MNEMONIC`] ?? (index === 1 ? mnemonicRaw : "");
    return raw.trim() ? raw.trim().split(/\s+/) : [];
  });

  return {
    ok: true,
    env: {
      network,
      networkId: NETWORK_IDS[network],
      provider,
      mnemonic: mnemonicRaw.trim().split(/\s+/),
      officers: officers.filter((words) => words.length > 0),
      suppliers: (process.env.SUPPLIER_ADDRESSES ?? "")
        .split(",")
        .map((address) => address.trim())
        .filter(Boolean),
    },
  };
}

export function createProvider(config: ProviderConfig): ChainProvider {
  if (config.kind === "yaci") {
    return config.adminUrl ? new YaciProvider(config.url, config.adminUrl) : new YaciProvider(config.url);
  }
  if (config.kind === "koios") {
    const network = config.network === "mainnet" ? "api" : config.network;
    // A token argument, even "", sets `Authorization: Bearer …`, which Koios rejects.
    return config.token ? new KoiosProvider(network, config.token) : new KoiosProvider(network);
  }
  if (config.kind === "demeter") return new BlockfrostProvider(config.url);
  return new BlockfrostProvider(config.projectId);
}

export async function resolveNetwork(env: CoopEnv, provider: ChainProvider): Promise<NetworkInput> {
  if (env.provider.kind !== "yaci") return env.network;
  let slotLengthMs = 1000;
  let epochLength = 432000;
  let magic: number | undefined;
  try {
    const genesis = await provider.get("genesis");
    if (Number(genesis?.slot_length) > 0) slotLengthMs = Number(genesis.slot_length) * 1000;
    if (Number(genesis?.epoch_length) > 0) epochLength = Number(genesis.epoch_length);
    if (Number.isSafeInteger(genesis?.network_magic)) magic = genesis.network_magic;
  } catch {
    // Yaci Store has no genesis route. One-second slots are the devnet default.
  }
  // Yaci Store only. Preprod Koios has no blocks/latest; chainTime reads /tip there.
  const block = await provider.get("blocks/latest");
  const slot = Number(block?.slot);
  const time = Number(block?.time);
  if (!Number.isFinite(slot) || !Number.isFinite(time)) {
    throw new Error("The devnet did not return a latest block.");
  }
  return customNetwork({
    name: "devnet",
    magic,
    systemStart: time * 1000 - slot * slotLengthMs,
    slotLengthMs,
    epochLength,
  });
}

export function deploymentPath(network: string): string {
  return network === "preprod" ? "../deployments/preprod.json" : `../deployments/${network}.json`;
}

export function loadDeployment(path = deploymentPath(process.env.CARDANO_NETWORK ?? "preprod")): CoopDeployment | null {
  if (!existsSync(path)) return null;
  return JSON.parse(readFileSync(path, "utf8")) as CoopDeployment;
}

export function saveDeployment(deployment: CoopDeployment, path = deploymentPath(deployment.network)): void {
  writeFileSync(path, `${JSON.stringify(deployment, null, 2)}\n`);
}

export async function createWallet(provider: ChainProvider, words: string[], networkId: 0 | 1): Promise<MeshWallet> {
  const wallet = new MeshWallet({
    networkId,
    fetcher: provider,
    submitter: provider,
    key: { type: "mnemonic", words },
  });
  await wallet.init();
  return wallet;
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export async function waitForTx(
  provider: { fetchUTxOs: IFetcher["fetchUTxOs"]; fetchAddressUTxOs: IFetcher["fetchAddressUTxOs"] },
  txHash: string,
  address?: string,
  timeoutMs = 180_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      if (
        (await provider.fetchUTxOs(txHash)).length > 0 &&
        (address === undefined ||
          (await provider.fetchAddressUTxOs(address)).some((utxo) => utxo.input.txHash === txHash))
      ) {
        return;
      }
    } catch {
      // The indexer has not seen the transaction yet.
    }
    await wait(2000);
  }
  throw new Error(`Transaction ${txHash} was not confirmed in time.`);
}

export async function waitUntil(provider: ChainProvider, time: number, timeoutMs = 600_000): Promise<void> {
  const pause = time - Date.now();
  if (pause > 0) await wait(pause);
  const deadline = Date.now() + timeoutMs;
  while ((await chainTime(provider)) < time) {
    if (Date.now() > deadline) throw new Error("The chain did not advance in time.");
    await wait(2000);
  }
}

function errorText(err: unknown): string {
  if (typeof err === "string") return err;
  if (err instanceof Error) return `${err.message} ${JSON.stringify(err)}`;
  try {
    return JSON.stringify(err);
  } catch {
    return String(err);
  }
}

/** The Yaci faucet returns 500 "Topup failed" while it is still producing its first blocks. */
export function isRetryableTopup(err: unknown): boolean {
  return /Topup failed|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|fetch failed|socket|timed out|"status"\s*:\s*500|\bstatus\b\s*[:=]?\s*500/i.test(
    errorText(err),
  );
}

export async function retryTopup(
  run: () => Promise<void>,
  options?: { attempts?: number; pause?: (ms: number) => Promise<void> },
): Promise<void> {
  const attempts = options?.attempts ?? 5;
  const pause = options?.pause ?? wait;
  let last: unknown;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      await run();
      return;
    } catch (err) {
      last = err;
      if (!isRetryableTopup(err) || attempt === attempts) throw err;
      await pause(2_000 * attempt);
    }
  }
  throw last;
}

export async function topupOnDevnet(provider: ChainProvider, address: string, ada: string): Promise<boolean> {
  if (!(provider instanceof YaciProvider)) return false;
  await retryTopup(() => provider.addressTopup(address, ada));
  return true;
}

export function explorerTx(network: string, txHash: string): string {
  if (network === "mainnet") return `https://cexplorer.io/tx/${txHash}`;
  if (network === "preview") return `https://preview.cexplorer.io/tx/${txHash}`;
  return `https://preprod.cardanoscan.io/transaction/${txHash}`;
}
