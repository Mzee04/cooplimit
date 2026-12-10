import { evidenceLabel } from "./review.js";
import { readEvidence, writeEvidence, type EvidenceStep } from "./evidence-file.js";
import { officerSigners, openSession, submit } from "./session.js";
import { waitUntil } from "./node.js";

/**
 * Pause, prove the pause gate, resume, then pay 10 tADA to supplier 1.
 * Each step appends a tx hash or the raw evaluator error. Nothing is invented:
 * a failed step is recorded and the script stops.
 *
 *   npm run demo:pause
 */
async function main(): Promise<void> {
  const session = await openSession();
  const { coop, provider, deployment, wallets } = session;
  const supplier = deployment.suppliers[0];
  if (!supplier) throw new Error("The deployment has no supplier address.");
  const evidence = readEvidence();
  const steps: EvidenceStep[] = [...(evidence.demo?.steps ?? [])];

  async function record(step: EvidenceStep): Promise<void> {
    steps.push(step);
    evidence.demo = { steps };
    writeEvidence(evidence);
    console.log(step.name, step.txHash ?? step.label ?? "recorded");
  }

  const signing = await officerSigners(coop, wallets);
  const change = await wallets[0]!.getChangeAddress();

  const proposed = await coop.proposePause(true, signing.hashes);
  const pauseHash = await submit(proposed.built, signing.wallets, provider, change);
  await record({ name: "propose pause", txHash: pauseHash, label: "submitted" });

  await waitUntil(provider, proposed.applyAfter);
  const applied = await coop.applyPause(signing.hashes);
  const applyHash = await submit(applied, signing.wallets, provider, change);
  await record({ name: "apply pause", txHash: applyHash, label: "submitted" });

  const refused = await coop.attack("attack_pay_while_paused");
  const refusedLabel = evidenceLabel(refused);
  await record({
    name: "payment while paused",
    label: refusedLabel,
    raw: refused.detail,
  });
  if (evidenceLabel(refused) !== "validator refusal") {
    throw new Error(`Expected a pause-gate validator refusal. Got: ${refused.detail}`);
  }

  const resume = await coop.proposePause(false, signing.hashes);
  const resumeHash = await submit(resume.built, signing.wallets, provider, change);
  await record({ name: "propose resume", txHash: resumeHash, label: "submitted" });

  await waitUntil(provider, resume.applyAfter);
  const resumed = await coop.applyPause(signing.hashes);
  const resumedHash = await submit(resumed, signing.wallets, provider, change);
  await record({ name: "apply resume", txHash: resumedHash, label: "submitted" });

  const paying = await officerSigners(coop, wallets);
  const built = await coop.pay(supplier, 10_000_000n, paying.hashes);
  const payHash = await submit(built, paying.wallets, provider, change);
  await record({ name: "pay 10 tADA to supplier 1", txHash: payHash, label: "submitted" });
  evidence.activity = [
    ...evidence.activity.filter((item) => item.txHash !== payHash),
    { label: "Payment to supplier 1", ada: "-10", txHash: payHash },
  ];
  evidence.note = "Pause demo steps were written by npm run demo:pause. Hashes are transactions that were submitted. The paused payment was evaluated and not submitted.";
  writeEvidence(evidence);
  console.log("Pause demo recorded.");
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exitCode = 1;
});
