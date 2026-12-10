import { ATTACKS, type AttackId } from "./parameters.js";
import { evidenceLabel } from "./review.js";
import { readEvidence, writeEvidence, type EvidenceAttack } from "./evidence-file.js";
import { openSession } from "./session.js";

/**
 * Evaluate every attack and write the raw result into evidence/preprod-demo.json.
 * Nothing is submitted. Over-cap is recorded twice: the default app guard, then
 * the on-chain period validator when --evaluate-on-chain is passed.
 *
 *   npm run demo:attacks
 *   npm run demo:over-cap
 */
async function main(): Promise<void> {
  const evaluateOnChain = process.argv.includes("--evaluate-on-chain");
  const { coop } = await openSession();
  const evidence = readEvidence();
  const attacks: EvidenceAttack[] = [];
  for (const item of ATTACKS) {
    const result = await coop.attack(item.id as AttackId);
    const row: EvidenceAttack = {
      id: item.id,
      label: evidenceLabel(result),
      detail: result.detail,
      raw: result.detail,
      mode: "default",
    };
    attacks.push(row);
    console.log(`${item.id}  ${row.label}`);
    if (item.id === "attack_over_cap" && evaluateOnChain) {
      const onChain = await coop.attack(item.id, { evaluateOnChain: true });
      const forced: EvidenceAttack = {
        id: item.id,
        label: evidenceLabel(onChain),
        detail: onChain.detail,
        raw: onChain.detail,
        mode: "evaluate-on-chain",
      };
      attacks.push(forced);
      console.log(`${item.id}  ${forced.label}  (evaluate-on-chain)`);
    }
  }
  evidence.attacks = attacks;
  evidence.note = "Attack rows were written by npm run demo:attacks. Transactions were evaluated, not submitted.";
  writeEvidence(evidence);
  console.log(`Wrote ${attacks.length} attack rows.`);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exitCode = 1;
});
