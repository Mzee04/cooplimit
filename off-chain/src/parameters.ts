/** Demo parameters from the CoopLimit spec. Production values are noted beside them. */

/** 10 minutes. A production treasury would use 7 days (604_800_000). */
export const PERIOD_INTERVAL_MS = 10 * 60 * 1000;

/** 500 ADA per period. */
export const MAX_SPEND_LOVELACE = 500_000_000n;

/** 5 ADA. Chosen with headroom over a spend that runs four spender scripts. */
export const MAX_FEE_LOVELACE = 5_000_000n;

/** 5 minutes. A production officer change would wait 24 hours. */
export const OFFICER_DELAY_MS = 5 * 60 * 1000;

/** 1 minute. A production pause would wait about an hour. */
export const PAUSE_DELAY_MS = 60_000;

export const THRESHOLD = 2;

/** Hex asset name "COOP". */
export const WALLET_TOKEN_NAME = "434f4f50";

/** Hex asset name "pointer". */
export const POINTER_TOKEN_NAME = "706f696e746572";

export const LANGUAGE_VERSION = "V3" as const;

export const ATTACK_IDS = [
  "attack_over_cap",
  "attack_unlisted_address",
  "attack_single_signature",
  "attack_inflated_fee",
  "attack_pay_while_paused",
  "attack_apply_officers_before_delay",
  "attack_junk_token_deposit",
  "attack_replay_past_period",
  "attack_double_spend_period",
  "attack_duplicate_allow_list",
  "attack_nftless_wallet_output",
  "attack_period_boundary_cross",
] as const;

export type AttackId = (typeof ATTACK_IDS)[number];

export const ATTACKS: { id: AttackId; title: string; aiken: string }[] = [
  {
    id: "attack_over_cap",
    title: "Pay more ada than the period still allows",
    aiken: "attack_over_cap",
  },
  {
    id: "attack_unlisted_address",
    title: "Pay an address that is not on the supplier list",
    aiken: "attack_unlisted_address",
  },
  {
    id: "attack_single_signature",
    title: "Pay with a single officer signature",
    aiken: "attack_single_signature",
  },
  {
    id: "attack_inflated_fee",
    title: "Pay a fee above the fee cap",
    aiken: "attack_inflated_fee",
  },
  {
    id: "attack_pay_while_paused",
    title: "Pay while the emergency brake is on",
    aiken: "attack_pay_while_paused",
  },
  {
    id: "attack_apply_officers_before_delay",
    title: "Apply an officer change before the delay",
    aiken: "attack_apply_officers_before_delay",
  },
  {
    id: "attack_junk_token_deposit",
    title: "Deposit a token that is not ada",
    aiken: "attack_junk_token_deposit",
  },
  {
    id: "attack_replay_past_period",
    title: "Spend against a period that has already closed",
    aiken: "attack_replay_past_period",
  },
  {
    id: "attack_double_spend_period",
    title: "Reset the period accumulator inside the same period",
    aiken: "attack_double_spend_period",
  },
  {
    id: "attack_duplicate_allow_list",
    title: "Repeat a supplier and pay someone else",
    aiken: "attack_duplicate_allow_list",
  },
  {
    id: "attack_nftless_wallet_output",
    title: "Leave an output at the wallet address without the NFT",
    aiken: "attack_nftless_wallet_output",
  },
  {
    id: "attack_period_boundary_cross",
    title: "Draw two periods with one validity range",
    aiken: "attack_period_boundary_cross",
  },
];
