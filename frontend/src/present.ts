export type EvidenceAttack = {
  id: string;
  label: string;
  detail?: string;
  raw?: string;
  mode?: string;
};

export type EvidenceStep = {
  name: string;
  txHash?: string;
  raw?: string;
  label?: string;
};

export type EvidenceActivity = {
  label: string;
  ada?: string;
  txHash: string;
};

export type EvidenceFile = {
  activity?: EvidenceActivity[];
  attacks?: EvidenceAttack[];
  demo?: { steps?: EvidenceStep[] };
};

export type OutcomeBadge =
  | "Validator refusal"
  | "Application refusal"
  | "Prerequisite missing"
  | "Transaction-size rejection"
  | "Infrastructure error"
  | "Unexpected acceptance"
  | "Inconclusive";

export type AttackCard = {
  key: string;
  name: string;
  badge: OutcomeBadge;
  guard: string;
  detail: string;
  raw: string;
  mode?: string;
  testId: string;
};

const NAMES: Record<string, string> = {
  attack_over_cap: "Exceed the spending limit",
  attack_unlisted_address: "Pay an unapproved supplier",
  attack_single_signature: "Pay with one officer",
  attack_inflated_fee: "Inflate the transaction fee",
  attack_pay_while_paused: "Pay while paused",
  attack_apply_officers_before_delay: "Apply an officer change early",
  attack_junk_token_deposit: "Deposit a non-ada token",
  attack_replay_past_period: "Spend in a closed period",
  attack_double_spend_period: "Reset the period counter",
  attack_duplicate_allow_list: "Pay a listed supplier and a stranger",
  attack_nftless_wallet_output: "Leave an output without the treasury token",
  attack_period_boundary_cross: "Span two spending periods",
  "payment while paused": "Pay while the treasury is paused",
};

const GUARDS: { prefix: string; name: string }[] = [
  { prefix: "d398e08f", name: "Period limit" },
  { prefix: "813f7304", name: "Supplier allow-list" },
  { prefix: "7b95c2a1", name: "Treasury wallet" },
  { prefix: "8222511d", name: "Fee cap" },
  { prefix: "848f8cd4", name: "Deposit allow-list" },
  { prefix: "58adcd23", name: "Pause gate" },
];

export function outcomeBadge(label: string, detail: string): OutcomeBadge {
  if (label === "validator refusal") return "Validator refusal";
  if (label === "application guard") return "Application refusal";
  if (/transaction takes \d+ bytes/i.test(detail)) return "Transaction-size rejection";
  if (/brake is off|no pending|propose one first|prerequisite/i.test(detail)) return "Prerequisite missing";
  if (/econnrefused|etimedout|query not found|\b404\b|fetch failed|did not return the latest block/i.test(detail)) {
    return "Infrastructure error";
  }
  if (/evaluation accepted|not refused/i.test(detail)) return "Unexpected acceptance";
  return "Inconclusive";
}

export function guardName(raw: string, id: string): string {
  const script = /script:\s*([0-9a-f]{8,})/i.exec(raw)?.[1]?.toLowerCase() ?? "";
  const known = GUARDS.find((item) => script.startsWith(item.prefix));
  if (known) return known.name;
  if (id === "attack_over_cap" && !script) return "Application guard";
  if (id === "payment while paused") return "Pause gate";
  return "Recorded check";
}

export function attackCards(evidence: EvidenceFile | null): AttackCard[] {
  const attacks = (evidence?.attacks ?? []).map((row, index) => {
    const text = row.raw ?? row.detail ?? "";
    return {
      key: `${row.id}-${row.mode ?? "default"}-${index}`,
      name: NAMES[row.id] ?? row.id,
      badge: outcomeBadge(row.label, text),
      guard: guardName(text, row.id),
      detail: row.detail ?? text,
      raw: text,
      mode: row.mode,
      testId: row.id,
    };
  });
  const pauses = (evidence?.demo?.steps ?? [])
    .filter((step) => !step.txHash && (step.raw || step.label))
    .map((step, index) => {
      const text = step.raw ?? "";
      return {
        key: `demo-${step.name}-${index}`,
        name: NAMES[step.name] ?? step.name,
        badge: outcomeBadge(step.label ?? "", text),
        guard: guardName(text, step.name),
        detail: text,
        raw: text,
        mode: "recorded",
        testId: step.name,
      };
    });
  return [...attacks, ...pauses];
}

export function defenseCounts(cards: AttackCard[]) {
  return {
    validator: cards.filter((card) => card.badge === "Validator refusal").length,
    application: cards.filter((card) => card.badge === "Application refusal").length,
    inconclusive: cards.filter((card) => card.badge !== "Validator refusal" && card.badge !== "Application refusal").length,
  };
}

export type TimelineItem = {
  txHash: string;
  label: string;
  ada?: string;
};

/** First record for a hash wins, so a payment listed twice is shown once. */
export function activityTimeline(evidence: EvidenceFile | null): TimelineItem[] {
  const seen = new Set<string>();
  const items: TimelineItem[] = [];
  const push = (item: TimelineItem) => {
    if (!item.txHash || seen.has(item.txHash)) return;
    seen.add(item.txHash);
    items.push(item);
  };
  for (const item of evidence?.activity ?? []) push(item);
  for (const step of evidence?.demo?.steps ?? []) {
    if (step.txHash) push({ txHash: step.txHash, label: step.name });
  }
  return items;
}

export function clockLabel(totalSeconds: number): string {
  const seconds = Math.max(0, totalSeconds);
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  return `${String(minutes).padStart(2, "0")}:${String(rest).padStart(2, "0")}`;
}

export function shortHash(value: string): string {
  return value.length > 18 ? `${value.slice(0, 8)}…${value.slice(-6)}` : value;
}

export function tada(lovelace: bigint): string {
  return `${(Number(lovelace) / 1_000_000).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} tADA`;
}
