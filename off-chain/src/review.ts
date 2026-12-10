import type { AttackId } from "./parameters.js";

/** A refusal the CLI and the dashboard can show without reading a trace. */
export class CoopRefusal extends Error {
  readonly code: AttackId | "refused";

  constructor(code: AttackId | "refused", message: string) {
    super(message);
    this.name = "CoopRefusal";
    this.code = code;
  }
}

export function reviewPay(input: {
  paused: boolean;
  recipient: string;
  allowed: string[];
  signers: number;
  threshold: number;
  amount: bigint;
  alreadySpent: bigint;
  maxSpend: bigint;
}): void {
  if (input.paused) {
    throw new CoopRefusal(
      "attack_pay_while_paused",
      "Paused: payouts are stopped. Two officers can resume them after the pause delay.",
    );
  }
  if (input.signers < input.threshold) {
    throw new CoopRefusal(
      "attack_single_signature",
      `Need ${input.threshold} officer signatures; this payment has ${input.signers}.`,
    );
  }
  if (!input.allowed.includes(input.recipient)) {
    throw new CoopRefusal(
      "attack_unlisted_address",
      "That address is not on the supplier allow-list.",
    );
  }
  const left = input.maxSpend - input.alreadySpent;
  if (input.amount > left) {
    throw new CoopRefusal(
      "attack_over_cap",
      `Over the period cap: ${input.amount} lovelace requested and ${left < 0n ? 0n : left} lovelace remains.`,
    );
  }
  if (input.amount <= 0n) {
    throw new CoopRefusal("refused", "The payment amount must be greater than zero.");
  }
}

/** Text of an evaluation failure, kept intact so the trace is visible. */
export function evaluationText(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
}
