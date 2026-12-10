import { deserializeAddress, MeshWallet } from "@meshsdk/core";

import { CoopLimit, selectSigners } from "./cooplimit.js";
import { isDeployed } from "./deployment.js";
import {
  createProvider,
  createWallet,
  deploymentPath,
  loadDeployment,
  loadEnv,
  resolveNetwork,
  waitForTx,
  type ChainProvider,
  type CoopEnv,
} from "./node.js";
import type { CoopDeployment } from "./deployment.js";

export type Session = {
  env: CoopEnv;
  provider: ChainProvider;
  deployment: CoopDeployment;
  wallets: MeshWallet[];
  coop: CoopLimit;
};

export async function openSession(): Promise<Session> {
  const loaded = loadEnv();
  if (!loaded.ok) {
    throw new Error(`Missing configuration: ${loaded.missing.join(", ")}. See off-chain/.env.example.`);
  }
  const env = loaded.env;
  if (env.network === "mainnet") throw new Error("CoopLimit refuses mainnet.");
  const deployment = loadDeployment(deploymentPath(env.network));
  if (deployment === null || !isDeployed(deployment)) {
    throw new Error(`No deployment at ${deploymentPath(env.network)}.`);
  }
  const provider = createProvider(env.provider);
  const network = await resolveNetwork(env, provider);
  const wallets: MeshWallet[] = [];
  for (const words of env.officers.length > 0 ? env.officers : [env.mnemonic]) {
    wallets.push(await createWallet(provider, words, env.networkId));
  }
  const coop = new CoopLimit({ provider, network, deployment, payer: wallets[0] });
  return { env, provider, deployment, wallets, coop };
}

export async function officerSigners(coop: CoopLimit, wallets: MeshWallet[]) {
  const view = await coop.view();
  const available = [];
  for (const wallet of wallets) {
    const { pubKeyHash } = deserializeAddress(await wallet.getChangeAddress());
    if (pubKeyHash) available.push({ hash: pubKeyHash, wallet });
  }
  const chosen = selectSigners(view.officers, view.threshold, available);
  return { view, hashes: chosen.map((item) => item.hash), wallets: chosen.map((item) => item.wallet) };
}

export async function submit(
  built: { sign: (input: { signers: MeshWallet[] }) => Promise<unknown>; submit: () => Promise<unknown>; txHash: string },
  wallets: MeshWallet[],
  provider: ChainProvider,
  address: string,
): Promise<string> {
  await built.sign({ signers: wallets });
  await built.submit();
  await waitForTx(provider, built.txHash, address);
  return built.txHash;
}
