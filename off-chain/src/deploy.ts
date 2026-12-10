import {
  certificate,
  guard,
  mConStr0,
  mint,
  output,
  referenceInput,
  resolveScriptHash,
  spend,
  TxBuilder,
  type PlutusScript,
  type UTxO,
} from "@meshsdk/core";
import {
  authorizationParts,
  launchParts,
  registerWithdrawalScript,
  walletConfigToData,
  walletDatumToData,
  walletMintRedeemer,
} from "@contracts-library/meshjs";

import { bundledBlueprint } from "./blueprint.generated.js";
import type { CoopDeployment } from "./deployment.js";
import { paymentKeyHash, type Chain } from "./cooplimit.js";
import {
  LANGUAGE_VERSION,
  MAX_FEE_LOVELACE,
  MAX_SPEND_LOVELACE,
  OFFICER_DELAY_MS,
  PAUSE_DELAY_MS,
  PERIOD_INTERVAL_MS,
  POINTER_TOKEN_NAME,
  THRESHOLD,
  WALLET_TOKEN_NAME,
} from "./parameters.js";
import { protocolSettingsData } from "./state.js";
import { deriveScripts } from "./scripts.js";
import type { MeshWallet, NetworkInput } from "@meshsdk/core";
import { waitForTx, type ChainProvider } from "./node.js";

export type DeployInput = {
  provider: ChainProvider;
  network: NetworkInput;
  networkName: string;
  networkId: 0 | 1;
  officers: MeshWallet[];
  suppliers: string[];
  threshold?: number;
  periodIntervalMs?: number;
  maxSpendLovelace?: bigint;
  maxFeeLovelace?: bigint;
  officerDelayMs?: number;
  pauseDelayMs?: number;
};

async function submit(built: Awaited<ReturnType<TxBuilder["build"]>>, signers: MeshWallet[], provider: Chain, address: string): Promise<string> {
  await built.sign({ signers });
  await built.submit();
  await waitForTx(provider, built.txHash, address);
  return built.txHash;
}

async function freshOutputs(provider: Chain, wallet: MeshWallet, address: string, network: NetworkInput): Promise<UTxO[]> {
  let utxos = await provider.fetchAddressUTxOs(address);
  if (utxos.length >= 5) return utxos;
  const builder = new TxBuilder({ network, provider });
  const built = await builder.build(
    [1, 2, 3, 4, 5].map(() => output({ address, value: { lovelace: 20_000_000n } })),
    { payer: wallet },
  );
  await built.sign();
  await built.submit();
  await waitForTx(provider, built.txHash, address);
  utxos = await provider.fetchAddressUTxOs(address);
  if (utxos.length < 5) throw new Error("The wallet still has fewer than five UTxOs after the split.");
  return utxos;
}

async function publishReferenceScripts(
  input: DeployInput,
  address: string,
  payer: MeshWallet,
  canSelect: (utxo: { txHash: string; outputIndex: number }) => boolean,
  scripts: PlutusScript[],
  txHashes: string[],
  reserved: Set<string>,
): Promise<{ hash: string; utxo: UTxO }[]> {
  const published: { hash: string; utxo: UTxO }[] = [];
  for (const script of scripts) {
    const hash = resolveScriptHash(script.code, script.version);
    const built = await new TxBuilder({ network: input.network, provider: input.provider }).build(
      [output({ address, value: { lovelace: 20_000_000n }, scriptRef: script, label: "ref" })],
      { payer, canSelect },
    );
    txHashes.push(await submit(built, [payer], input.provider, address));
    const utxos = await input.provider.fetchUTxOs(built.txHash);
    const utxo =
      utxos.find((item) => item.output.scriptHash === hash) ??
      utxos.find((item) => item.input.outputIndex === 0);
    if (!utxo) throw new Error(`Reference script ${hash} was not found.`);
    reserved.add(`${utxo.input.txHash}#${utxo.input.outputIndex}`);
    published.push({ hash, utxo });
  }
  return published;
}

function lovelaceOf(utxo: UTxO): bigint {
  const hit = utxo.output.amount.find((asset) => asset.unit === "lovelace");
  return BigInt(hit?.quantity ?? "0");
}

/** Deploy the pointer, both settings instances, and the wallet. Writes nothing itself. */
export async function deployTreasury(input: DeployInput): Promise<{ deployment: CoopDeployment; txHashes: string[] }> {
  if (input.officers.length < 2) throw new Error("Deploy needs at least two officer wallets.");
  const blueprint = bundledBlueprint;
  if (blueprint === null) throw new Error("Build the on-chain package before deploying.");

  const payer = input.officers[0]!;
  const address = await payer.getChangeAddress();
  const officerAddresses = await Promise.all(input.officers.map((wallet) => wallet.getChangeAddress()));
  const officers = officerAddresses.map(paymentKeyHash);
  const threshold = input.threshold ?? THRESHOLD;
  const utxos = await freshOutputs(input.provider, payer, address, input.network);
  const byLovelace = [...utxos].sort(
    (left, right) => Number(lovelaceOf(left) - lovelaceOf(right)),
  );
  const [pointerSeed, settingsSeed, pauseSeed, walletSeed] = byLovelace;
  if (!pointerSeed || !settingsSeed || !pauseSeed || !walletSeed || byLovelace.length < 5) {
    throw new Error("Need four seed UTxOs and one more to pay fees.");
  }
  const reserved = new Set(
    [pointerSeed, settingsSeed, pauseSeed, walletSeed].map(
      (utxo) => `${utxo.input.txHash}#${utxo.input.outputIndex}`,
    ),
  );
  const keepSeeds = (utxo: { txHash: string; outputIndex: number }) =>
    !reserved.has(`${utxo.txHash}#${utxo.outputIndex}`);

  const seeds = {
    pointerSeed: pointerSeed.input,
    settingsSeed: settingsSeed.input,
    pauseSeed: pauseSeed.input,
    walletSeed: walletSeed.input,
    officers,
    officerAddresses,
    suppliers: input.suppliers,
    threshold,
    periodIntervalMs: input.periodIntervalMs ?? PERIOD_INTERVAL_MS,
    maxSpendLovelace: input.maxSpendLovelace ?? MAX_SPEND_LOVELACE,
    maxFeeLovelace: input.maxFeeLovelace ?? MAX_FEE_LOVELACE,
    officerDelayMs: input.officerDelayMs ?? OFFICER_DELAY_MS,
    pauseDelayMs: input.pauseDelayMs ?? PAUSE_DELAY_MS,
    networkId: input.networkId,
  };
  const scripts = deriveScripts(blueprint, seeds);
  const txHashes: string[] = [];
  const signers = input.officers.slice(0, threshold);
  const authorizer = { scriptCbor: scripts.officers.code, version: LANGUAGE_VERSION };
  const officerGuards = officers.slice(0, threshold).map((hash) => guard.pubKey({ keyHash: hash }));

  const registerBuilt = await new TxBuilder({ network: input.network, provider: input.provider }).build(
    [registerWithdrawalScript(scripts.officers)],
    { payer, canSelect: keepSeeds },
  );
  txHashes.push(await submit(registerBuilt, [payer], input.provider, address));

  const pointerBuilt = await new TxBuilder({ network: input.network, provider: input.provider }).build(
    [
      spend.pubKey({ utxo: pointerSeed, label: "seed" }),
      mint.plutus({
        script: scripts.pointer,
        redeemer: { data: 0 },
        assets: { [POINTER_TOKEN_NAME]: 1n },
      }),
      output({
        address: scripts.pointerAddress,
        value: {
          lovelace: 2_000_000n,
          [scripts.pointerPolicyId + POINTER_TOKEN_NAME]: 1n,
        },
        datum: { type: "inline", data: scripts.settingsPolicyId },
        label: "pointer",
      }),
    ],
    { payer, canSelect: keepSeeds },
  );
  txHashes.push(await submit(pointerBuilt, [payer], input.provider, address));
  const pointerUtxo = (await input.provider.fetchUTxOs(pointerBuilt.txHash)).find((utxo) =>
    utxo.output.amount.some((asset) => asset.unit === scripts.pointerPolicyId + POINTER_TOKEN_NAME),
  );
  if (!pointerUtxo) throw new Error("The pointer NFT did not appear.");

  const settingsBuilt = await new TxBuilder({ network: input.network, provider: input.provider }).build(
    [
      ...officerGuards,
      ...launchParts({
        script: scripts.settings,
        seedUtxo: settingsSeed,
        datum: {
          current: walletConfigToData({ members: officers, threshold }),
          next: null,
          nextApply: null,
        },
        applyAuth: scripts.admin,
        authorizer,
        networkId: input.networkId,
        minUtxoLovelace: 5_000_000n,
      }),
      referenceInput({ utxo: pointerUtxo, label: "pointer" }),
    ],
    { payer, canSelect: keepSeeds },
  );
  txHashes.push(await submit(settingsBuilt, signers, input.provider, address));
  const settingsUtxo = (await input.provider.fetchUTxOs(settingsBuilt.txHash)).find((utxo) =>
    utxo.output.address === scripts.settingsAddress,
  );
  if (!settingsUtxo) throw new Error("Settings #1 did not appear.");

  const pauseBuilt = await new TxBuilder({ network: input.network, provider: input.provider }).build(
    [
      ...officerGuards,
      ...launchParts({
        script: scripts.pause,
        seedUtxo: pauseSeed,
        datum: {
          current: protocolSettingsData(false),
          next: null,
          nextApply: null,
        },
        applyAuth: scripts.admin,
        authorizer,
        networkId: input.networkId,
        minUtxoLovelace: 5_000_000n,
      }),
      referenceInput({ utxo: pointerUtxo, label: "pointer" }),
      referenceInput({ utxo: settingsUtxo, label: "officers" }),
    ],
    { payer, canSelect: keepSeeds },
  );
  txHashes.push(await submit(pauseBuilt, signers, input.provider, address));

  const referenced = await publishReferenceScripts(
    input,
    address,
    payer,
    keepSeeds,
    [scripts.period, scripts.allow, scripts.fee, scripts.pauseGate, scripts.deposit],
    txHashes,
    reserved,
  );

  const walletBuilt = await new TxBuilder({ network: input.network, provider: input.provider }).build(
    [
      ...officerGuards,
      authorizationParts(scripts.admin, authorizer),
      ...referenced.map(({ hash, utxo }) =>
        certificate.stakeRegistration({
          stake: { type: "SCRIPT", value: hash },
          witness: {
            plutus: { reference: utxo, version: "V3", scriptHash: hash },
            redeemer: { data: mConStr0([]) },
          },
        }),
      ),
      mint.plutus({
        script: scripts.wallet,
        redeemer: { data: (tx) => walletMintRedeemer(tx.output("wallet")) },
        assets: { [WALLET_TOKEN_NAME]: 1n },
      }),
      spend.pubKey({ utxo: walletSeed, label: "seed" }),
      output({
        label: "wallet",
        address: scripts.walletAddress,
        value: {
          lovelace: 10_000_000n,
          [scripts.walletPolicyId + WALLET_TOKEN_NAME]: 1n,
        },
        datum: { type: "inline", data: walletDatumToData(scripts.datum) },
      }),
      referenceInput({ utxo: pointerUtxo, label: "pointer" }),
      referenceInput({ utxo: settingsUtxo, label: "officers" }),
    ],
    { payer, canSelect: keepSeeds },
  );
  txHashes.push(await submit(walletBuilt, signers, input.provider, address));

  const deployment: CoopDeployment = {
    network: input.networkName,
    networkId: input.networkId,
    threshold,
    officers,
    officerAddresses,
    suppliers: input.suppliers,
    periodIntervalMs: seeds.periodIntervalMs ?? PERIOD_INTERVAL_MS,
    maxSpendLovelace: (seeds.maxSpendLovelace ?? MAX_SPEND_LOVELACE).toString(),
    maxFeeLovelace: (seeds.maxFeeLovelace ?? MAX_FEE_LOVELACE).toString(),
    officerDelayMs: seeds.officerDelayMs ?? OFFICER_DELAY_MS,
    pauseDelayMs: seeds.pauseDelayMs ?? PAUSE_DELAY_MS,
    pointerSeed: seeds.pointerSeed,
    settingsSeed: seeds.settingsSeed,
    pauseSeed: seeds.pauseSeed,
    walletSeed: seeds.walletSeed,
    pointerPolicyId: scripts.pointerPolicyId,
    pointerAddress: scripts.pointerAddress,
    officersAuthHash: scripts.officersHash,
    settingsPolicyId: scripts.settingsPolicyId,
    settingsAddress: scripts.settingsAddress,
    pausePolicyId: scripts.pausePolicyId,
    pauseAddress: scripts.pauseAddress,
    walletPolicyId: scripts.walletPolicyId,
    walletAddress: scripts.walletAddress,
    pauseGateHash: scripts.pauseGateHash,
    periodHash: scripts.periodHash,
    allowListHash: scripts.allowHash,
    feeCapHash: scripts.feeHash,
    depositAllowHash: scripts.depositHash,
    stage: "done",
    txHashes,
  };
  return { deployment, txHashes };
}
