import type { AttackId } from "./parameters.js";
import { remainingSpend, type PeriodState } from "./state.js";

/** How an attack attempt ended. Only EXPECTED_VALIDATOR_REJECTION counts as on-chain protection. */
export type AttackOutcome =
  | "EXPECTED_VALIDATOR_REJECTION"
  | "UNEXPECTED_VALIDATOR_REJECTION"
  | "UNEXPECTED_ACCEPTANCE"
  | "APP_GUARD_REJECTION"
  | "LOCAL_VALIDATION_ERROR"
  | "INFRASTRUCTURE_ERROR"
  | "PREREQUISITE_MISSING";

export type AttackResult = {
  id: AttackId;
  outcome: AttackOutcome;
  /** True only when the validator that should refuse this case did refuse it. */
  refused: boolean;
  validator: string;
  reason: string;
  detail: string;
};

export class CoopRefusal extends Error {
  readonly code: AttackId | "refused";

  constructor(code: AttackId | "refused", message: string) {
    super(message);
    this.name = "CoopRefusal";
    this.code = code;
  }
}

export class PrerequisiteMissing extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PrerequisiteMissing";
  }
}

export type CheckState = "VERIFIED" | "PENDING" | "FAILED";

export type PayCheck = { id: string; label: string; pass: boolean; detail: string; state?: CheckState };

export function payChecks(input: {
  paused: boolean;
  recipient: string;
  allowed: string[];
  signers: string[];
  officers: string[];
  threshold: number;
  amount: bigint;
  period: PeriodState;
  nowMs: number;
  intervalMs: number;
  maxSpend: bigint;
  fee: bigint;
  maxFee: bigint;
}): PayCheck[] {
  const matched = input.signers.filter((hash) => input.officers.includes(hash));
  const unique = new Set(matched).size;
  const left = remainingSpend(input.period, input.nowMs, input.intervalMs, input.maxSpend);
  const listed = input.allowed.includes(input.recipient);
  return [
    {
      id: "supplier",
      label: "Supplier allow-list",
      pass: listed,
      detail: listed ? "Recipient is listed." : "That address is not on the supplier allow-list.",
    },
    {
      id: "threshold",
      label: "Officer threshold",
      pass: unique >= input.threshold,
      detail:
        unique >= input.threshold
          ? `${unique} current officer${unique === 1 ? "" : "s"} will sign.`
          : `Need ${input.threshold} current officer signatures; matched ${unique}.`,
    },
    {
      id: "unpaused",
      label: "Pause gate",
      pass: !input.paused,
      detail: input.paused
        ? "Paused: payouts are stopped until resume is applied."
        : "The treasury is not paused.",
    },
    {
      id: "period",
      label: "Period cap",
      pass: input.amount > 0n && input.amount <= left,
      detail:
        input.amount <= 0n
          ? "The payment amount must be a positive whole number of lovelace."
          : input.amount <= left
            ? `${left} lovelace remains in this period.`
            : `Over the period cap: ${input.amount} lovelace requested and ${left} lovelace remains.`,
    },
    {
      id: "fee",
      label: "Fee cap",
      pass: input.fee <= input.maxFee,
      detail:
        input.fee <= input.maxFee
          ? `Fee ${input.fee} is within the ${input.maxFee} lovelace cap.`
          : `Fee ${input.fee} is above the ${input.maxFee} lovelace cap.`,
    },
  ];
}

/**
 * What the payment screen shows before anyone has signed.
 * Allow-list, pause, and the period cap are verified from chain data.
 * Signatures stay pending until real witnesses exist. The fee stays pending
 * until a built transaction reports it.
 */
export function previewChecks(input: {
  paused: boolean;
  recipient: string;
  allowed: string[];
  witnesses: string[];
  witnessesKnown: boolean;
  officers: string[];
  threshold: number;
  amount: bigint;
  period: PeriodState;
  nowMs: number;
  intervalMs: number;
  maxSpend: bigint;
  fee: bigint | null;
  maxFee: bigint;
}): Array<PayCheck & { state: CheckState }> {
  const checks = payChecks({
    paused: input.paused,
    recipient: input.recipient,
    allowed: input.allowed,
    signers: input.witnessesKnown ? input.witnesses : [],
    officers: input.officers,
    threshold: input.threshold,
    amount: input.amount,
    period: input.period,
    nowMs: input.nowMs,
    intervalMs: input.intervalMs,
    maxSpend: input.maxSpend,
    fee: input.fee ?? 0n,
    maxFee: input.maxFee,
  });
  return checks.map((check) => {
    if (check.id === "threshold" && !input.witnessesKnown) {
      return { ...check, state: "PENDING", pass: false, detail: `Awaiting ${input.threshold} approvals` };
    }
    if (check.id === "fee" && input.fee === null) {
      return { ...check, state: "PENDING", pass: true, detail: "Not calculated" };
    }
    if (check.id === "threshold" && input.witnessesKnown && !check.pass) {
      return {
        ...check,
        state: "FAILED",
        detail: `Awaiting ${input.threshold} approvals. Matched ${new Set(input.witnesses.filter((hash) => input.officers.includes(hash))).size}.`,
      };
    }
    return { ...check, state: check.pass ? "VERIFIED" : "FAILED" };
  });
}

export function reviewPay(input: Parameters<typeof payChecks>[0]): void {
  const failed = payChecks(input).find((check) => !check.pass);
  if (!failed) return;
  const code: AttackId | "refused" =
    failed.id === "period"
      ? "attack_over_cap"
      : failed.id === "supplier"
        ? "attack_unlisted_address"
        : failed.id === "threshold"
          ? "attack_single_signature"
          : failed.id === "unpaused"
            ? "attack_pay_while_paused"
            : failed.id === "fee"
              ? "attack_inflated_fee"
              : "refused";
  throw new CoopRefusal(code, failed.detail);
}

const EXPECTED_VALIDATOR: Record<AttackId, string> = {
  attack_over_cap: "period",
  attack_unlisted_address: "allow",
  attack_single_signature: "wallet",
  attack_inflated_fee: "fee",
  attack_pay_while_paused: "pauseGate",
  attack_apply_officers_before_delay: "settings",
  attack_junk_token_deposit: "deposit",
  attack_replay_past_period: "period",
  attack_double_spend_period: "period",
  attack_duplicate_allow_list: "allow",
  attack_nftless_wallet_output: "wallet",
  attack_period_boundary_cross: "period",
};

export function expectedValidator(id: AttackId): string {
  return EXPECTED_VALIDATOR[id];
}

/**
 * HTTP status codes only. A bare 503 inside a script hash (hex on both sides)
 * is not a status. "status 503", "HTTP 503", and a standalone token are.
 */
export function mentionsHttpStatus(text: string): boolean {
  const withoutHex = text.replace(/[0-9a-f]{16,}/gi, " ");
  const status = "(?:404|429|502|503|504)";
  if (new RegExp(`\\b(?:status|http)\\s*[:=]?\\s*${status}\\b`, "i").test(withoutHex)) return true;
  if (new RegExp(`"status"\\s*:\\s*${status}\\b`).test(withoutHex)) return true;
  return new RegExp(`(?:^|[^0-9a-f])${status}(?=$|[^0-9a-f])`, "i").test(withoutHex);
}

function isInfrastructure(text: string): boolean {
  if (
    /ECONNREFUSED|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|fetch failed|\bsocket\b|\bnetwork\b|timed out|query not found|did not return the latest block/i.test(
      text,
    )
  ) {
    return true;
  }
  return mentionsHttpStatus(text);
}

function isAppGuard(err: unknown, detail: string): boolean {
  if (err instanceof CoopRefusal) return true;
  return /Over the period cap:|crosses a period boundary|period that has already been closed|not on the supplier allow-list|current officer signatures|payouts are stopped|above the \d+ lovelace cap/i.test(
    detail,
  );
}

export function classifyAttackError(
  id: AttackId,
  err: unknown,
  hashes: Record<string, string>,
): AttackResult {
  const title = id;
  const detail = err instanceof Error ? err.message : String(err);
  const text = `${detail} ${JSON.stringify(err)}`;
  if (err instanceof PrerequisiteMissing || /brake is off|no pending|Propose one first|wait for the next period/i.test(detail)) {
    return result(id, "PREREQUISITE_MISSING", title, detail, "");
  }
  // A script failure is a validator refusal even when the hash contains 503.
  const hash = /script:\s*([0-9a-f]{56})/i.exec(text)?.[1]?.toLowerCase();
  const evaluation = /script evaluation failed|failed:\s*Error evaluated|evaluation failed|script failure|validator crashed/i.test(
    text,
  );
  if (evaluation || hash) {
    const expectedKey = EXPECTED_VALIDATOR[id];
    const expectedHash = hashes[expectedKey]?.toLowerCase();
    if (hash && expectedHash && hash === expectedHash) {
      return result(id, "EXPECTED_VALIDATOR_REJECTION", title, detail, expectedKey);
    }
    const matched = Object.entries(hashes).find(([, value]) => value.toLowerCase() === hash);
    return result(
      id,
      "UNEXPECTED_VALIDATOR_REJECTION",
      title,
      detail,
      matched?.[0] ?? "unknown",
    );
  }
  if (isAppGuard(err, detail)) {
    return result(id, "APP_GUARD_REJECTION", title, detail, "app guard");
  }
  if (isInfrastructure(text)) {
    return result(id, "INFRASTRUCTURE_ERROR", title, detail, "");
  }
  return result(id, "LOCAL_VALIDATION_ERROR", title, detail, "");
}

function result(
  id: AttackId,
  outcome: AttackOutcome,
  reason: string,
  detail: string,
  validator: string,
): AttackResult {
  return {
    id,
    outcome,
    refused: outcome === "EXPECTED_VALIDATOR_REJECTION",
    validator,
    reason,
    detail,
  };
}

export function acceptedAttack(id: AttackId, detail: string): AttackResult {
  return result(id, "UNEXPECTED_ACCEPTANCE", id, detail, "");
}

/**
 * What the CLI and the attack panel should print.
 * A validator rejection is "Refused". An accepted transaction is "Not refused".
 * Anything that failed before the validator (provider, network, or build) is "Error".
 */
export function attackReport(result: AttackResult): "Refused" | "Not refused" | "Error" {
  if (result.outcome === "UNEXPECTED_ACCEPTANCE") return "Not refused";
  if (
    result.outcome === "EXPECTED_VALIDATOR_REJECTION" ||
    result.outcome === "UNEXPECTED_VALIDATOR_REJECTION" ||
    result.outcome === "APP_GUARD_REJECTION"
  ) {
    return "Refused";
  }
  return "Error";
}

export function attackHeadline(result: AttackResult): string {
  if (result.outcome === "APP_GUARD_REJECTION") return `Refused (app guard): ${result.reason}`;
  return `${attackReport(result)}: ${result.reason}`;
}

/** How an evidence row should be labelled. Infrastructure failures are neither. */
export function evidenceLabel(result: AttackResult): "validator refusal" | "application guard" | "other" {
  if (result.outcome === "APP_GUARD_REJECTION") return "application guard";
  if (result.outcome === "EXPECTED_VALIDATOR_REJECTION" || result.outcome === "UNEXPECTED_VALIDATOR_REJECTION") {
    return "validator refusal";
  }
  return "other";
}
