import { deserializeDatum, MeshWallet, serializeData } from "@meshsdk/core";
import { settingsDatumToData, walletConfigToData } from "@contracts-library/meshjs";
import { describe, expect, it } from "vitest";

import { bundledBlueprint } from "./blueprint.generated.js";
import { ATTACKS, ATTACK_IDS, MAX_FEE_LOVELACE, MAX_SPEND_LOVELACE, THRESHOLD } from "./parameters.js";
import { acceptedAttack, attackHeadline, attackReport, classifyAttackError, CoopRefusal, evidenceLabel, mentionsHttpStatus, payChecks, previewChecks, reviewPay } from "./review.js";
import { deriveScripts } from "./scripts.js";
import { chainTime } from "./cooplimit.js";
import {
  decodePaused,
  decodeWalletConfig,
  decodeWalletDatum,
  periodEnd,
  scriptDrift,
  secondsUntilReset,
  protocolSettingsData,
  remainingSpend,
  transitionPeriod,
  walletDatumCbor,
  initialWalletDatum,
} from "./state.js";

const SEED = {
  txHash: "0000000000000000000000000000000000000000000000000000000000000000",
  outputIndex: 0,
};

describe("period accounting", () => {
  it("keeps a random spend inside one period and under the cap", () => {
    for (let i = 0; i < 40; i += 1) {
      const interval = 1 + (i * 97) % 5_000;
      const time = (i * 1_009) % 50_000;
      const spent = BigInt((i * 13) % 4_000);
      const end = periodEnd(time, interval);
      expect(end).toBeGreaterThan(time);
      expect(end % interval).toBe(0);
      const step = transitionPeriod({
        current: { period: 0, accSpend: 0n },
        validFrom: time,
        validUntil: time,
        spent,
        intervalMs: interval,
        maxSpend: 5_000n,
      });
      if (step.ok) {
        expect(step.next.accSpend <= 5_000n).toBe(true);
        expect(step.next.period).toBe(end);
      }
    }
  });

  it("anchors a period on a fixed grid", () => {
    expect(periodEnd(1_000, 1_000)).toBe(2_000);
    expect(periodEnd(2_000, 1_000)).toBe(3_000);
    expect(periodEnd(0, 600_000)).toBe(600_000);
  });

  it("accumulates a spend inside the current period", () => {
    const step = transitionPeriod({
      current: { period: 2_000, accSpend: 100n },
      validFrom: 1_500,
      validUntil: 1_900,
      spent: 50n,
      intervalMs: 1_000,
      maxSpend: 500n,
    });
    expect(step).toEqual({ ok: true, next: { period: 2_000, accSpend: 150n } });
  });

  it("rolls the accumulator into a later period", () => {
    const step = transitionPeriod({
      current: { period: 2_000, accSpend: 400n },
      validFrom: 2_100,
      validUntil: 2_400,
      spent: 20n,
      intervalMs: 1_000,
      maxSpend: 500n,
    });
    expect(step).toEqual({ ok: true, next: { period: 3_000, accSpend: 20n } });
  });

  it("refuses a spend over the remaining cap", () => {
    const step = transitionPeriod({
      current: { period: 2_000, accSpend: 400n },
      validFrom: 1_500,
      validUntil: 1_900,
      spent: 200n,
      intervalMs: 1_000,
      maxSpend: 500n,
    });
    expect(step.ok).toBe(false);
  });

  it("refuses a backdated period", () => {
    const step = transitionPeriod({
      current: { period: 3_000, accSpend: 10n },
      validFrom: 1_100,
      validUntil: 1_400,
      spent: 10n,
      intervalMs: 1_000,
      maxSpend: 500n,
    });
    expect(step.ok).toBe(false);
    if (!step.ok) expect(step.reason).toMatch(/already been closed/);
  });

  it("refuses a validity range that crosses the boundary", () => {
    const step = transitionPeriod({
      current: { period: 2_000, accSpend: 0n },
      validFrom: 1_900,
      validUntil: 2_100,
      spent: 10n,
      intervalMs: 1_000,
      maxSpend: 500n,
    });
    expect(step.ok).toBe(false);
    if (!step.ok) expect(step.reason).toMatch(/two budgets/);
  });

  it("reports the ada still available in the open period", () => {
    expect(remainingSpend({ period: 2_000, accSpend: 100n }, 1_500, 1_000, 500n)).toBe(400n);
    expect(remainingSpend({ period: 2_000, accSpend: 100n }, 2_100, 1_000, 500n)).toBe(500n);
  });
});

describe("payment review", () => {
  const base = {
    paused: false,
    recipient: "addr_supplier",
    allowed: ["addr_supplier", "addr_officer"],
    signers: ["aa", "bb"],
    officers: ["aa", "bb", "cc"],
    threshold: 2,
    amount: 10n,
    period: { period: 2_000, accSpend: 0n },
    nowMs: 1_500,
    intervalMs: 1_000,
    maxSpend: 500n,
    fee: 1n,
    maxFee: 5n,
  };

  it("accepts a payment inside the rules", () => {
    expect(() => reviewPay(base)).not.toThrow();
  });

  it("does not treat missing witnesses or an unknown fee as verified", () => {
    const rows = previewChecks({
      ...base,
      witnesses: [],
      witnessesKnown: false,
      fee: null,
    });
    expect(rows.find((row) => row.id === "threshold")).toMatchObject({
      state: "PENDING",
      detail: "Awaiting 2 approvals",
    });
    expect(rows.find((row) => row.id === "fee")).toMatchObject({
      state: "PENDING",
      detail: "Not calculated",
    });
    expect(rows.find((row) => row.id === "supplier")?.state).toBe("VERIFIED");
    expect(rows.find((row) => row.id === "period")?.state).toBe("VERIFIED");
    expect(rows.find((row) => row.id === "unpaused")?.state).toBe("VERIFIED");
    const over = previewChecks({ ...base, witnesses: base.signers, witnessesKnown: true, fee: 1n, amount: 600n });
    expect(over.find((row) => row.id === "period")?.state).toBe("FAILED");
  });

  it("counts the reset from the chain tip, not a stored period that has already ended", () => {
    const asOf = 700_000;
    const interval = 600_000;
    const storedEnd = 600_000;
    expect(storedEnd - asOf).toBeLessThan(0);
    expect(secondsUntilReset(asOf, interval)).toBe((periodEnd(asOf, interval) - asOf) / 1000);
    expect(secondsUntilReset(asOf, interval)).toBeGreaterThan(0);
  });

  it("reports a spender hash that is no longer the one in the deployment record", () => {
    const drifted = scriptDrift(["aa", "bb"], { "fee cap": "cc", "pause gate": "bb" });
    expect(drifted).toEqual(["fee cap cc"]);
  });

  it("labels an app-guard result separately from a validator refusal", () => {
    const guard = classifyAttackError(
      "attack_over_cap",
      new Error("Over the period cap: 1 lovelace would be spent and 0 lovelace remains."),
      {},
    );
    expect(evidenceLabel(guard)).toBe("application guard");
    const validator = classifyAttackError(
      "attack_unlisted_address",
      new Error("script evaluation failed: Reward[1] failed: Error evaluated"),
      {},
    );
    expect(evidenceLabel(validator)).toBe("validator refusal");
  });

  it("refuses a paused treasury", () => {
    expect(() => reviewPay({ ...base, paused: true })).toThrow(CoopRefusal);
    expect(() => reviewPay({ ...base, paused: true })).toThrow(/Paused/);
  });

  it("refuses a single signature", () => {
    expect(() => reviewPay({ ...base, signers: ["aa"] })).toThrow(/2 current officer/);
  });

  it("refuses an address that is not listed", () => {
    expect(() => reviewPay({ ...base, recipient: "addr_stranger" })).toThrow(/allow-list/);
  });

  it("refuses a spend over the cap", () => {
    expect(() => reviewPay({ ...base, amount: 600n })).toThrow(/period cap/);
  });

  it("gives a new period its full allowance", () => {
    expect(() =>
      reviewPay({
        ...base,
        amount: 400n,
        period: { period: 2_000, accSpend: 450n },
        nowMs: 2_100,
      }),
    ).not.toThrow();
  });

  it("rejects the second spend once the period is exhausted", () => {
    const checks = payChecks({
      ...base,
      amount: 200n,
      period: { period: 2_000, accSpend: 400n },
      nowMs: 1_500,
    });
    expect(checks.find((check) => check.id === "period")?.pass).toBe(false);
  });

  it("does not treat a duplicated supplier as a new address", () => {
    expect(() =>
      reviewPay({ ...base, allowed: ["addr_supplier", "addr_supplier"], recipient: "addr_stranger" }),
    ).toThrow(/allow-list/);
  });
});

describe("attack classification", () => {
  const hashes = { allow: "ab".repeat(28), period: "cd".repeat(28), wallet: "ef".repeat(28) };

  it("counts only the expected script as protection", () => {
    const expected = classifyAttackError(
      "attack_unlisted_address",
      new Error(`script evaluation failed\nscript: ${hashes.allow}`),
      hashes,
    );
    expect(expected.outcome).toBe("EXPECTED_VALIDATOR_REJECTION");
    expect(expected.refused).toBe(true);
    expect(expected.validator).toBe("allow");
    const other = classifyAttackError(
      "attack_unlisted_address",
      new Error(`script evaluation failed\nscript: ${hashes.period}`),
      hashes,
    );
    expect(other.outcome).toBe("UNEXPECTED_VALIDATOR_REJECTION");
    expect(other.refused).toBe(false);
  });

  it("does not treat a network failure as a successful refusal", () => {
    const result = classifyAttackError(
      "attack_over_cap",
      new Error("fetch failed: ECONNREFUSED"),
      hashes,
    );
    expect(result.outcome).toBe("INFRASTRUCTURE_ERROR");
    expect(result.refused).toBe(false);
  });

  it("reports a pre-submit provider error as an error, not as Not refused", () => {
    const provider = classifyAttackError(
      "attack_over_cap",
      new Error('404 Query not Found: blocks/latest'),
      hashes,
    );
    expect(provider.outcome).toBe("INFRASTRUCTURE_ERROR");
    expect(attackReport(provider)).toBe("Error");
    expect(attackHeadline(provider)).toBe("Error: attack_over_cap");
    expect(attackHeadline(provider)).not.toContain("Not refused");

    const build = classifyAttackError(
      "attack_single_signature",
      new Error("TxPartError: the builder rejected the transaction before evaluation"),
      hashes,
    );
    expect(build.outcome).toBe("LOCAL_VALIDATION_ERROR");
    expect(attackReport(build)).toBe("Error");
    expect(attackHeadline(build)).not.toContain("Not refused");
  });

  it("classifies live preprod strings: validator refusal, Koios 404, and the app guard", () => {
    const allow = "813f73040e6a447075650379a1600c02e72d642665993e48e351391c";
    const wallet = "7b95c2a1ddecbb758f0d68de6eae8047b2364093ef8b8f8cb60dbd4a";
    const live = { allow, wallet, period: "cd".repeat(28) };

    const withdrawal = classifyAttackError(
      "attack_unlisted_address",
      new Error(
        `withdrawal: script evaluation failed: Reward[1] failed: Error evaluated / script: ${allow}`,
      ),
      live,
    );
    expect(withdrawal.outcome).toBe("EXPECTED_VALIDATOR_REJECTION");
    expect(attackReport(withdrawal)).toBe("Refused");
    expect(attackHeadline(withdrawal)).not.toContain("Error");
    expect(mentionsHttpStatus(allow)).toBe(false);
    expect(mentionsHttpStatus("HTTP 503")).toBe(true);
    expect(mentionsHttpStatus('{"status":503}')).toBe(true);

    const spend = classifyAttackError(
      "attack_single_signature",
      new Error(
        `spend: script evaluation failed: Spend[0] failed: Error evaluated / script: ${wallet}`,
      ),
      live,
    );
    expect(spend.outcome).toBe("EXPECTED_VALIDATOR_REJECTION");
    expect(attackReport(spend)).toBe("Refused");

    const koios = classifyAttackError("attack_over_cap", new Error("404 Query not Found"), live);
    expect(koios.outcome).toBe("INFRASTRUCTURE_ERROR");
    expect(attackReport(koios)).toBe("Error");

    const precheck = classifyAttackError(
      "attack_over_cap",
      new Error(
        "Over the period cap: 450000001 lovelace would be spent and 450000000 lovelace remains.",
      ),
      live,
    );
    expect(precheck.outcome).toBe("APP_GUARD_REJECTION");
    expect(precheck.validator).toBe("app guard");
    expect(attackReport(precheck)).toBe("Refused");
    expect(attackHeadline(precheck)).toBe("Refused (app guard): attack_over_cap");
  });

  it("reserves Not refused for an accepted transaction and Refused for a validator rejection", () => {
    const accepted = acceptedAttack("attack_over_cap", "evaluation accepted the transaction");
    expect(attackReport(accepted)).toBe("Not refused");
    expect(attackHeadline(accepted)).toBe("Not refused: attack_over_cap");

    const refused = classifyAttackError(
      "attack_unlisted_address",
      new Error(`script evaluation failed\nscript: ${hashes.allow}`),
      hashes,
    );
    expect(attackReport(refused)).toBe("Refused");
    expect(refused.refused).toBe(true);
  });
});

describe("chain time", () => {
  it("reads Koios /tip when blocks/latest is missing", async () => {
    const calls: string[] = [];
    const fetcher = {
      async get(url: string) {
        calls.push(url);
        if (url === "blocks/latest") throw new Error("404 Query not Found");
        if (url === "tip") return [{ hash: "ab", block_time: 1_796_934_328, abs_slot: 141_251_128 }];
        throw new Error(url);
      },
    };
    await expect(chainTime(fetcher)).resolves.toBe(1_796_934_328_000);
    expect(calls).toEqual(["blocks/latest", "tip"]);
  });

  it("reads Blockfrost blocks/latest and does not call Koios tip", async () => {
    const fetcher = {
      async get(url: string) {
        if (url === "blocks/latest") return { time: 1_700_000_100, slot: 5 };
        throw new Error(`unexpected ${url}`);
      },
    };
    await expect(chainTime(fetcher)).resolves.toBe(1_700_000_100_000);
  });

  it("falls back to fetchLatestBlock when neither raw route has a clock", async () => {
    const fetcher = {
      async get() {
        throw new Error("404");
      },
      async fetchLatestBlock() {
        return { time: 1_700_000_200 };
      },
    };
    await expect(chainTime(fetcher)).resolves.toBe(1_700_000_200_000);
  });
});

describe("attack catalogue", () => {
  it("lists the twelve on-chain cases", () => {
    expect(ATTACKS).toHaveLength(12);
    expect(ATTACKS.map((attack) => attack.id)).toEqual([...ATTACK_IDS]);
    expect(new Set(ATTACKS.map((attack) => attack.aiken)).size).toBe(12);
  });

  it("uses a 2-of-3 threshold and positive caps", () => {
    expect(THRESHOLD).toBe(2);
    expect(MAX_SPEND_LOVELACE).toBe(500_000_000n);
    expect(MAX_FEE_LOVELACE > 0n).toBe(true);
  });
});

describe("datums", () => {
  it("round-trips WalletConfig", () => {
    const config = {
      members: ["11".repeat(28), "22".repeat(28), "33".repeat(28)],
      threshold: 2,
    };
    const cbor = serializeData(
      settingsDatumToData({ current: walletConfigToData(config), next: null, nextApply: null }),
      "Mesh",
    );
    const json = deserializeDatum<{ fields: Parameters<typeof decodeWalletConfig>[0][] }>(cbor);
    expect(decodeWalletConfig(json.fields[0])).toEqual(config);
  });

  it("round-trips the pause flag", () => {
    for (const paused of [true, false]) {
      const cbor = serializeData(
        settingsDatumToData({ current: protocolSettingsData(paused), next: null, nextApply: null }),
        "Mesh",
      );
      const json = deserializeDatum<{ fields: Parameters<typeof decodePaused>[0][] }>(cbor);
      expect(decodePaused(json.fields[0])).toBe(paused);
    }
  });

  it("round-trips the wallet datum marker and period state", () => {
    const datum = initialWalletDatum({
      period: "11".repeat(28),
      allow: "22".repeat(28),
      fee: "33".repeat(28),
      pause: "44".repeat(28),
      deposit: "55".repeat(28),
    });
    const decoded = decodeWalletDatum(walletDatumCbor(datum));
    expect(decoded.spenders.map((entry) => entry.scriptHash)).toEqual([
      "11".repeat(28),
      "22".repeat(28),
      "33".repeat(28),
      "44".repeat(28),
    ]);
    expect(decoded.depositors).toHaveLength(1);
  });
});

describe("script derivation", () => {
  const bundled = bundledBlueprint !== null;

  it.runIf(bundled)("derives a pointer policy that does not depend on the officer delay", async () => {
    const base = await sample(0);
    const first = deriveScripts(bundledBlueprint!, base);
    const second = deriveScripts(bundledBlueprint!, { ...base, officerDelayMs: 999 });
    expect(first.pointerPolicyId).toMatch(/^[0-9a-f]{56}$/);
    expect(second.pointerPolicyId).toBe(first.pointerPolicyId);
    expect(second.settingsPolicyId).not.toBe(first.settingsPolicyId);
    expect(first.officersHash).toMatch(/^[0-9a-f]{56}$/);
    expect(first.pauseGateHash).toMatch(/^[0-9a-f]{56}$/);
  });

  it.runIf(bundled)("changes the wallet when the seed changes", async () => {
    const first = deriveScripts(bundledBlueprint!, await sample(0));
    const second = deriveScripts(bundledBlueprint!, await sample(1));
    expect(second.walletPolicyId).not.toBe(first.walletPolicyId);
    expect(first.walletAddress.startsWith("addr_test")).toBe(true);
  });
});

async function sample(index: number) {
  const brewed = MeshWallet.brew();
  const words = Array.isArray(brewed) ? brewed : String(brewed).split(" ");
  const wallet = new MeshWallet({ networkId: 0, key: { type: "mnemonic", words } });
  await wallet.init();
  const address = await wallet.getChangeAddress();
  return {
    pointerSeed: { ...SEED, outputIndex: index },
    settingsSeed: { ...SEED, outputIndex: index + 1 },
    pauseSeed: { ...SEED, outputIndex: index + 2 },
    walletSeed: { ...SEED, outputIndex: index + 3 },
    officers: ["11".repeat(28), "22".repeat(28), "33".repeat(28)],
    officerAddresses: [address],
    suppliers: [address],
  };
}
