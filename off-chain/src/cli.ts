import { MeshWallet } from "@meshsdk/core";

import { ATTACKS, type AttackId } from "./parameters.js";
import { CoopLimit, chainTime, paymentKeyHash, selectSigners } from "./cooplimit.js";
import { deployTreasury } from "./deploy.js";
import { isDeployed } from "./deployment.js";
import { attackHeadline, CoopRefusal } from "./review.js";
import {
  createProvider,
  createWallet,
  deploymentPath,
  explorerTx,
  loadDeployment,
  loadEnv,
  resolveNetwork,
  saveDeployment,
  topupOnDevnet,
  waitForTx,
  waitUntil,
  type CoopEnv,
} from "./node.js";

function requireEnv(): CoopEnv {
  const loaded = loadEnv();
  if (!loaded.ok) {
    throw new Error(`Missing configuration: ${loaded.missing.join(", ")}. See .env.example.`);
  }
  return loaded.env;
}

async function connect() {
  const env = requireEnv();
  const deployment = loadDeployment(deploymentPath(env.network));
  if (deployment === null || !isDeployed(deployment)) {
    throw new Error(`No deployment at ${deploymentPath(env.network)}. Run: npx tsx src/cli.ts deploy`);
  }
  const provider = createProvider(env.provider);
  const network = await resolveNetwork(env, provider);
  const wallets = [];
  for (const words of env.officers.length > 0 ? env.officers : [env.mnemonic]) {
    wallets.push(await createWallet(provider, words, env.networkId));
  }
  const coop = new CoopLimit({ provider, network, deployment, payer: wallets[0]! });
  return { env, provider, network, wallets, coop, deployment };
}

async function signAndSend(
  built: Awaited<ReturnType<CoopLimit["pay"]>>,
  wallets: MeshWallet[],
  provider: ReturnType<typeof createProvider>,
  address: string,
): Promise<string> {
  await built.sign({ signers: wallets });
  await built.submit();
  await waitForTx(provider, built.txHash, address);
  return built.txHash;
}

function printTx(network: string, hash: string): void {
  console.log(`  tx: ${hash}`);
  console.log(`  ${explorerTx(network, hash)}`);
}

async function deploy(): Promise<void> {
  const env = requireEnv();
  const existing = loadDeployment(deploymentPath(env.provider.kind === "yaci" ? "devnet" : env.network));
  if (existing && isDeployed(existing)) {
    console.log(`Already deployed (${existing.stage ?? "done"}). Wallet ${existing.walletAddress}`);
    console.log("A partial file is not resumed automatically: the one-shot seeds are spent. Move that file aside to deploy again.");
    return;
  }
  const provider = createProvider(env.provider);
  const network = await resolveNetwork(env, provider);
  const words = env.officers.length >= 2 ? env.officers : [env.mnemonic, ...env.officers];
  const unique = [...new Map(words.map((entry) => [entry.join(" "), entry])).values()];
  if (unique.length < 2) {
    throw new Error("Set OFFICER2_MNEMONIC and OFFICER3_MNEMONIC. Two distinct officer keys are required.");
  }
  const officers = [];
  for (const mnemonic of unique.slice(0, 3)) {
    const wallet = await createWallet(provider, mnemonic, env.networkId);
    const address = await wallet.getChangeAddress();
    if (await topupOnDevnet(provider, address, "10000")) {
      console.log(`Funded ${address.slice(0, 24)}… from the devnet faucet.`);
    }
    officers.push(wallet);
  }
  const suppliers = env.suppliers;
  if (suppliers.length === 0) {
    throw new Error("Set SUPPLIER_ADDRESSES to one or more bech32 addresses. A supplier is not generated.");
  }
  if (env.network === "mainnet") {
    throw new Error("CoopLimit refuses mainnet.");
  }
  const { deployment, txHashes } = await deployTreasury({
    provider,
    network,
    networkName: env.provider.kind === "yaci" ? "devnet" : env.network,
    networkId: env.networkId,
    officers,
    suppliers,
  });
  saveDeployment(deployment);
  console.log(`Treasury deployed. Record saved to ${deploymentPath(deployment.network)}.`);
  console.log(`  wallet: ${deployment.walletAddress}`);
  console.log(`  policy: ${deployment.walletPolicyId}`);
  for (const hash of txHashes) printTx(deployment.network, hash);
}

async function status(): Promise<void> {
  const { coop } = await connect();
  const view = await coop.view(await chainTime((await connect()).provider));
  const ada = (value: bigint) => `${Number(value) / 1_000_000} ADA`;
  console.log(`Treasury ${view.walletAddress}`);
  console.log(`  balance: ${ada(view.balanceLovelace)}`);
  console.log(`  this period: ${ada(view.maxSpendLovelace - view.remainingLovelace)} used, ${ada(view.remainingLovelace)} left of ${ada(view.maxSpendLovelace)}`);
  console.log(`  paused: ${view.paused}`);
  console.log(`  officers (${view.threshold} required): ${view.officers.join(", ")}`);
  console.log(`  suppliers: ${view.suppliers.join(", ") || "(none)"}`);
}

async function deposit(ada: string): Promise<void> {
  const { coop, wallets, provider, env } = await connect();
  const address = await wallets[0]!.getChangeAddress();
  if (await topupOnDevnet(provider, address, "10000")) console.log("Funded the payer from the devnet faucet.");
  const built = await coop.deposit(parseWholeAda(ada));
  const hash = await signAndSend(built, [wallets[0]!], provider, address);
  console.log(`Deposited ${ada} ADA.`);
  printTx(env.network, hash);
}

function parseWholeAda(ada: string): bigint {
  if (!/^\d+$/.test(ada)) throw new Error("Amount must be a whole number of ADA, with no fractional part.");
  return BigInt(ada) * 1_000_000n;
}

async function signingWallets(wallets: Awaited<ReturnType<typeof connect>>["wallets"], officers: string[], threshold: number) {
  const available = [];
  for (const wallet of wallets) {
    available.push({ hash: paymentKeyHash(await wallet.getChangeAddress()), wallet });
  }
  return selectSigners(officers, threshold, available);
}

async function pay(addressTo: string, ada: string): Promise<void> {
  const { coop, wallets, provider, env } = await connect();
  const view = await coop.view();
  const chosen = await signingWallets(wallets, view.officers, view.threshold);
  const built = await coop.pay(addressTo, parseWholeAda(ada), chosen.map((item) => item.hash));
  const hash = await signAndSend(built, chosen.map((item) => item.wallet), provider, await wallets[0]!.getChangeAddress());
  console.log(`Submitted. The indexer has seen ${hash}. Confirm it on an explorer before treating the payment as final.`);
  printTx(env.network, hash);
}

async function setPaused(paused: boolean): Promise<void> {
  const { coop, wallets, provider, env } = await connect();
  const view = await coop.view();
  const signing = (await signingWallets(wallets, view.officers, view.threshold)).map((item) => item.wallet);
  const address = await wallets[0]!.getChangeAddress();
  const proposal = await coop.proposePause(paused);
  const proposeHash = await signAndSend(proposal.built, signing, provider, address);
  console.log(`Proposed pause = ${paused}.`);
  printTx(env.network, proposeHash);
  console.log(`Waiting until ${new Date(proposal.applyAfter).toISOString()} to apply.`);
  await waitUntil(provider, proposal.applyAfter);
  const applied = await coop.applyPause();
  const applyHash = await signAndSend(applied, signing, provider, address);
  console.log(`Applied pause = ${paused}.`);
  printTx(env.network, applyHash);
}

async function proposeOfficers(list: string, thresholdRaw: string): Promise<void> {
  const members = list.split(",").map((item) => item.trim()).filter(Boolean);
  const threshold = Number(thresholdRaw);
  const { coop, wallets, provider, env } = await connect();
  const view = await coop.view();
  const signing = (await signingWallets(wallets, view.officers, view.threshold)).map((item) => item.wallet);
  const proposal = await coop.proposeOfficers(members, threshold);
  const hash = await signAndSend(proposal.built, signing, provider, await wallets[0]!.getChangeAddress());
  console.log(`Proposed a new officer set. Apply after ${new Date(proposal.applyAfter).toISOString()}.`);
  printTx(env.network, hash);
}

async function applyOfficers(): Promise<void> {
  const { coop, wallets, provider, env } = await connect();
  const view = await coop.view();
  const signing = (await signingWallets(wallets, view.officers, view.threshold)).map((item) => item.wallet);
  const built = await coop.applyOfficers();
  const hash = await signAndSend(built, signing, provider, await wallets[0]!.getChangeAddress());
  console.log("Applied the officer change.");
  console.log("Supplier addresses did not change. Officer change addresses stay spendable until set-suppliers is run. That update is immediate: the allow-list is a script parameter, not a settings value, so it has no apply delay.");
  printTx(env.network, hash);
}

async function setSuppliers(list: string): Promise<void> {
  const suppliers = list.split(",").map((item) => item.trim()).filter(Boolean);
  const { coop, wallets, provider, env, deployment } = await connect();
  const view = await coop.view();
  const signing = (await signingWallets(wallets, view.officers, view.threshold)).map((item) => item.wallet);
  const { built, allowHash } = await coop.setSuppliers(suppliers);
  const hash = await signAndSend(built, signing, provider, await wallets[0]!.getChangeAddress());
  deployment.suppliers = suppliers;
  deployment.allowListHash = allowHash;
  saveDeployment(deployment);
  console.log("Supplier allow-list updated in this transaction. There is no apply delay.");
  printTx(env.network, hash);
}

async function attack(id: string, evaluateOnChain = false): Promise<void> {
  const known = ATTACKS.find((item) => item.id === id);
  if (!known) throw new Error(`Unknown attack. Use one of: ${ATTACKS.map((item) => item.id).join(", ")}`);
  const { coop } = await connect();
  const result = await coop.attack(id as AttackId, evaluateOnChain ? { evaluateOnChain: true } : undefined);
  console.log(attackHeadline(result));
  console.log(result.detail);
  if (!result.refused) process.exitCode = 1;
}

async function main(): Promise<void> {
  const [command, ...args] = process.argv.slice(2);
  switch (command) {
    case undefined:
    case "status":
      await status();
      break;
    case "deploy":
      await deploy();
      break;
    case "deposit":
      if (!args[0]) throw new Error("usage: deposit <ada>");
      await deposit(args[0]);
      break;
    case "pay":
      if (!args[0] || !args[1]) throw new Error("usage: pay <address> <ada>");
      await pay(args[0], args[1]);
      break;
    case "pause":
      await setPaused(true);
      break;
    case "resume":
      await setPaused(false);
      break;
    case "propose-officers":
      if (!args[0] || !args[1]) throw new Error("usage: propose-officers <hash,hash,hash> <threshold>");
      await proposeOfficers(args[0], args[1]);
      break;
    case "apply-officers":
      await applyOfficers();
      break;
    case "set-suppliers":
      if (!args[0]) throw new Error("usage: set-suppliers <address,address>");
      await setSuppliers(args[0]);
      break;
    case "close": {
      const { coop, wallets, provider, env } = await connect();
      const view = await coop.view();
      const signing = (await signingWallets(wallets, view.officers, view.threshold)).map((item) => item.wallet);
      const built = await coop.close();
      const hash = await signAndSend(built, signing, provider, await wallets[0]!.getChangeAddress());
      console.log("Wallet closed. This cannot be undone.");
      printTx(env.network, hash);
      break;
    }
    case "attacks":
      for (const item of ATTACKS) console.log(`${item.id}  ${item.title}  (${item.aiken})`);
      break;
    case "attack":
      if (!args[0]) throw new Error("usage: attack <id> [--evaluate-on-chain]");
      await attack(args[0], args.includes("--evaluate-on-chain"));
      break;
    default:
      throw new Error(
        `Unknown command "${command}". Use status, deploy, deposit, pay, pause, resume, propose-officers, apply-officers, set-suppliers, close, attacks, attack.`,
      );
  }
}

main().catch((err) => {
  if (err instanceof CoopRefusal) {
    console.error(`Refused: ${err.message}`);
  } else {
    console.error(err instanceof Error ? err.message : err);
  }
  process.exit(1);
});
