import {
  applyParamsToScript,
  mConStr0,
  resolveScriptHash,
  serializePlutusScript,
  type PlutusScript,
} from "@meshsdk/core";
import {
  applyScript,
  assetDepositAllowListScript,
  credentialToData,
  feeCapScript,
  fullRecipientAllowListScript,
  lovelaceSpendingPeriodLimitScript,
  scriptHashOf,
  SETTINGS_TOKEN_NAME,
  settingsScript,
  settingsScriptAddress,
  settingsTypedScript,
  smartWalletScript,
  smartWalletScriptAddress,
  type Credential,
  type WalletDatum,
} from "@contracts-library/meshjs";

import { findValidator, type Blueprint } from "./blueprint.js";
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
import { initialWalletDatum } from "./state.js";

export type OutRef = { txHash: string; outputIndex: number };

export type DerivedScripts = {
  pointer: PlutusScript;
  pointerPolicyId: string;
  pointerAddress: string;
  lock: PlutusScript;
  lockHash: string;
  officers: PlutusScript;
  officersHash: string;
  settings: PlutusScript;
  settingsPolicyId: string;
  settingsAddress: string;
  pause: PlutusScript;
  pausePolicyId: string;
  pauseAddress: string;
  wallet: PlutusScript;
  walletPolicyId: string;
  walletAddress: string;
  pauseGate: PlutusScript;
  pauseGateHash: string;
  period: PlutusScript;
  periodHash: string;
  allow: PlutusScript;
  allowHash: string;
  fee: PlutusScript;
  feeHash: string;
  deposit: PlutusScript;
  depositHash: string;
  datum: WalletDatum;
  admin: Credential;
};

export type ScriptSeeds = {
  pointerSeed: OutRef;
  settingsSeed: OutRef;
  pauseSeed: OutRef;
  walletSeed: OutRef;
  officers: string[];
  officerAddresses: string[];
  suppliers: string[];
  threshold?: number;
  periodIntervalMs?: number;
  maxSpendLovelace?: bigint;
  maxFeeLovelace?: bigint;
  officerDelayMs?: number;
  pauseDelayMs?: number;
  networkId?: 0 | 1;
};

/** Mesh's script parameters take a JS number. Reject values that are not exact. */
export function safeInteger(value: bigint, label: string): number {
  if (value < 0n || value > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new Error(`${label} must be between 0 and ${Number.MAX_SAFE_INTEGER}.`);
  }
  return Number(value);
}

function outputRef(seed: OutRef) {
  return mConStr0([seed.txHash, seed.outputIndex]);
}

function hashOf(script: PlutusScript): string {
  return resolveScriptHash(script.code, script.version);
}

/**
 * Derive every script from the blueprint and the one-shot seeds.
 *
 * Order matters. The pointer policy depends only on its seed and the lock
 * hash. `officers_auth` depends on the pointer policy. Both settings instances
 * depend on the officers hash. The wallet depends on Settings #1 and the
 * officers hash. The spender scripts depend on the wallet hash.
 */
export function deriveScripts(blueprint: Blueprint, seeds: ScriptSeeds): DerivedScripts {
  const networkId = seeds.networkId ?? 0;
  const lockCode = findValidator(blueprint, "pointer_lock.spend");
  const lock: PlutusScript = { code: lockCode, version: LANGUAGE_VERSION };
  const lockHash = hashOf(lock);
  const pointerAddress = serializePlutusScript(lock, undefined, networkId).address;

  const pointer = applyScript(findValidator(blueprint, "config_pointer.mint"), [
    outputRef(seeds.pointerSeed),
    lockHash,
  ]);
  const pointerPolicyId = scriptHashOf(pointer);

  const officers = applyScript(findValidator(blueprint, "officers_auth.withdraw"), [
    pointerPolicyId,
  ]);
  const officersHash = scriptHashOf(officers);
  const admin: Credential = { kind: "script", hash: officersHash };

  const settings = settingsScript({
    seedUtxo: seeds.settingsSeed,
    proposeAuth: admin,
    applyAuth: admin,
    applyDelay: seeds.officerDelayMs ?? OFFICER_DELAY_MS,
    settingsTokenName: SETTINGS_TOKEN_NAME,
  });
  const settingsPolicyId = scriptHashOf(settings);
  const settingsAddress = settingsScriptAddress(settings, networkId);

  const pause = settingsTypedScript({
    seedUtxo: seeds.pauseSeed,
    proposeAuth: admin,
    applyAuth: admin,
    applyDelay: seeds.pauseDelayMs ?? PAUSE_DELAY_MS,
    settingsTokenName: SETTINGS_TOKEN_NAME,
  });
  const pausePolicyId = scriptHashOf(pause);
  const pauseAddress = settingsScriptAddress(pause, networkId);

  const wallet = smartWalletScript({
    seedUtxo: seeds.walletSeed,
    settingsPolicy: settingsPolicyId,
    settingsTokenName: SETTINGS_TOKEN_NAME,
    walletTokenName: WALLET_TOKEN_NAME,
    admin,
  });
  const walletPolicyId = scriptHashOf(wallet);
  const walletAddress = smartWalletScriptAddress(wallet, networkId);
  const walletCred: Credential = { kind: "script", hash: walletPolicyId };

  const pauseGate = applyScript(findValidator(blueprint, "pause_gate.withdraw"), [
    credentialToData(walletCred),
    WALLET_TOKEN_NAME,
    pausePolicyId,
    SETTINGS_TOKEN_NAME,
  ]);
  const period = lovelaceSpendingPeriodLimitScript({
    wallet: walletCred,
    walletTokenName: WALLET_TOKEN_NAME,
    interval: seeds.periodIntervalMs ?? PERIOD_INTERVAL_MS,
    maxSpend: safeInteger(seeds.maxSpendLovelace ?? MAX_SPEND_LOVELACE, "maxSpend"),
  });
  const allow = fullRecipientAllowListScript({
    wallet: walletCred,
    walletTokenName: WALLET_TOKEN_NAME,
    allowed: [...seeds.suppliers, ...seeds.officerAddresses],
  });
  const fee = feeCapScript({
    wallet: walletCred,
    walletTokenName: WALLET_TOKEN_NAME,
    maxFee: safeInteger(seeds.maxFeeLovelace ?? MAX_FEE_LOVELACE, "maxFee"),
  });
  const deposit = assetDepositAllowListScript({
    wallet: walletCred,
    walletTokenName: WALLET_TOKEN_NAME,
    allowed: [],
  });

  const pauseGateHash = scriptHashOf(pauseGate);
  const periodHash = scriptHashOf(period);
  const allowHash = scriptHashOf(allow);
  const feeHash = scriptHashOf(fee);
  const depositHash = scriptHashOf(deposit);

  return {
    pointer,
    pointerPolicyId,
    pointerAddress,
    lock,
    lockHash,
    officers,
    officersHash,
    settings,
    settingsPolicyId,
    settingsAddress,
    pause,
    pausePolicyId,
    pauseAddress,
    wallet,
    walletPolicyId,
    walletAddress,
    pauseGate,
    pauseGateHash,
    period,
    periodHash,
    allow,
    allowHash,
    fee,
    feeHash,
    deposit,
    depositHash,
    admin,
    datum: initialWalletDatum({
      period: periodHash,
      allow: allowHash,
      fee: feeHash,
      pause: pauseGateHash,
      deposit: depositHash,
    }),
  };
}

export { applyParamsToScript, THRESHOLD };
