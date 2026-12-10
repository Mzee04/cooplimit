import { deserializeDatum, mConStr0, mConStr1, serializeData, type Data } from "@meshsdk/core";
import {
  spendingPeriodStateToData,
  walletConfigToData,
  walletDatumToData,
  type SpendingPeriodState,
  type WalletConfig,
  type WalletDatum,
} from "@contracts-library/meshjs";

import { MAX_SPEND_LOVELACE } from "./parameters.js";

/** End of the `[start, end)` period that contains `timeMs`. Matches the on-chain helper. */
export function periodEnd(timeMs: number, intervalMs: number): number {
  if (intervalMs <= 0) throw new Error("Period length must be positive");
  return (Math.floor(timeMs / intervalMs) + 1) * intervalMs;
}

/** Seconds until the period that contains `asOf` ends. Ignores a stored period end. */
export function secondsUntilReset(asOf: number, intervalMs: number): number {
  return Math.max(0, Math.ceil((periodEnd(asOf, intervalMs) - asOf) / 1000));
}

/** Script hashes named in the deployment that are absent from the live wallet datum. */
export function scriptDrift(liveHashes: string[], expected: Record<string, string>): string[] {
  const live = new Set(liveHashes.map((hash) => hash.toLowerCase()));
  return Object.entries(expected).flatMap(([name, hash]) =>
    hash && !live.has(hash.toLowerCase()) ? [`${name} ${hash}`] : [],
  );
}

export type PeriodState = { period: number; accSpend: bigint };

/**
 * The state a spend must write, or a reason it must be refused.
 * `upperInclusive` follows the ledger bound. Mesh builds an inclusive upper
 * bound, so the default is inclusive and the bound must sit strictly inside
 * the period.
 */
export function transitionPeriod(input: {
  current: PeriodState;
  validFrom: number;
  validUntil: number;
  spent: bigint;
  intervalMs: number;
  maxSpend: bigint;
  upperInclusive?: boolean;
}): { ok: true; next: PeriodState } | { ok: false; reason: string } {
  const upperInclusive = input.upperInclusive ?? true;
  const period = periodEnd(input.validFrom, input.intervalMs);
  const samePeriod = upperInclusive ? input.validUntil < period : input.validUntil <= period;
  if (!samePeriod || periodEnd(input.validUntil, input.intervalMs) !== period) {
    return {
      ok: false,
      reason:
        "The validity range crosses a period boundary, so one transaction would draw two budgets.",
    };
  }
  if (period < input.current.period) {
    return {
      ok: false,
      reason: "This validity range sits in a period that has already been closed.",
    };
  }
  const same = input.current.period === period;
  const already = same ? input.current.accSpend : 0n;
  if (already + input.spent > input.maxSpend) {
    const left = input.maxSpend - already;
    return {
      ok: false,
      reason: `Over the period cap: ${input.spent} lovelace would be spent and ${left < 0n ? 0n : left} lovelace remains.`,
    };
  }
  return {
    ok: true,
    next: { period, accSpend: already + input.spent },
  };
}

/** Lovelace still available in the period that contains `nowMs`. */
export function remainingSpend(current: PeriodState, nowMs: number, intervalMs: number, maxSpend = MAX_SPEND_LOVELACE): bigint {
  const period = periodEnd(nowMs, intervalMs);
  if (current.period === period) {
    const left = maxSpend - current.accSpend;
    return left > 0n ? left : 0n;
  }
  if (current.period > period) return 0n;
  return maxSpend;
}

export function protocolSettingsData(paused: boolean): Data {
  return mConStr0([paused ? mConStr1([]) : mConStr0([])]);
}

type PlutusJson = {
  constructor?: number | bigint;
  fields?: PlutusJson[];
  int?: number | bigint;
  bytes?: string;
  map?: { k: PlutusJson; v: PlutusJson }[];
  list?: PlutusJson[];
};

function constrIndex(value: PlutusJson | undefined): number | null {
  const index = value?.constructor;
  return typeof index === "number" || typeof index === "bigint" ? Number(index) : null;
}

function asInt(value: PlutusJson | undefined, what: string): number {
  if (value?.int === undefined) throw new Error(`${what} is not an integer`);
  return Number(value.int);
}

function asBytes(value: PlutusJson | undefined, what: string): string {
  if (typeof value?.bytes !== "string") throw new Error(`${what} is not bytes`);
  return value.bytes;
}

/** `ProtocolSettings { pause_protocol }` from a settings `current` value. */
export function decodePaused(value: PlutusJson | undefined): boolean {
  const flag = constrIndex(value?.fields?.[0]);
  if (constrIndex(value) !== 0 || (flag !== 0 && flag !== 1)) {
    throw new Error("Settings value is not ProtocolSettings");
  }
  return flag === 1;
}

export function decodeWalletConfig(value: PlutusJson | undefined): WalletConfig {
  if (constrIndex(value) !== 0) throw new Error("Settings value is not WalletConfig");
  const members = value?.fields?.[0]?.list?.map((item) => asBytes(item, "member")) ?? [];
  const threshold = asInt(value?.fields?.[1], "threshold");
  return { members, threshold };
}

export type SettingsView = {
  current: PlutusJson;
  next: PlutusJson | null;
  nextApply: number | null;
};

export function decodeSettingsDatum(cbor: string): SettingsView {
  const json = deserializeDatum<PlutusJson>(cbor);
  const [current, next, nextApply] = json.fields ?? [];
  const nextValue = constrIndex(next) === 0 ? (next?.fields?.[0] ?? null) : null;
  const applyValue = constrIndex(nextApply) === 0 ? nextApply?.fields?.[0] : null;
  return {
    current: current ?? {},
    next: nextValue,
    nextApply: applyValue?.int === undefined ? null : Number(applyValue.int),
  };
}

function mapPairs(value: PlutusJson | undefined): { scriptHash: string; data: PlutusJson }[] {
  const entries = value?.map ?? [];
  return entries.map((entry) => ({
    scriptHash: asBytes(entry.k, "script hash"),
    data: entry.v,
  }));
}

export function decodePeriodState(data: PlutusJson | undefined): PeriodState {
  if (constrIndex(data) !== 0) throw new Error("Period state is not SpendingPeriodState");
  return {
    period: asInt(data?.fields?.[0], "period"),
    accSpend: BigInt(asInt(data?.fields?.[1], "acc_spend")),
  };
}

export type TreasuryDatum = {
  spenders: { scriptHash: string; data: PlutusJson }[];
  depositors: { scriptHash: string; data: PlutusJson }[];
};

export function decodeWalletDatum(cbor: string): TreasuryDatum {
  const json = deserializeDatum<PlutusJson>(cbor);
  const [spenders, depositors] = json.fields ?? [];
  return { spenders: mapPairs(spenders), depositors: mapPairs(depositors) };
}

/** Rebuild a Mesh wallet datum from a decoded one, swapping the period state. */
export function walletDatumFromDecoded(
  decoded: TreasuryDatum,
  periodHash: string,
  next: PeriodState,
): WalletDatum {
  return {
    spenders: decoded.spenders.map((entry) => ({
      scriptHash: entry.scriptHash,
      data:
        entry.scriptHash === periodHash
          ? spendingPeriodStateToData({ period: next.period, accSpend: Number(next.accSpend) })
          : (reencode(entry.data) as Data),
    })),
    depositors: decoded.depositors.map((entry) => ({
      scriptHash: entry.scriptHash,
      data: reencode(entry.data) as Data,
    })),
  };
}

/** Turn a deserialized Plutus JSON value back into Mesh `Data`. */
export function reencode(value: PlutusJson): Data {
  if (value.int !== undefined) return BigInt(value.int);
  if (value.bytes !== undefined) return value.bytes;
  if (value.list) return value.list.map(reencode);
  if (value.map) {
    return new Map(value.map.map((entry) => [reencode(entry.k), reencode(entry.v)]));
  }
  if (value.constructor !== undefined && value.fields) {
    const fields = value.fields.map(reencode);
    if (Number(value.constructor) === 0) return mConStr0(fields);
    if (Number(value.constructor) === 1) return mConStr1(fields);
  }
  throw new Error("Cannot re-encode a Plutus value");
}

export function initialWalletDatum(hashes: {
  period: string;
  allow: string;
  fee: string;
  pause: string;
  deposit: string;
}): WalletDatum {
  const zero: Data = 0;
  return {
    spenders: [
      { scriptHash: hashes.period, data: spendingPeriodStateToData({ period: 0, accSpend: 0 }) },
      { scriptHash: hashes.allow, data: zero },
      { scriptHash: hashes.fee, data: zero },
      { scriptHash: hashes.pause, data: zero },
    ],
    depositors: [{ scriptHash: hashes.deposit, data: zero }],
  };
}

/** Round-trip helper used by tests and by the datum the wallet is minted with. */
export function walletConfigCbor(config: WalletConfig): string {
  return serializeData(walletConfigToData(config), "Mesh");
}

export function walletDatumCbor(datum: WalletDatum): string {
  return serializeData(walletDatumToData(datum), "Mesh");
}

export type { SpendingPeriodState, WalletConfig, WalletDatum };
