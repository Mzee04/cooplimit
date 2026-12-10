import {
  ForgeScript,
  MeshWallet,
  type BuiltTx,
  type IFetcher,
  type ISubmitter,
  type NetworkInput,
  type UTxO,
  TxBuilder,
  deserializeAddress,
  guard,
  mint,
  output,
  referenceInput,
  resolveScriptHash,
  spend,
  validity,
  type TxWallet,
} from "@meshsdk/core";
import {
  applyParts,
  applyRedeemer,
  authorizationParts,
  proposeParts,
  settingsDatumToData,
  slotStart,
  walletConfigToData,
  walletDepositParts,
  walletSpendParts,
  walletUpdatePermissionsParts,
  type ScriptAuthorizer,
  type SettingsDatum,
  type WalletDatum,
  SETTINGS_TOKEN_NAME,
  fullRecipientAllowListScript,
  scriptHashOf,
} from "@contracts-library/meshjs";

import { bundledBlueprint } from "./blueprint.generated.js";
import type { Blueprint } from "./blueprint.js";
import type { CoopDeployment } from "./deployment.js";
import {
  LANGUAGE_VERSION,
  MAX_FEE_LOVELACE,
  MAX_SPEND_LOVELACE,
  POINTER_TOKEN_NAME,
  WALLET_TOKEN_NAME,
  type AttackId,
} from "./parameters.js";
import {
  acceptedAttack,
  type AttackResult,
  classifyAttackError,
  CoopRefusal,
  PrerequisiteMissing,
  reviewPay,
} from "./review.js";
import { deriveScripts, type DerivedScripts } from "./scripts.js";
import {
  decodePaused,
  decodePeriodState,
  decodeSettingsDatum,
  decodeWalletConfig,
  decodeWalletDatum,
  protocolSettingsData,
  reencode,
  remainingSpend,
  transitionPeriod,
  walletDatumFromDecoded,
  type PeriodState,
  type TreasuryDatum,
} from "./state.js";

export type Chain = IFetcher & ISubmitter;

export type TreasuryView = {
  balanceLovelace: bigint;
  asOf: number;
  paused: boolean;
  pauseApplyAfter: number | null;
  pendingPause: boolean | null;
  officers: string[];
  threshold: number;
  officerApplyAfter: number | null;
  pendingOfficers: string[] | null;
  pendingThreshold: number | null;
  suppliers: string[];
  period: PeriodState;
  remainingLovelace: bigint;
  maxSpendLovelace: bigint;
  walletAddress: string;
  walletPolicyId: string;
  settingsPolicyId: string;
  pausePolicyId: string;
  /** Script hashes currently threaded through the wallet datum. */
  spenderHashes: string[];
  depositorHashes: string[];
};

const SETTINGS_LABEL = "settings";

function unitOf(policyId: string, tokenName: string): string {
  return policyId + tokenName;
}

function lovelaceOf(utxo: UTxO): bigint {
  const hit = utxo.output.amount.find((asset) => asset.unit === "lovelace");
  if (!hit || !/^\d+$/.test(hit.quantity)) {
    throw new Error("That UTxO does not carry an integer lovelace amount.");
  }
  return BigInt(hit.quantity);
}

function findByUnit(utxos: UTxO[], unit: string): UTxO | undefined {
  return utxos.find((utxo) => utxo.output.amount.some((asset) => asset.unit === unit));
}

/**
 * Prefer an inline datum over the indexer's `data_hash`.
 *
 * Yaci Store's address endpoint returns both, and its hash does not match the
 * datum Mesh recomputes, so a spend of that UTxO is rejected before evaluation.
 * Blockfrost and Koios are expected to return a matching pair. Dropping the
 * hash whenever an inline datum is present lets the builder hash the datum
 * itself. This assumes `plutusData` is the datum the script will see. If an
 * indexer put a wrong inline datum and a correct hash, this would hide the
 * mismatch; we have only observed the opposite on Yaci.
 */
function trustInlineDatum(utxo: UTxO): UTxO {
  if (!utxo.output.plutusData || !utxo.output.dataHash) return utxo;
  return { ...utxo, output: { ...utxo.output, dataHash: undefined } };
}

/** POSIX seconds from Blockfrost `blocks/latest` and from Yaci Store. */
function timeFromLatestBlock(body: unknown): number | undefined {
  if (!body || typeof body !== "object" || Array.isArray(body)) return undefined;
  return posixSeconds((body as { time?: unknown }).time);
}

/**
 * POSIX seconds from Koios `GET /tip`.
 * The row carries `block_time` (seconds) and `abs_slot`. Slot alone is not a clock.
 */
function timeFromKoiosTip(body: unknown): number | undefined {
  const row = Array.isArray(body) ? body[0] : body;
  if (!row || typeof row !== "object") return undefined;
  const tip = row as { block_time?: unknown; abs_slot?: unknown };
  if (tip.abs_slot === undefined && tip.block_time === undefined) return undefined;
  return posixSeconds(tip.block_time);
}

function posixSeconds(value: unknown): number | undefined {
  const seconds = typeof value === "number" ? value : typeof value === "string" && /^\d+$/.test(value) ? Number(value) : Number.NaN;
  if (!Number.isFinite(seconds) || seconds <= 0) return undefined;
  return seconds * 1000;
}

async function readChainClock(
  fetcher: IFetcher,
  path: string,
  read: (body: unknown) => number | undefined,
): Promise<number | undefined> {
  try {
    return read(await fetcher.get(path));
  } catch {
    return undefined;
  }
}

/**
 * Chain time in milliseconds.
 *
 * Blockfrost and Yaci Store expose `GET blocks/latest` (`time`, POSIX seconds).
 * Koios has no such route (404) and exposes `GET /tip` (`block_time`, `abs_slot`).
 * Each route is tried, then Mesh `fetchLatestBlock` when the provider has it.
 */
export async function chainTime(fetcher: IFetcher): Promise<number> {
  const fromLatest = await readChainClock(fetcher, "blocks/latest", timeFromLatestBlock);
  if (fromLatest !== undefined) return fromLatest;
  const fromTip = await readChainClock(fetcher, "tip", timeFromKoiosTip);
  if (fromTip !== undefined) return fromTip;
  if (typeof fetcher.fetchLatestBlock === "function") {
    try {
      const block = await fetcher.fetchLatestBlock();
      const fromMesh = posixSeconds(block?.time);
      if (fromMesh !== undefined) return fromMesh;
    } catch {
      // Both raw routes failed and this provider could not answer either.
    }
  }
  throw new Error("The provider did not return the latest block time.");
}

function authorizerFor(scripts: DerivedScripts): ScriptAuthorizer {
  return { scriptCbor: scripts.officers.code, version: LANGUAGE_VERSION };
}

function officerGuards(hashes: string[]) {
  return hashes.map((keyHash) => guard.pubKey({ keyHash }));
}

function requireBlueprint(blueprint: Blueprint | null): Blueprint {
  if (blueprint === null) {
    throw new Error(
      "No blueprint is bundled. Run the on-chain build, then the off-chain build.",
    );
  }
  return blueprint;
}

export class CoopLimit {
  readonly scripts: DerivedScripts;
  private readonly provider: Chain;
  private readonly network: NetworkInput;
  private readonly deployment: CoopDeployment;
  private readonly payer?: TxWallet;

  constructor(input: {
    provider: Chain;
    network: NetworkInput;
    deployment: CoopDeployment;
    payer?: TxWallet;
    blueprint?: Blueprint | null;
  }) {
    this.provider = input.provider;
    this.network = input.network;
    this.deployment = input.deployment;
    if (input.deployment.network === "mainnet" || input.deployment.networkId === 1) {
      throw new Error("CoopLimit refuses mainnet keys and mainnet transactions.");
    }
    this.payer = input.payer;
    this.scripts = deriveScripts(requireBlueprint(input.blueprint ?? bundledBlueprint), {
      pointerSeed: input.deployment.pointerSeed,
      settingsSeed: input.deployment.settingsSeed,
      pauseSeed: input.deployment.pauseSeed,
      walletSeed: input.deployment.walletSeed,
      officers: input.deployment.officers,
      officerAddresses: input.deployment.officerAddresses,
      suppliers: input.deployment.suppliers,
      threshold: input.deployment.threshold,
      periodIntervalMs: input.deployment.periodIntervalMs,
      maxSpendLovelace: BigInt(input.deployment.maxSpendLovelace),
      maxFeeLovelace: BigInt(input.deployment.maxFeeLovelace),
      officerDelayMs: input.deployment.officerDelayMs,
      pauseDelayMs: input.deployment.pauseDelayMs,
      networkId: input.deployment.networkId,
    });
  }

  private async actingOfficers(): Promise<string[]> {
    const view = await this.view();
    if (view.officers.length < view.threshold) {
      throw new Error("The officer set on chain is smaller than its threshold.");
    }
    return view.officers.slice(0, view.threshold);
  }

  /** Signers the caller collected, or the first threshold officers when none were named. */
  private async requiredSigners(signers?: string[]): Promise<string[]> {
    if (!signers || signers.length === 0) return this.actingOfficers();
    const view = await this.view();
    const unique = [...new Set(signers.filter((hash) => view.officers.includes(hash)))];
    if (unique.length < view.threshold) {
      throw new Error(`Awaiting ${view.threshold} approvals. Matched ${unique.length}.`);
    }
    return unique.slice(0, view.threshold);
  }

  private builder(): TxBuilder {
    return new TxBuilder({ network: this.network, provider: this.provider });
  }

  private requirePayer(): TxWallet {
    if (!this.payer) throw new Error("An officer wallet is required before building a transaction.");
    return this.payer;
  }

  private async utxoAt(address: string, unit: string): Promise<UTxO> {
    const found = findByUnit(await this.provider.fetchAddressUTxOs(address), unit);
    if (!found) throw new Error(`No UTxO holding ${unit} at ${address}.`);
    return trustInlineDatum(found);
  }

  private async walletUtxo(): Promise<UTxO> {
    return this.utxoAt(
      this.deployment.walletAddress,
      unitOf(this.deployment.walletPolicyId, WALLET_TOKEN_NAME),
    );
  }

  private async settingsUtxo(): Promise<UTxO> {
    return this.utxoAt(
      this.deployment.settingsAddress,
      unitOf(this.deployment.settingsPolicyId, SETTINGS_TOKEN_NAME),
    );
  }

  private async pauseUtxo(): Promise<UTxO> {
    return this.utxoAt(
      this.deployment.pauseAddress,
      unitOf(this.deployment.pausePolicyId, SETTINGS_TOKEN_NAME),
    );
  }

  private async pointerUtxo(): Promise<UTxO> {
    return this.utxoAt(
      this.deployment.pointerAddress,
      unitOf(this.deployment.pointerPolicyId, POINTER_TOKEN_NAME),
    );
  }

  private allowedAddresses(): string[] {
    return [...this.deployment.suppliers, ...this.deployment.officerAddresses];
  }

  async view(now?: number): Promise<TreasuryView> {
    const [wallet, settings, pause] = await Promise.all([
      this.walletUtxo(),
      this.settingsUtxo(),
      this.pauseUtxo(),
    ]);
    const walletDatum = decodeWalletDatum(wallet.output.plutusData ?? "");
    const periodEntry = walletDatum.spenders.find(
      (entry) => entry.scriptHash === this.deployment.periodHash,
    );
    const period = periodEntry
      ? decodePeriodState(periodEntry.data)
      : { period: 0, accSpend: 0n };
    const settingsView = decodeSettingsDatum(settings.output.plutusData ?? "");
    const pauseView = decodeSettingsDatum(pause.output.plutusData ?? "");
    const config = decodeWalletConfig(settingsView.current);
    const pendingConfig = settingsView.next ? decodeWalletConfig(settingsView.next) : null;
    const maxSpend = BigInt(this.deployment.maxSpendLovelace);
    const asOf = now ?? (await chainTime(this.provider));
    return {
      asOf,
      balanceLovelace: lovelaceOf(wallet),
      paused: decodePaused(pauseView.current),
      pendingPause: pauseView.next ? decodePaused(pauseView.next) : null,
      pauseApplyAfter: pauseView.nextApply,
      officers: config.members,
      threshold: config.threshold,
      pendingOfficers: pendingConfig?.members ?? null,
      pendingThreshold: pendingConfig?.threshold ?? null,
      officerApplyAfter: settingsView.nextApply,
      suppliers: this.deployment.suppliers,
      period,
      remainingLovelace: remainingSpend(period, asOf, this.deployment.periodIntervalMs, maxSpend),
      maxSpendLovelace: maxSpend,
      walletAddress: this.deployment.walletAddress,
      walletPolicyId: this.deployment.walletPolicyId,
      settingsPolicyId: this.deployment.settingsPolicyId,
      pausePolicyId: this.deployment.pausePolicyId,
      spenderHashes: walletDatum.spenders.map((entry) => entry.scriptHash),
      depositorHashes: walletDatum.depositors.map((entry) => entry.scriptHash),
    };
  }

  /** Deposit ada. The depositor allow-list rejects anything that is not ada. */
  async deposit(lovelace: bigint): Promise<BuiltTx> {
    if (lovelace <= 0n) throw new Error("Deposit must be greater than zero.");
    const wallet = await this.walletUtxo();
    const datum = this.continueDatum(decodeWalletDatum(wallet.output.plutusData ?? ""), null);
    return this.builder().build(
      walletDepositParts({
        script: this.scripts.wallet,
        walletUtxo: wallet,
        datum,
        deposit: [{ unit: "lovelace", quantity: lovelace.toString() }],
        depositorScripts: [this.scripts.deposit],
      }),
      { payer: this.requirePayer() },
    );
  }

  /**
   * Pay `lovelace` to `recipient`. `signers` are officer key hashes. Two are
   * required. Set `check` to false to build a payment the validators should
   * reject (the attack panel).
   */
  async pay(
    recipient: string,
    lovelace: bigint,
    signers: string[],
    check = true,
  ): Promise<BuiltTx> {
    const snapshot = await this.view();
    const currentSigners = signers.filter((hash) => snapshot.officers.includes(hash));
    if (check) {
      reviewPay({
        paused: snapshot.paused,
        recipient,
        allowed: this.allowedAddresses(),
        signers,
        officers: snapshot.officers,
        threshold: snapshot.threshold,
        amount: lovelace,
        period: snapshot.period,
        nowMs: snapshot.asOf,
        intervalMs: this.deployment.periodIntervalMs,
        maxSpend: snapshot.maxSpendLovelace,
        fee: 0n,
        maxFee: BigInt(this.deployment.maxFeeLovelace),
      });
    }
    return this.spend(
      recipient,
      lovelace,
      check ? currentSigners : signers,
      snapshot.period,
    );
  }

  private async spend(
    recipient: string,
    lovelace: bigint,
    signers: string[],
    current: PeriodState,
    stateOverride?: PeriodState,
    validityOverride?: { from: number; until: number },
    forceInvalidPeriod = false,
  ): Promise<BuiltTx> {
    const wallet = await this.walletUtxo();
    const settings = await this.settingsUtxo();
    const pause = await this.pauseUtxo();
    const builder = this.builder();
    const now = await chainTime(this.provider);
    const bounds = validityOverride ?? this.validity(builder, now);
    const spent = lovelace;
    const next =
      stateOverride ??
      this.expectTransition(current, bounds.from, bounds.until, spent, forceInvalidPeriod);
    const datum = this.continueDatum(decodeWalletDatum(wallet.output.plutusData ?? ""), next);
    const change = wallet.output.amount.map((asset) =>
      asset.unit === "lovelace"
        ? { unit: "lovelace", quantity: (BigInt(asset.quantity) - lovelace).toString() }
        : asset,
    );
    return builder.build(
      [
        walletSpendParts({
          script: this.scripts.wallet,
          walletUtxo: wallet,
          settingsUtxo: settings,
          datum,
          payoutAddress: recipient,
          payoutAmount: [{ unit: "lovelace", quantity: lovelace.toString() }],
          changeAmount: change,
          signers,
          spenderScripts: [
            this.scripts.period,
            this.scripts.allow,
            this.scripts.fee,
            this.scripts.pauseGate,
          ],
          validFrom: bounds.from,
          validUntil: bounds.until,
        }),
        referenceInput({ utxo: pause, label: "pause" }),
      ],
      { payer: this.requirePayer() },
    );
  }

  private expectTransition(
    current: PeriodState,
    from: number,
    until: number,
    spent: bigint,
    forceInvalidPeriod = false,
  ): PeriodState {
    const step = transitionPeriod({
      current,
      validFrom: from,
      validUntil: until,
      spent,
      intervalMs: this.deployment.periodIntervalMs,
      maxSpend: BigInt(this.deployment.maxSpendLovelace),
    });
    if (step.ok) return step.next;
    if (!forceInvalidPeriod) throw new Error(step.reason);
    // Write the over-cap accumulator anyway so the period validator, not this
    // guard, is what refuses the transaction during evaluation.
    const interval = this.deployment.periodIntervalMs;
    const period = (Math.floor(from / interval) + 1) * interval;
    const already = current.period === period ? current.accSpend : 0n;
    return { period, accSpend: already + spent };
  }

  private validity(builder: TxBuilder, now: number): { from: number; until: number } {
    const end = (Math.floor(now / this.deployment.periodIntervalMs) + 1) * this.deployment.periodIntervalMs;
    const untilMs = Math.min(now + 120_000, end - 1_000);
    if (untilMs <= now) {
      throw new Error("Too close to the end of the period. Wait for the next one and pay again.");
    }
    return { from: slotStart(builder, now), until: slotStart(builder, untilMs) };
  }

  private continueDatum(decoded: TreasuryDatum, next: PeriodState | null): WalletDatum {
    const period = next ?? { period: 0, accSpend: 0n };
    if (next === null) {
      const entry = decoded.spenders.find((item) => item.scriptHash === this.deployment.periodHash);
      return walletDatumFromDecoded(
        decoded,
        this.deployment.periodHash,
        entry ? decodePeriodState(entry.data) : period,
      );
    }
    return walletDatumFromDecoded(decoded, this.deployment.periodHash, next);
  }

  async proposePause(paused: boolean, signers?: string[]): Promise<{ built: BuiltTx; applyAfter: number }> {
    return this.proposeSettings(await this.pauseUtxo(), this.scripts.pause, protocolSettingsData(paused), this.deployment.pauseDelayMs, signers);
  }

  async applyPause(signers?: string[]): Promise<BuiltTx> {
    return this.applySettings(await this.pauseUtxo(), this.scripts.pause, undefined, signers);
  }

  async proposeOfficers(members: string[], threshold: number): Promise<{ built: BuiltTx; applyAfter: number }> {
    if (threshold <= 0 || threshold > new Set(members).size) {
      throw new Error("Threshold must be between 1 and the number of distinct officers.");
    }
    return this.proposeSettings(
      await this.settingsUtxo(),
      this.scripts.settings,
      walletConfigToData({ members, threshold }),
      this.deployment.officerDelayMs,
    );
  }

  async applyOfficers(): Promise<BuiltTx> {
    return this.applySettings(await this.settingsUtxo(), this.scripts.settings);
  }

  private async proposeSettings(
    utxo: UTxO,
    script: DerivedScripts["settings"],
    newValue: SettingsDatum["current"],
    applyDelay: number,
    signers?: string[],
  ): Promise<{ built: BuiltTx; applyAfter: number }> {
    const pointer = await this.pointerUtxo();
    const view = decodeSettingsDatum(utxo.output.plutusData ?? "");
    const datum: SettingsDatum = {
      current: reencode(view.current),
      next: view.next ? reencode(view.next) : null,
      nextApply: view.nextApply,
    };
    const validFrom = slotStart(this.builder(), await chainTime(this.provider));
    const built = await this.builder().build(
      [
        ...officerGuards(await this.requiredSigners(signers)),
        proposeParts({
          script,
          settingsUtxo: utxo,
          datum,
          newValue,
          validFrom,
          proposeAuth: this.scripts.admin,
          authorizer: authorizerFor(this.scripts),
          applyDelay,
          ttlMs: 120_000,
        }),
        referenceInput({ utxo: pointer, label: "pointer" }),
        ...(await this.settingsReferenceUnless(utxo)),
      ],
      { payer: this.requirePayer() },
    );
    const applyAfter = validFrom + 120_000 + applyDelay;
    return { built, applyAfter };
  }

  private async applySettings(
    utxo: UTxO,
    script: DerivedScripts["settings"],
    validFrom?: number,
    signers?: string[],
  ): Promise<BuiltTx> {
    const pointer = await this.pointerUtxo();
    const view = decodeSettingsDatum(utxo.output.plutusData ?? "");
    const datum: SettingsDatum = {
      current: reencode(view.current),
      next: view.next ? reencode(view.next) : null,
      nextApply: view.nextApply,
    };
    const from = validFrom ?? slotStart(this.builder(), await chainTime(this.provider));
    return this.builder().build(
      [
        ...officerGuards(await this.requiredSigners(signers)),
        applyParts({
          script,
          settingsUtxo: utxo,
          datum,
          validFrom: from,
          applyAuth: this.scripts.admin,
          authorizer: authorizerFor(this.scripts),
        }),
        referenceInput({ utxo: pointer, label: "pointer" }),
        ...(await this.settingsReferenceUnless(utxo)),
      ],
      { payer: this.requirePayer() },
    );
  }

  /** Settings #1 is a reference input for pause changes, and the spent input for officer changes. */
  private async settingsReferenceUnless(spent: UTxO) {
    if (spent.output.address === this.deployment.settingsAddress) return [];
    return [referenceInput({ utxo: await this.settingsUtxo(), label: "officers" })];
  }

  async setSuppliers(suppliers: string[]): Promise<{ built: BuiltTx; allowHash: string }> {
    const wallet = await this.walletUtxo();
    const pointer = await this.pointerUtxo();
    const settings = await this.settingsUtxo();
    const decoded = decodeWalletDatum(wallet.output.plutusData ?? "");
    const nextScript = fullRecipientAllowListScript({
      wallet: { kind: "script", hash: this.deployment.walletPolicyId },
      walletTokenName: WALLET_TOKEN_NAME,
      allowed: [...suppliers, ...this.deployment.officerAddresses],
    });
    const allowHash = scriptHashOf(nextScript);
    const period = decodePeriodState(
      decoded.spenders.find((entry) => entry.scriptHash === this.deployment.periodHash)?.data,
    );
    const kept = walletDatumFromDecoded(decoded, this.deployment.periodHash, period);
    const datum: WalletDatum = {
      spenders: kept.spenders.map((entry) =>
        entry.scriptHash === this.deployment.allowListHash
          ? { scriptHash: allowHash, data: 0 }
          : entry,
      ),
      depositors: kept.depositors,
    };
    const built = await this.builder().build(
      [
        ...officerGuards(await this.actingOfficers()),
        walletUpdatePermissionsParts({
          script: this.scripts.wallet,
          walletUtxo: wallet,
          newDatum: datum,
          admin: this.scripts.admin,
          authorizer: authorizerFor(this.scripts),
          registerScripts: [nextScript],
          deregisterScripts: [this.scripts.allow],
        }),
        referenceInput({ utxo: pointer, label: "pointer" }),
        referenceInput({ utxo: settings, label: "officers" }),
      ],
      { payer: this.requirePayer() },
    );
    return { built, allowHash };
  }

  async close(): Promise<BuiltTx> {
    throw new CoopRefusal(
      "refused",
      "officers_auth refuses every transaction that burns a token. Closing the wallet would skip the period cap, the allow-list, the fee cap and the pause gate, so that path is closed. Move the funds with ordinary payouts, or deploy a new treasury.",
    );
  }

  /**
   * Build one attack and return the validator's refusal. The transaction is
   * not submitted when evaluation fails, and it is not submitted when it
   * unexpectedly succeeds either.
   */
  async attack(id: AttackId, options?: { evaluateOnChain?: boolean }): Promise<AttackResult> {
    const hashes = {
      period: this.deployment.periodHash,
      allow: this.deployment.allowListHash,
      wallet: this.deployment.walletPolicyId,
      fee: this.deployment.feeCapHash,
      pauseGate: this.deployment.pauseGateHash,
      settings: this.deployment.settingsPolicyId,
      deposit: this.deployment.depositAllowHash,
    };
    try {
      await this.buildAttack(id, options);
      return acceptedAttack(id, "evaluation accepted the transaction");
    } catch (err) {
      return classifyAttackError(id, err, hashes);
    }
  }

  private async buildAttack(id: AttackId, options?: { evaluateOnChain?: boolean }): Promise<BuiltTx> {
    const snapshot = await this.view();
    if (!this.deployment.suppliers[0]) {
      throw new PrerequisiteMissing("The deployment has no supplier address.");
    }
    const supplier = this.deployment.suppliers[0];
    const stranger = await freshEnterpriseAddress(this.deployment.networkId);
    const two = snapshot.officers.slice(0, snapshot.threshold);
    switch (id) {
      case "attack_over_cap":
        if (options?.evaluateOnChain) {
          return this.spend(
            supplier,
            snapshot.remainingLovelace + 1n,
            two,
            snapshot.period,
            undefined,
            undefined,
            true,
          );
        }
        return this.pay(supplier, snapshot.remainingLovelace + 1n, two, false);
      case "attack_unlisted_address":
        return this.pay(stranger, 1_000_000n, two, false);
      case "attack_single_signature":
        return this.pay(supplier, 1_000_000n, snapshot.officers.slice(0, 1), false);
      case "attack_inflated_fee":
        return this.spendWithFee(supplier, 1_000_000n, two, BigInt(this.deployment.maxFeeLovelace) + 1_000_000n);
      case "attack_pay_while_paused":
        if (!snapshot.paused) {
          throw new PrerequisiteMissing(
            "The brake is off. Pause, wait out the delay, apply, then run this attack so the pause gate is the script that refuses.",
          );
        }
        return this.pay(supplier, 1_000_000n, two, false);
      case "attack_apply_officers_before_delay":
        return this.applyBeforeDelay();
      case "attack_junk_token_deposit":
        return this.junkDeposit();
      case "attack_replay_past_period":
        return this.spendInPastPeriod(supplier, two);
      case "attack_double_spend_period":
        return this.spendWithLyingState(supplier, two);
      case "attack_duplicate_allow_list":
        return this.payListedAndStranger(supplier, stranger, two);
      case "attack_nftless_wallet_output":
        return this.spendWithStrandedOutput(supplier, two);
      case "attack_period_boundary_cross":
        return this.spendAcrossBoundary(supplier, two);
      default:
        throw new Error(`Unknown attack ${id satisfies never}`);
    }
  }

  /** A real enterprise address from a throwaway key. Not a mutated bech32 string. */
  private async payListedAndStranger(listed: string, stranger: string, signers: string[]): Promise<BuiltTx> {
    const wallet = await this.walletUtxo();
    const settings = await this.settingsUtxo();
    const pause = await this.pauseUtxo();
    const builder = this.builder();
    const now = await chainTime(this.provider);
    const bounds = this.validity(builder, now);
    const snapshot = await this.view(now);
    const next = this.expectTransition(snapshot.period, bounds.from, bounds.until, 2_000_000n);
    const datum = this.continueDatum(decodeWalletDatum(wallet.output.plutusData ?? ""), next);
    const change = wallet.output.amount.map((asset) =>
      asset.unit === "lovelace"
        ? { unit: "lovelace", quantity: (BigInt(asset.quantity) - 2_000_000n).toString() }
        : asset,
    );
    return builder.build(
      [
        walletSpendParts({
          script: this.scripts.wallet,
          walletUtxo: wallet,
          settingsUtxo: settings,
          datum,
          payoutAddress: listed,
          payoutAmount: [{ unit: "lovelace", quantity: "1000000" }],
          changeAmount: change,
          signers,
          spenderScripts: [this.scripts.period, this.scripts.allow, this.scripts.fee, this.scripts.pauseGate],
          validFrom: bounds.from,
          validUntil: bounds.until,
        }),
        referenceInput({ utxo: pause }),
        output({ address: stranger, value: { lovelace: 1_000_000n } }),
      ],
      { payer: this.requirePayer() },
    );
  }

  private async spendWithFee(recipient: string, lovelace: bigint, signers: string[], fee: bigint): Promise<BuiltTx> {
    const wallet = await this.walletUtxo();
    const settings = await this.settingsUtxo();
    const pause = await this.pauseUtxo();
    const builder = this.builder();
    const now = await chainTime(this.provider);
    const bounds = this.validity(builder, now);
    const snapshot = await this.view(now);
    const next = this.expectTransition(snapshot.period, bounds.from, bounds.until, lovelace);
    const datum = this.continueDatum(decodeWalletDatum(wallet.output.plutusData ?? ""), next);
    const change = wallet.output.amount.map((asset) =>
      asset.unit === "lovelace"
        ? { unit: "lovelace", quantity: (BigInt(asset.quantity) - lovelace).toString() }
        : asset,
    );
    return builder.build(
      [
        walletSpendParts({
          script: this.scripts.wallet,
          walletUtxo: wallet,
          settingsUtxo: settings,
          datum,
          payoutAddress: recipient,
          payoutAmount: [{ unit: "lovelace", quantity: lovelace.toString() }],
          changeAmount: change,
          signers,
          spenderScripts: [this.scripts.period, this.scripts.allow, this.scripts.fee, this.scripts.pauseGate],
          validFrom: bounds.from,
          validUntil: bounds.until,
        }),
        referenceInput({ utxo: pause }),
      ],
      { payer: this.requirePayer(), fee },
    );
  }

  private async applyBeforeDelay(): Promise<BuiltTx> {
    const utxo = await this.settingsUtxo();
    const view = decodeSettingsDatum(utxo.output.plutusData ?? "");
    if (view.next === null || view.nextApply === null) {
      throw new PrerequisiteMissing("There is no pending officer change to apply early. Propose one first.");
    }
    const pointer = await this.pointerUtxo();
    const tooSoon = Math.max(0, view.nextApply - this.deployment.officerDelayMs);
    const datum: SettingsDatum = {
      current: reencode(view.next),
      next: null,
      nextApply: null,
    };
    return this.builder().build(
      [
        ...officerGuards(await this.actingOfficers()),
        authorizationParts(this.scripts.admin, authorizerFor(this.scripts)),
        referenceInput({ utxo: pointer, label: "pointer" }),
        spend.plutus({
          utxo,
          script: this.scripts.settings,
          redeemer: { data: (tx) => applyRedeemer(tx.output(SETTINGS_LABEL)) },
        }),
        output({
          label: SETTINGS_LABEL,
          address: utxo.output.address,
          value: utxo.output.amount,
          datum: { type: "inline", data: settingsDatumToData(datum) },
        }),
        validity({ from: tooSoon }),
      ],
      { payer: this.requirePayer() },
    );
  }

  private async junkDeposit(): Promise<BuiltTx> {
    const wallet = await this.walletUtxo();
    const decoded = decodeWalletDatum(wallet.output.plutusData ?? "");
    const datum = this.continueDatum(decoded, null);
    const { changeAddress } = await this.builder().readPayer(this.requirePayer());
    const native = ForgeScript.withOneSignature(changeAddress);
    const policyId = resolveScriptHash(native);
    const name = "6a756e6b";
    return this.builder().build(
      [
        mint.native({ script: native, assets: { [name]: 1n } }),
        walletDepositParts({
          script: this.scripts.wallet,
          walletUtxo: wallet,
          datum,
          deposit: [
            { unit: "lovelace", quantity: "2000000" },
            { unit: policyId + name, quantity: "1" },
          ],
          depositorScripts: [this.scripts.deposit],
        }),
      ],
      { payer: this.requirePayer() },
    );
  }

  private async spendInPastPeriod(recipient: string, signers: string[]): Promise<BuiltTx> {
    const snapshot = await this.view();
    const end = snapshot.period.period > 0 ? snapshot.period.period : (Math.floor(snapshot.asOf / this.deployment.periodIntervalMs) + 1) * this.deployment.periodIntervalMs;
    const from = end - this.deployment.periodIntervalMs * 2;
    const until = from + 60_000;
    return this.spend(recipient, 1_000_000n, signers, snapshot.period, { period: end - this.deployment.periodIntervalMs, accSpend: 1_000_000n }, { from, until });
  }

  private async spendWithLyingState(recipient: string, signers: string[]): Promise<BuiltTx> {
    const snapshot = await this.view();
    return this.spend(
      recipient,
      1_000_000n,
      signers,
      snapshot.period,
      { period: snapshot.period.period, accSpend: 0n },
    );
  }

  private async spendWithStrandedOutput(recipient: string, signers: string[]): Promise<BuiltTx> {
    const wallet = await this.walletUtxo();
    const settings = await this.settingsUtxo();
    const pause = await this.pauseUtxo();
    const builder = this.builder();
    const now = await chainTime(this.provider);
    const bounds = this.validity(builder, now);
    const snapshot = await this.view(now);
    const next = this.expectTransition(snapshot.period, bounds.from, bounds.until, 2_000_000n);
    const datum = this.continueDatum(decodeWalletDatum(wallet.output.plutusData ?? ""), next);
    const change = wallet.output.amount.map((asset) =>
      asset.unit === "lovelace"
        ? { unit: "lovelace", quantity: (BigInt(asset.quantity) - 4_000_000n).toString() }
        : asset,
    );
    return builder.build(
      [
        walletSpendParts({
          script: this.scripts.wallet,
          walletUtxo: wallet,
          settingsUtxo: settings,
          datum,
          payoutAddress: recipient,
          payoutAmount: [{ unit: "lovelace", quantity: "2000000" }],
          changeAmount: change,
          signers,
          spenderScripts: [this.scripts.period, this.scripts.allow, this.scripts.fee, this.scripts.pauseGate],
          validFrom: bounds.from,
          validUntil: bounds.until,
        }),
        referenceInput({ utxo: pause }),
        output({
          address: wallet.output.address,
          value: { lovelace: 2_000_000n },
        }),
      ],
      { payer: this.requirePayer() },
    );
  }

  private async spendAcrossBoundary(recipient: string, signers: string[]): Promise<BuiltTx> {
    const snapshot = await this.view();
    const now = snapshot.asOf;
    const end = (Math.floor(now / this.deployment.periodIntervalMs) + 1) * this.deployment.periodIntervalMs;
    return this.spend(
      recipient,
      1_000_000n,
      signers,
      snapshot.period,
      { period: end + this.deployment.periodIntervalMs, accSpend: 1_000_000n },
      { from: end - 30_000, until: end + 30_000 },
    );
  }
}

export function paymentKeyHash(address: string): string {
  if (!/^addr(_test)?1[0-9a-z]+$/.test(address)) {
    throw new Error("That is not a bech32 Cardano address.");
  }
  let decoded: ReturnType<typeof deserializeAddress>;
  try {
    decoded = deserializeAddress(address);
  } catch (err) {
    throw new Error(err instanceof Error ? err.message : "That address could not be decoded.");
  }
  if (!decoded.pubKeyHash) throw new Error("That address has no payment key.");
  return decoded.pubKeyHash;
}

/** Pick `threshold` wallets whose key hashes are in the current officer set. */
export function selectSigners<T extends { hash: string }>(
  officers: string[],
  threshold: number,
  available: T[],
): T[] {
  const chosen: T[] = [];
  for (const hash of officers) {
    const hit = available.find((item) => item.hash === hash);
    if (hit && !chosen.some((item) => item.hash === hash)) chosen.push(hit);
    if (chosen.length >= threshold) return chosen;
  }
    throw new Error(`Awaiting ${threshold} approvals. Matched ${chosen.length}.`);
}

async function freshEnterpriseAddress(networkId: 0 | 1): Promise<string> {
  const brewed = MeshWallet.brew();
  const words = Array.isArray(brewed) ? brewed : String(brewed).split(" ");
  const wallet = new MeshWallet({ networkId, key: { type: "mnemonic", words } });
  await wallet.init();
  return wallet.getChangeAddress();
}

export const FEE_CAP = MAX_FEE_LOVELACE;
export const SPEND_CAP = MAX_SPEND_LOVELACE;
