import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export type EvidenceAttack = {
  id: string;
  label: "validator refusal" | "application guard" | "other";
  detail: string;
  /** Raw evaluator or guard text. Absent until a script run records it. */
  raw?: string;
  mode?: "default" | "evaluate-on-chain";
};

export type EvidenceStep = {
  name: string;
  txHash?: string;
  raw?: string;
  label?: "validator refusal" | "application guard" | "submitted" | "other";
};

export type EvidenceActivity = {
  label: string;
  ada?: string;
  txHash: string;
};

export type EvidenceFile = {
  network: "preprod";
  note: string;
  activity: EvidenceActivity[];
  attacks: EvidenceAttack[];
  demo: { steps: EvidenceStep[] };
};

export const evidencePath = resolve(dirname(fileURLToPath(import.meta.url)), "../../evidence/preprod-demo.json");

export function readEvidence(path = evidencePath): EvidenceFile {
  if (!existsSync(path)) {
    return {
      network: "preprod",
      note: "No evidence file yet.",
      activity: [],
      attacks: [],
      demo: { steps: [] },
    };
  }
  return JSON.parse(readFileSync(path, "utf8")) as EvidenceFile;
}

export function writeEvidence(file: EvidenceFile, path = evidencePath): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(file, null, 2)}\n`);
}
