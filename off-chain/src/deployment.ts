import type { OutRef } from "./scripts.js";

/** Public deployment record. Addresses and policy ids only; never a key. */
export type CoopDeployment = {
  network: string;
  networkId: 0 | 1;
  threshold: number;
  officers: string[];
  officerAddresses: string[];
  suppliers: string[];
  periodIntervalMs: number;
  maxSpendLovelace: string;
  maxFeeLovelace: string;
  officerDelayMs: number;
  pauseDelayMs: number;
  pointerSeed: OutRef;
  settingsSeed: OutRef;
  pauseSeed: OutRef;
  walletSeed: OutRef;
  pointerPolicyId: string;
  pointerAddress: string;
  officersAuthHash: string;
  settingsPolicyId: string;
  settingsAddress: string;
  pausePolicyId: string;
  pauseAddress: string;
  walletPolicyId: string;
  walletAddress: string;
  pauseGateHash: string;
  periodHash: string;
  allowListHash: string;
  feeCapHash: string;
  depositAllowHash: string;
  /** Set by deploy. Absent in the placeholder file. */
  stage?: "done";
  txHashes?: string[];
};

export const PLACEHOLDER: CoopDeployment = {
  network: "preprod",
  networkId: 0,
  threshold: 2,
  officers: [],
  officerAddresses: [],
  suppliers: [],
  periodIntervalMs: 600_000,
  maxSpendLovelace: "500000000",
  maxFeeLovelace: "5000000",
  officerDelayMs: 300_000,
  pauseDelayMs: 60_000,
  pointerSeed: { txHash: "", outputIndex: 0 },
  settingsSeed: { txHash: "", outputIndex: 0 },
  pauseSeed: { txHash: "", outputIndex: 0 },
  walletSeed: { txHash: "", outputIndex: 0 },
  pointerPolicyId: "",
  pointerAddress: "",
  officersAuthHash: "",
  settingsPolicyId: "",
  settingsAddress: "",
  pausePolicyId: "",
  pauseAddress: "",
  walletPolicyId: "",
  walletAddress: "",
  pauseGateHash: "",
  periodHash: "",
  allowListHash: "",
  feeCapHash: "",
  depositAllowHash: "",
};

export function isDeployed(deployment: CoopDeployment): boolean {
  return /^[0-9a-f]{56}$/.test(deployment.walletPolicyId);
}
