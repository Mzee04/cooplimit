import {
  ForgeScript,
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
  walletCloseParts,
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
  ATTACKS,
  LANGUAGE_VERSION,
  MAX_FEE_LOVELACE,
  MAX_SPEND_LOVELACE,
  POINTER_TOKEN_NAME,
  WALLET_TOKEN_NAME,
  type AttackId,
} from "./parameters.js";
import { evaluationText, reviewPay } from "./review.js";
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
};

export type AttackResult = {
  id: AttackId;
  refused: boolean;
  reason: string;
  detail: string;
};

const SETTINGS_LABEL = "settings";

function unitOf(policyId: string, tokenName: string): string {
  return policyId + tokenName;
}

function lovelaceOf(utxo: UTxO): bigint {
  const hit = utxo.output.amount.find((asset) => asset.unit === "lovelace");
  return BigInt(hit?.quantity ?? "0");
}

function findByUnit(utxos: UTxO[], unit: string): UTxO | undefined {
  return utxos.find((utxo) => utxo.output.amount.some((asset) => asset.unit === unit));
}

/**
 * Yaci Store's address query returns both `data_hash` and `inline_datum`, and
 * the hash does not match the datum Mesh hashes. The inline datum is the one
 * the script reads, so drop the hash and let the builder recompute it.
 */
function trustInlineDatum(utxo: UTxO): UTxO {
  if (!utxo.output.plutusData || !utxo.output.dataHash) return utxo;
  return { ...utxo, output: { ...utxo.output, dataHash: undefined } };
}

export async function chainTime(fetcher: IFetcher): Promise<number> {
  const block = await fetcher.get("blocks/latest");
  return Number(block.time) * 1000;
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

  async view(now = Date.now()): Promise<TreasuryView> {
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
    return {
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
      remainingLovelace: remainingSpend(period, now, this.deployment.periodIntervalMs, maxSpend),
      maxSpendLovelace: maxSpend,
      walletAddress: this.deployment.walletAddress,
      walletPolicyId: this.deployment.walletPolicyId,
      settingsPolicyId: this.deployment.settingsPolicyId,
      pausePolicyId: this.deployment.pausePolicyId,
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
    if (check) {
      reviewPay({
        paused: snapshot.paused,
        recipient,
        allowed: this.allowedAddresses(),
        signers: signers.length,
        threshold: snapshot.threshold,
        amount: lovelace,
        alreadySpent: snapshot.period.accSpend,
        maxSpend: snapshot.maxSpendLovelace,
      });
    }
    return this.spend(recipient, lovelace, signers, snapshot.period);
  }

  private async spend(
    recipient: string,
    lovelace: bigint,
    signers: string[],
    current: PeriodState,
    stateOverride?: PeriodState,
    validityOverride?: { from: number; until: number },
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
      this.expectTransition(current, bounds.from, bounds.until, spent);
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

  private expectTransition(current: PeriodState, from: number, until: number, spent: bigint): PeriodState {
    const step = transitionPeriod({
      current,
      validFrom: from,
      validUntil: until,
      spent,
      intervalMs: this.deployment.periodIntervalMs,
      maxSpend: BigInt(this.deployment.maxSpendLovelace),
    });
    if (!step.ok) throw new Error(step.reason);
    return step.next;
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

  async proposePause(paused: boolean): Promise<{ built: BuiltTx; applyAfter: number }> {
    return this.proposeSettings(await this.pauseUtxo(), this.scripts.pause, protocolSettingsData(paused), this.deployment.pauseDelayMs);
  }

  async applyPause(): Promise<BuiltTx> {
    return this.applySettings(await this.pauseUtxo(), this.scripts.pause);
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
        ...officerGuards(this.deployment.officers.slice(0, this.deployment.threshold)),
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

  private async applySettings(utxo: UTxO, script: DerivedScripts["settings"], validFrom?: number): Promise<BuiltTx> {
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
        ...officerGuards(this.deployment.officers.slice(0, this.deployment.threshold)),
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
        ...officerGuards(this.deployment.officers.slice(0, this.deployment.threshold)),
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
    const wallet = await this.walletUtxo();
    const pointer = await this.pointerUtxo();
    const settings = await this.settingsUtxo();
    return this.builder().build(
      [
        ...officerGuards(this.deployment.officers.slice(0, this.deployment.threshold)),
        walletCloseParts({
          script: this.scripts.wallet,
          walletTokenName: WALLET_TOKEN_NAME,
          walletUtxo: wallet,
          admin: this.scripts.admin,
          authorizer: authorizerFor(this.scripts),
          deregisterScripts: [
            this.scripts.period,
            this.scripts.allow,
            this.scripts.fee,
            this.scripts.pauseGate,
            this.scripts.deposit,
          ],
        }),
        referenceInput({ utxo: pointer, label: "pointer" }),
        referenceInput({ utxo: settings, label: "officers" }),
      ],
      { payer: this.requirePayer() },
    );
  }

  /**
   * Build one attack and return the validator's refusal. The transaction is
   * not submitted when evaluation fails, and it is not submitted when it
   * unexpectedly succeeds either.
   */
  async attack(id: AttackId): Promise<AttackResult> {
    const title = ATTACKS.find((attack) => attack.id === id)?.title ?? id;
    try {
      await this.buildAttack(id);
      return {
        id,
        refused: false,
        reason: `${title} was not refused. The transaction built.`,
        detail: "evaluation accepted the transaction",
      };
    } catch (err) {
      return { id, refused: true, reason: title, detail: evaluationText(err) };
    }
  }

  private async buildAttack(id: AttackId): Promise<BuiltTx> {
    const snapshot = await this.view();
    const supplier = this.deployment.suppliers[0] ?? this.deployment.officerAddresses[0];
    const stranger = this.strangerAddress();
    switch (id) {
      case "attack_over_cap":
        return this.pay(supplier, snapshot.remainingLovelace + 1n, this.twoSigners(), false);
      case "attack_unlisted_address":
        return this.pay(stranger, 1_000_000n, this.twoSigners(), false);
      case "attack_single_signature":
        return this.pay(supplier, 1_000_000n, this.deployment.officers.slice(0, 1), false);
      case "attack_inflated_fee":
        return this.spendWithFee(supplier, 1_000_000n, this.twoSigners(), BigInt(this.deployment.maxFeeLovelace) + 1_000_000n);
      case "attack_pay_while_paused":
        if (!snapshot.paused) {
          throw new Error(
            "The brake is off. Pause, wait out the delay, apply, then run this attack so the pause gate is the script that refuses.",
          );
        }
        return this.pay(supplier, 1_000_000n, this.twoSigners(), false);
      case "attack_apply_officers_before_delay":
        return this.applyBeforeDelay();
      case "attack_junk_token_deposit":
        return this.junkDeposit();
      case "attack_replay_past_period":
        return this.spendInPastPeriod(supplier);
      case "attack_double_spend_period":
        return this.spendWithLyingState(supplier);
      case "attack_duplicate_allow_list":
        return this.pay(stranger, 1_000_000n, this.twoSigners(), false);
      case "attack_nftless_wallet_output":
        return this.spendWithStrandedOutput(supplier);
      case "attack_period_boundary_cross":
        return this.spendAcrossBoundary(supplier);
      default:
        throw new Error(`Unknown attack ${id satisfies never}`);
    }
  }

  private twoSigners(): string[] {
    return this.deployment.officers.slice(0, this.deployment.threshold);
  }

  private strangerAddress(): string {
    const known = new Set(this.allowedAddresses());
    const candidate = this.deployment.officerAddresses[0]?.replace(/.$/, "q") ?? "";
    if (candidate && !known.has(candidate)) return candidate;
    return "addr_test1vz0pm3a4wan943yt3kjtzykt9wuk77eej3ph2y9s9q9qvsd8s7zzz";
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
      throw new Error("There is no pending officer change to apply early. Propose one first.");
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
        ...officerGuards(this.deployment.officers.slice(0, this.deployment.threshold)),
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

  private async spendInPastPeriod(recipient: string): Promise<BuiltTx> {
    const snapshot = await this.view();
    const end = snapshot.period.period > 0 ? snapshot.period.period : (Math.floor(Date.now() / this.deployment.periodIntervalMs) + 1) * this.deployment.periodIntervalMs;
    const from = end - this.deployment.periodIntervalMs * 2;
    const until = from + 60_000;
    return this.spend(recipient, 1_000_000n, this.twoSigners(), snapshot.period, { period: end - this.deployment.periodIntervalMs, accSpend: 1_000_000n }, { from, until });
  }

  private async spendWithLyingState(recipient: string): Promise<BuiltTx> {
    const snapshot = await this.view();
    return this.spend(
      recipient,
      1_000_000n,
      this.twoSigners(),
      snapshot.period,
      { period: snapshot.period.period, accSpend: 0n },
    );
  }

  private async spendWithStrandedOutput(recipient: string): Promise<BuiltTx> {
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
          signers: this.twoSigners(),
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

  private async spendAcrossBoundary(recipient: string): Promise<BuiltTx> {
    const snapshot = await this.view();
    const now = await chainTime(this.provider);
    const end = (Math.floor(now / this.deployment.periodIntervalMs) + 1) * this.deployment.periodIntervalMs;
    return this.spend(
      recipient,
      1_000_000n,
      this.twoSigners(),
      snapshot.period,
      { period: end + this.deployment.periodIntervalMs, accSpend: 1_000_000n },
      { from: end - 30_000, until: end + 30_000 },
    );
  }
}

export function paymentKeyHash(address: string): string {
  const { pubKeyHash } = deserializeAddress(address);
  if (!pubKeyHash) throw new Error("That address has no payment key.");
  return pubKeyHash;
}

export const FEE_CAP = MAX_FEE_LOVELACE;
export const SPEND_CAP = MAX_SPEND_LOVELACE;
