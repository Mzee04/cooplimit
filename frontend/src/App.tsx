import { useEffect, useMemo, useRef, useState } from "react";
import { BlockfrostProvider, deserializeAddress, KoiosProvider, MeshWallet } from "@meshsdk/core";
import {
  ATTACKS,
  CoopLimit,
  PLACEHOLDER,
  attackHeadline,
  isDeployed,
  previewChecks,
  scriptDrift,
  secondsUntilReset,
  selectSigners,
  type AttackId,
  type AttackResult,
  type CoopDeployment,
  type TreasuryView,
} from "cooplimit-off-chain";

import {
  activityTimeline,
  attackCards,
  clockLabel,
  defenseCounts,
  shortHash,
  tada,
  type EvidenceFile,
} from "./present";

type Tab = "overview" | "payments" | "defense" | "governance";

type Cip30 = {
  signTx: (tx: string, partial?: boolean) => Promise<string>;
  getNetworkId: () => Promise<number>;
  getUsedAddresses?: () => Promise<string[]>;
  getChangeAddress?: () => Promise<string>;
};

type WalletChoice = { name: string; enable: () => Promise<Cip30> };

const SCAN = "https://preprod.cardanoscan.io";

function explorerAddress(address: string): string {
  return `${SCAN}/address/${address}`;
}

function explorerTx(hash: string): string {
  return `${SCAN}/transaction/${hash}`;
}

function explorerPolicy(policyId: string): string {
  return `${SCAN}/tokenPolicy/${policyId}`;
}

function wordsOf(value: string): string[] {
  return value.trim().split(/\s+/).filter(Boolean);
}

function installedWallets(): WalletChoice[] {
  const cardano = (window as unknown as { cardano?: Record<string, { enable?: () => Promise<Cip30> }> }).cardano;
  if (!cardano) return [];
  return Object.entries(cardano)
    .filter((entry): entry is [string, { enable: () => Promise<Cip30> }] => typeof entry[1]?.enable === "function")
    .map(([name, wallet]) => ({ name, enable: () => wallet.enable() }));
}

function Logo() {
  return (
    <svg className="logo" viewBox="0 0 32 32" aria-hidden="true">
      <path d="M16 2.5 28 7.2V16c0 7.2-5.2 12.2-12 14.2C9.2 28.2 4 23.2 4 16V7.2L16 2.5Z" fill="#1F4D32" />
      <path d="M16 8.2 22.2 11v4.6c0 3.4-2.6 6-6.2 7-3.6-1-6.2-3.6-6.2-7V11L16 8.2Z" fill="#EFE6D4" />
    </svg>
  );
}

export function App() {
  const [deployment, setDeployment] = useState<CoopDeployment>(PLACEHOLDER);
  const deployed = isDeployed(deployment);
  const [tab, setTab] = useState<Tab>("overview");
  const [blockfrost, setBlockfrost] = useState(import.meta.env.VITE_BLOCKFROST_PROJECT_ID ?? "");
  const [koios, setKoios] = useState(import.meta.env.VITE_KOIOS_TOKEN ?? "");
  const [mnemonics, setMnemonics] = useState("");
  const [view, setView] = useState<TreasuryView | null>(null);
  const [status, setStatus] = useState("Loading the deployment record…");
  const [loadError, setLoadError] = useState("");
  const [busy, setBusy] = useState(false);
  const [attacks, setAttacks] = useState<AttackResult[]>([]);
  const [payTo, setPayTo] = useState("");
  const [customPay, setCustomPay] = useState(false);
  const [payAda, setPayAda] = useState("10");
  const [cip30, setCip30] = useState<Cip30 | null>(null);
  const [cip30Hashes, setCip30Hashes] = useState<string[]>([]);
  const [walletName, setWalletName] = useState("");
  const [wallets, setWallets] = useState<WalletChoice[]>([]);
  const [developerMode, setDeveloperMode] = useState(false);
  const [evidence, setEvidence] = useState<EvidenceFile | null>(null);
  const [updatedAt, setUpdatedAt] = useState<number | null>(null);
  const [clock, setClock] = useState(() => Date.now());
  const [payment, setPayment] = useState<{ hash: string; phase: "submitted" | "confirmed" } | null>(null);
  const [copied, setCopied] = useState("");
  const paymentRef = useRef(payment);
  paymentRef.current = payment;

  const provider = useMemo(() => {
    if (blockfrost.trim()) return new BlockfrostProvider(blockfrost.trim());
    const koiosProvider = koios.trim() ? new KoiosProvider("preprod", koios.trim()) : new KoiosProvider("preprod");
    (koiosProvider as unknown as { _axiosInstance: { defaults: { baseURL: string } } })._axiosInstance.defaults.baseURL =
      `${window.location.origin}/koios`;
    return koiosProvider;
  }, [blockfrost, koios]);

  function openCoop(payer?: MeshWallet): CoopLimit {
    if (!deployed) throw new Error("This build has not been deployed to preprod yet.");
    return new CoopLimit({ provider, network: "preprod", deployment, payer });
  }

  async function withCoop<T>(run: (coop: CoopLimit, wallets: MeshWallet[]) => Promise<T>): Promise<T> {
    const lists = mnemonics.split("\n").map(wordsOf).filter((words) => words.length > 0);
    const mesh: MeshWallet[] = [];
    for (const words of lists) {
      const wallet = new MeshWallet({
        networkId: 0,
        fetcher: provider,
        submitter: provider,
        key: { type: "mnemonic", words },
      });
      await wallet.init();
      mesh.push(wallet);
    }
    return run(openCoop(mesh[0]), mesh);
  }

  async function load() {
    setBusy(true);
    setLoadError("");
    setStatus("Reading the treasury from public Koios…");
    try {
      const next = await openCoop().view();
      setView(next);
      setUpdatedAt(Date.now());
      setPayTo((current) => current || next.suppliers[0] || "");
      setStatus("Treasury loaded from preprod. No wallet is required to read it.");
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setLoadError(message);
      setStatus(message);
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    let cancelled = false;
    fetch("/preprod.json")
      .then((response) => (response.ok ? response.json() : Promise.reject(new Error("The deployment record did not load."))))
      .then((json: CoopDeployment) => {
        if (cancelled) return;
        setDeployment(json);
        if (!isDeployed(json)) setStatus("This build has not been deployed to preprod yet.");
      })
      .catch((err: unknown) => {
        if (!cancelled) setStatus(err instanceof Error ? err.message : String(err));
      });
    fetch("/evidence.json")
      .then((response) => (response.ok ? response.json() : null))
      .then((json: EvidenceFile | null) => {
        if (!cancelled && json) setEvidence(json);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!deployed) return;
    let cancelled = false;
    setStatus("Reading the treasury from public Koios…");
    openCoop()
      .view()
      .then((next) => {
        if (cancelled) return;
        setView(next);
        setUpdatedAt(Date.now());
        setPayTo((current) => current || next.suppliers[0] || "");
        setLoadError("");
        setStatus("Treasury loaded from preprod. No wallet is required to read it.");
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        const message = err instanceof Error ? err.message : String(err);
        setLoadError(message);
        setStatus(message);
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deployed, deployment.walletPolicyId, blockfrost, koios]);

  useEffect(() => {
    const tick = window.setInterval(() => setClock(Date.now()), 1000);
    return () => window.clearInterval(tick);
  }, []);

  useEffect(() => {
    const scan = window.setInterval(() => setWallets(installedWallets()), 2000);
    setWallets(installedWallets());
    return () => window.clearInterval(scan);
  }, []);

  useEffect(() => {
    if (!deployed) return;
    const refresh = window.setInterval(() => {
      openCoop()
        .view()
        .then((next) => {
          setView(next);
          setUpdatedAt(Date.now());
          setLoadError("");
        })
        .catch(() => undefined);
      const pending = paymentRef.current;
      if (pending?.phase === "submitted") {
        provider
          .fetchUTxOs(pending.hash)
          .then((utxos) => {
            if (utxos.length > 0) setPayment({ hash: pending.hash, phase: "confirmed" });
          })
          .catch(() => undefined);
      }
    }, 20_000);
    return () => window.clearInterval(refresh);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deployed, deployment.walletPolicyId, blockfrost, koios, provider]);

  async function keyHashesOf(api: Cip30): Promise<string[]> {
    const used = api.getUsedAddresses ? await api.getUsedAddresses() : [];
    const change = api.getChangeAddress ? [await api.getChangeAddress()] : [];
    const hashes: string[] = [];
    for (const address of [...used, ...change]) {
      try {
        const parsed = deserializeAddress(address);
        if (parsed.pubKeyHash) hashes.push(parsed.pubKeyHash);
      } catch {
        // Some wallets return an address shape this decoder skips.
      }
    }
    return [...new Set(hashes)];
  }

  async function connectWallet(name: string) {
    const choice = wallets.find((item) => item.name === name) ?? (wallets.length === 1 ? wallets[0] : undefined);
    if (!choice) {
      setStatus(wallets.length > 1 ? "Choose which wallet to connect." : "No CIP-30 wallet is installed. The read-only treasury still loads.");
      return;
    }
    setBusy(true);
    try {
      const api = await choice.enable();
      if ((await api.getNetworkId()) === 1) {
        setStatus("Mainnet wallets are refused.");
        return;
      }
      const hashes = await keyHashesOf(api);
      setCip30(api);
      setCip30Hashes(hashes);
      setWalletName(choice.name);
      const officers = view?.officers ?? deployment.officers;
      const matched = hashes.filter((hash) => officers.includes(hash)).length;
      setStatus(matched > 0 ? `${choice.name} matches ${matched} current officer key${matched === 1 ? "" : "s"}.` : `${choice.name} is connected. Its key is not a current officer.`);
    } catch (err) {
      setStatus(err instanceof Error ? err.message : "The wallet refused the connection.");
    } finally {
      setBusy(false);
    }
  }

  async function gatherWitnesses(officers: string[], threshold: number) {
    const available: { hash: string; wallet: MeshWallet | Cip30 }[] = [];
    if (cip30) {
      for (const hash of cip30Hashes) {
        if (officers.includes(hash)) available.push({ hash, wallet: cip30 });
      }
    }
    if (developerMode) {
      const lists = mnemonics.split("\n").map(wordsOf).filter((words) => words.length > 0);
      for (const words of lists) {
        const wallet = new MeshWallet({
          networkId: 0,
          fetcher: provider,
          submitter: provider,
          key: { type: "mnemonic", words },
        });
        await wallet.init();
        const { pubKeyHash } = deserializeAddress(await wallet.getChangeAddress());
        if (pubKeyHash) available.push({ hash: pubKeyHash, wallet });
      }
    }
    const chosen = selectSigners(officers, threshold, available);
    const mesh = chosen.map((item) => item.wallet).filter((wallet): wallet is MeshWallet => wallet instanceof MeshWallet);
    return { hashes: chosen.map((item) => item.hash), signers: chosen.map((item) => item.wallet), payer: mesh[0] };
  }

  async function submitPay() {
    setBusy(true);
    try {
      if (!/^\d+$/.test(payAda)) throw new Error("Enter a whole number of tADA.");
      const viewNow = await openCoop().view();
      const witnesses = await gatherWitnesses(viewNow.officers, viewNow.threshold);
      if (!witnesses.payer) throw new Error("Awaiting a fee-paying officer wallet. Turn on developer mode to supply one.");
      const built = await openCoop(witnesses.payer).pay(payTo, BigInt(payAda) * 1_000_000n, witnesses.hashes);
      await built.sign({ signers: witnesses.signers });
      await built.submit();
      setPayment({ hash: built.txHash, phase: "submitted" });
      setStatus(`Submitted ${built.txHash}. Confirmation is separate and appears when the indexer shows the transaction.`);
      await load();
    } catch (err) {
      setStatus(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function runAttack(id: AttackId) {
    setBusy(true);
    try {
      const result = await withCoop((coop) => coop.attack(id));
      setAttacks((current) => [result, ...current.filter((item) => item.id !== id)]);
      setStatus(`${attackHeadline(result)}. ${result.detail}`);
    } catch (err) {
      setStatus(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function pause(next: boolean) {
    setBusy(true);
    try {
      const viewNow = await openCoop().view();
      const witnesses = await gatherWitnesses(viewNow.officers, viewNow.threshold);
      if (!witnesses.payer) throw new Error("Awaiting a fee-paying officer wallet. Turn on developer mode to supply one.");
      const proposal = await openCoop(witnesses.payer).proposePause(next, witnesses.hashes);
      await proposal.built.sign({ signers: witnesses.signers });
      await proposal.built.submit();
      setPayment({ hash: proposal.built.txHash, phase: "submitted" });
      setStatus(`Pause proposal submitted. It can be applied after ${new Date(proposal.applyAfter).toLocaleString()}.`);
    } catch (err) {
      setStatus(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function applyPause() {
    setBusy(true);
    try {
      const viewNow = await openCoop().view();
      const witnesses = await gatherWitnesses(viewNow.officers, viewNow.threshold);
      if (!witnesses.payer) throw new Error("Awaiting a fee-paying officer wallet. Turn on developer mode to supply one.");
      const built = await openCoop(witnesses.payer).applyPause(witnesses.hashes);
      await built.sign({ signers: witnesses.signers });
      await built.submit();
      setPayment({ hash: built.txHash, phase: "submitted" });
      setStatus(`Pause change submitted ${built.txHash}. It is confirmed when the treasury state reloads.`);
      await load();
    } catch (err) {
      setStatus(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function copyHash(hash: string) {
    try {
      await navigator.clipboard.writeText(hash);
      setCopied(hash);
    } catch {
      setStatus("The browser did not allow copying that hash.");
    }
  }

  const officers = view?.officers ?? [];
  const threshold = view?.threshold ?? deployment.threshold;
  const officerCount = officers.length || deployment.officers.length;
  const suppliers = view?.suppliers ?? deployment.suppliers;
  const used = view ? view.maxSpendLovelace - view.remainingLovelace : 0n;
  const width = view && view.maxSpendLovelace > 0n ? Number((used * 100n) / view.maxSpendLovelace) : 0;
  const chainNow = view ? view.asOf + (updatedAt ? clock - updatedAt : 0) : 0;
  const resetSeconds = view ? secondsUntilReset(chainNow, deployment.periodIntervalMs) : 0;
  const ageSeconds = updatedAt ? Math.max(0, Math.round((clock - updatedAt) / 1000)) : null;
  const stale = ageSeconds !== null && ageSeconds > 45;
  const cards = attackCards(evidence);
  const counts = defenseCounts(cards);
  const timeline = activityTimeline(evidence);
  const drift = view
    ? scriptDrift([...view.spenderHashes, ...view.depositorHashes], {
        "period limit": deployment.periodHash,
        "allow-list": deployment.allowListHash,
        "fee cap": deployment.feeCapHash,
        "pause gate": deployment.pauseGateHash,
        "deposit list": deployment.depositAllowHash,
      })
    : [];
  const matchedOfficers = cip30Hashes.filter((hash) => officers.includes(hash));
  const knownSuppliers = new Set(suppliers);
  const amount = /^\d+$/.test(payAda) ? BigInt(payAda) * 1_000_000n : null;
  const projected = view && amount !== null ? view.balanceLovelace - amount : null;
  const applyAfter = view?.pauseApplyAfter ?? null;
  const applyReady = applyAfter !== null && chainNow >= applyAfter;
  const pausePending = view?.pendingPause === true;
  const resumePending = view?.pendingPause === false;

  return (
    <div className="page">
      <header className="topbar">
        <a className="brand" href="#overview" onClick={() => setTab("overview")}>
          <Logo />
          <span>CoopLimit</span>
        </a>
        <span className="pill">Cardano preprod</span>
        <p className="freshness">
          {ageSeconds === null ? "Waiting for chain data" : stale ? `Stale · updated ${ageSeconds}s ago` : `Updated ${ageSeconds}s ago`}
        </p>
        <div className="wallet-chooser">
          {wallets.length > 1 && (
            <label className="inline">
              Wallet
              <select value={walletName} onChange={(event) => setWalletName(event.target.value)} aria-label="Choose a CIP-30 wallet">
                <option value="">Choose a wallet</option>
                {wallets.map((item) => (
                  <option key={item.name} value={item.name}>{item.name}</option>
                ))}
              </select>
            </label>
          )}
          <button type="button" className="btn btn-secondary" onClick={() => connectWallet(walletName)} disabled={busy}>
            {cip30 ? `Connected · ${walletName || "wallet"}` : wallets.length > 1 ? "Connect chosen wallet" : "Connect wallet"}
          </button>
        </div>
      </header>

      <p className="status" role="status">{status}</p>
      {loadError && <p className="banner" role="alert">{loadError}</p>}
      {drift.length > 0 && (
        <p className="banner" role="alert">
          The live wallet datum does not match the published deployment. A spender script may have been replaced: {drift.join("; ")}
        </p>
      )}

      <section className="hero" id="overview">
        <div className="hero-copy">
          <h1>Shared money. Shared control.</h1>
          <p>A cooperative treasury on Cardano preprod. Routine payouts need the current officers, an approved supplier, room under the period cap, and an open treasury.</p>
          <button type="button" className="btn btn-primary" onClick={() => setTab("defense")}>Try to Break It</button>
        </div>
        <div className="metrics">
          <article>
            <span>Treasury balance</span>
            <strong className="hero-balance">{view ? tada(view.balanceLovelace) : "—"}</strong>
          </article>
          <article>
            <span>Treasury status</span>
            <strong>{view ? (view.paused ? "Paused" : "Open") : "Loading"}</strong>
          </article>
          <article>
            <span>Approval threshold</span>
            <strong>{threshold || "—"} of {officerCount || "—"}</strong>
          </article>
          <article>
            <span>Spending allowance</span>
            <strong>{view ? `${tada(view.remainingLovelace)} remaining` : "—"}</strong>
            <em className="num">{view ? clockLabel(resetSeconds) : "--:--"}</em>
            <div className="bar" aria-label="Period spend">
              <div style={{ width: `${Math.min(width, 100)}%` }} />
            </div>
          </article>
        </div>
      </section>

      <nav className="tabs" aria-label="Sections">
        {(
          [
            ["overview", "Overview"],
            ["payments", "Payments"],
            ["defense", "Defense Lab"],
            ["governance", "Governance"],
          ] as [Tab, string][]
        ).map(([id, label]) => (
          <button key={id} type="button" className={tab === id ? "tab on" : "tab"} aria-current={tab === id ? "page" : undefined} onClick={() => setTab(id)}>
            {label}
          </button>
        ))}
      </nav>

      {tab === "overview" && (
        <section className="panel">
          <div className="summary">
            <h2>Treasury defense evidence</h2>
            <p>
              {counts.validator} validator refusals · {counts.application} application refusal · {counts.inconclusive} inconclusive evaluations.
              These are recorded evaluations, not submitted attack transactions.
            </p>
            <button type="button" className="btn btn-secondary" onClick={() => setTab("defense")}>Open Defense Lab</button>
          </div>
          <h2>Recorded treasury activity</h2>
          <Timeline items={timeline} copied={copied} onCopy={copyHash} />
          <details className="fold">
            <summary>How officer control is limited</summary>
            <p>
              Two current officers can replace a stateless spender script, including the fee cap and the pause gate, in one transaction. Those rules are not fixed forever. The same officers cannot close the wallet or burn the officer-settings token, because that would skip the spend rules.
            </p>
          </details>
          <details className="fold">
            <summary>Technical evidence</summary>
            <Identity deployment={deployment} />
            <ul className="links">
              {deployment.pointerAddress && <li><a href={explorerAddress(deployment.pointerAddress)}>Pointer address</a> · <a href={explorerPolicy(deployment.pointerPolicyId)}>{shortHash(deployment.pointerPolicyId)}</a></li>}
              {deployment.settingsAddress && <li><a href={explorerAddress(deployment.settingsAddress)}>Officer settings address</a> · <a href={explorerPolicy(deployment.settingsPolicyId)}>{shortHash(deployment.settingsPolicyId)}</a></li>}
              {deployment.pauseAddress && <li><a href={explorerAddress(deployment.pauseAddress)}>Pause settings address</a> · <a href={explorerPolicy(deployment.pausePolicyId)}>{shortHash(deployment.pausePolicyId)}</a></li>}
              {(deployment.txHashes ?? []).map((hash, index) => (
                <li key={hash}>
                  <a href={explorerTx(hash)}>Deploy transaction {index + 1}</a>
                  <span className="num"> {shortHash(hash)}</span>
                  <button type="button" className="btn btn-secondary tiny" onClick={() => copyHash(hash)} aria-label={`Copy deploy transaction ${index + 1} hash`}>Copy</button>
                </li>
              ))}
            </ul>
          </details>
        </section>
      )}

      {tab === "payments" && (
        <section className="panel">
          <h2>Payment preview</h2>
          <p>This checklist is read-only. It does not count a signature or a network fee that has not been produced yet.</p>
          <label>
            Approved supplier
            <select
              value={customPay ? "__custom" : payTo}
              onChange={(event) => {
                if (event.target.value === "__custom") {
                  setCustomPay(true);
                  setPayTo("");
                } else {
                  setCustomPay(false);
                  setPayTo(event.target.value);
                }
              }}
            >
              {suppliers.map((address, index) => (
                <option key={address} value={address}>Supplier {index + 1} · {shortHash(address)}</option>
              ))}
              <option value="__custom">Custom address</option>
            </select>
          </label>
          {customPay && (
            <label>
              Custom recipient
              <input value={payTo} onChange={(event) => setPayTo(event.target.value)} aria-label="Custom recipient address" />
            </label>
          )}
          <label>
            Amount
            <span className="amount">
              <input value={payAda} onChange={(event) => setPayAda(event.target.value)} inputMode="numeric" aria-label="Amount in tADA" />
              <span>tADA</span>
            </span>
          </label>
          <p className="num">Balance after this payment: {projected === null ? "—" : tada(projected)}</p>
          {view && (
            <ul className="checks">
              {previewChecks({
                paused: view.paused,
                recipient: payTo,
                allowed: [...view.suppliers, ...deployment.officerAddresses],
                witnesses: matchedOfficers,
                witnessesKnown: cip30 !== null,
                officers: view.officers,
                threshold: view.threshold,
                amount: amount ?? 0n,
                period: view.period,
                nowMs: view.asOf,
                intervalMs: deployment.periodIntervalMs,
                maxSpend: view.maxSpendLovelace,
                fee: null,
                maxFee: BigInt(deployment.maxFeeLovelace || "0"),
              }).map((check) => (
                <li key={check.id}>
                  <Mark state={check.state} /> {checkLabel(check.id)}: {check.id === "threshold" ? `${matchedOfficers.length} of ${view.threshold}` : check.detail}
                </li>
              ))}
              <li>
                <Mark state={amount === null ? "PENDING" : amount > 0n && amount <= view.balanceLovelace ? "VERIFIED" : "FAILED"} />
                {" "}Sufficient treasury balance: {amount === null ? "Enter an amount." : amount <= view.balanceLovelace ? "The treasury can cover this amount." : "The treasury balance is lower than this amount."}
              </li>
            </ul>
          )}
          <h2>Officer action</h2>
          <p>Submitting is separate from this preview. It needs the current approval threshold. One connected wallet is one witness.</p>
          <button type="button" className="btn btn-primary" onClick={submitPay} disabled={busy || !knownSuppliers.has(payTo) && customPay && !payTo}>Submit payment</button>
          {payment && (
            <p>
              {payment.phase === "submitted" ? "Submitted, not confirmed" : "Confirmed"}:{" "}
              <a href={explorerTx(payment.hash)}>{shortHash(payment.hash)}</a>
            </p>
          )}
        </section>
      )}

      {tab === "defense" && (
        <section className="panel">
          <h2>Defense Lab</h2>
          <p>
            {counts.validator} validator refusals · {counts.application} application refusal · {counts.inconclusive} inconclusive evaluations.
            Recorded evaluations. The attack transactions were not submitted.
          </p>
          <div className="cards">
            {cards.map((card) => (
              <article key={card.key} className="attack-card">
                <header>
                  <h3>{card.name}</h3>
                  <span className={`badge badge-${badgeTone(card.badge)}`}>{card.badge}</span>
                </header>
                <p>{card.guard}{card.mode === "evaluate-on-chain" ? " · evaluated on chain" : ""}</p>
                <details>
                  <summary>View technical evidence</summary>
                  <p className="raw">{card.raw || card.detail}</p>
                  <p className="caption">Internal test id: {card.testId}</p>
                </details>
              </article>
            ))}
          </div>
          <details className="fold">
            <summary>Evaluate again in developer mode</summary>
            <p>These buttons build an attack and do not submit it. They need developer-mode keys.</p>
            <div className="attacks">
              {ATTACKS.map((attack) => {
                const result = attacks.find((item) => item.id === attack.id);
                return (
                  <button key={attack.id} type="button" className="btn btn-secondary attack" onClick={() => runAttack(attack.id)} disabled={busy || !developerMode}>
                    <strong>{attack.title}</strong>
                    {result && <em>{attackHeadline(result)} — {result.detail.slice(0, 180)}</em>}
                  </button>
                );
              })}
            </div>
          </details>
        </section>
      )}

      {tab === "governance" && (
        <section className="panel">
          <h2>Officers</h2>
          <p>Approval threshold: {threshold || "—"} of {officerCount || "—"} current officers.</p>
          <div className="officer-grid">
            {(officers.length > 0 ? officers : deployment.officers).map((hash, index) => {
              const address = deployment.officers[index] === hash ? deployment.officerAddresses[index] : deployment.officerAddresses[deployment.officers.indexOf(hash)];
              return (
                <article key={hash} className="officer-card">
                  <span>Officer {index + 1}</span>
                  <strong title={hash}>{shortHash(hash)}</strong>
                  {address && <a href={explorerAddress(address)}>{shortHash(address)}</a>}
                </article>
              );
            })}
          </div>
          <h2>Approved suppliers</h2>
          <ul className="links">
            {suppliers.map((address, index) => (
              <li key={address}><a href={explorerAddress(address)}>Supplier {index + 1} · {shortHash(address)}</a></li>
            ))}
            {suppliers.length === 0 && <li>No supplier addresses in this record.</li>}
          </ul>
          <details className="fold">
            <summary>Administrative limitations</summary>
            <p>
              Two officers can replace a stateless spender script, including the fee cap and the pause gate. They cannot close the wallet or burn the settings token. Supplier changes apply in the same transaction because the allow-list is a script parameter. A new officer address is payable only after <code>set-suppliers</code>.
            </p>
          </details>
          <h2>Emergency Pause</h2>
          <ol className="steps">
            <li className={pausePending || view?.paused ? "done" : ""}>
              <strong>1. Propose pause</strong>
              <span>{threshold} current officers approve a pause proposal.</span>
              <button type="button" className="btn btn-danger" onClick={() => pause(true)} disabled={busy || view?.paused === true || pausePending}>Propose pause</button>
            </li>
            <li className={pausePending && applyReady ? "done" : ""}>
              <strong>2. Wait for activation</strong>
              <span>
                {applyAfter && pausePending
                  ? `Apply-after ${new Date(applyAfter).toLocaleString()}. ${applyReady ? "The wait has elapsed." : `${clockLabel(Math.ceil((applyAfter - chainNow) / 1000))} remaining.`}`
                  : "The chain sets an apply-after time when a proposal is pending."}
              </span>
            </li>
            <li className={view?.paused ? "done" : ""}>
              <strong>3. Apply pause</strong>
              <span>Officers authorize the apply transaction. It is confirmed when the treasury reloads as paused.</span>
              <button type="button" className="btn btn-danger" onClick={applyPause} disabled={busy || !pausePending || !applyReady}>Apply pause</button>
            </li>
            <li className={view?.paused ? "done" : ""}>
              <strong>4. Treasury paused</strong>
              <span>{view?.paused ? "Normal payouts are blocked while the pause gate is active." : "The treasury is open. Payouts are not blocked by the pause gate."}</span>
            </li>
          </ol>
          <div className="row">
            <button type="button" className="btn btn-secondary" onClick={() => pause(false)} disabled={busy}>Propose resume</button>
            <button type="button" className="btn btn-secondary" onClick={applyPause} disabled={busy || !resumePending || !applyReady}>Apply resume</button>
          </div>
          {resumePending && applyAfter && (
            <p>Resume can be applied after {new Date(applyAfter).toLocaleString()}.</p>
          )}
        </section>
      )}

      <details className="fold developer-fold">
        <summary>Developer controls</summary>
        <label className="toggle">
          <input type="checkbox" checked={developerMode} onChange={(event) => setDeveloperMode(event.target.checked)} />
          Developer mode
        </label>
        {developerMode && (
          <div className="developer">
            <label>
              Blockfrost project id, optional and deprecated
              <input value={blockfrost} onChange={(event) => setBlockfrost(event.target.value)} placeholder="leave empty" autoComplete="off" />
            </label>
            <label>
              Koios token, optional
              <input value={koios} onChange={(event) => setKoios(event.target.value)} placeholder="leave empty" autoComplete="off" />
            </label>
            <label>
              Officer mnemonics, one per line. Not for mainnet.
              <textarea value={mnemonics} onChange={(event) => setMnemonics(event.target.value)} rows={3} autoComplete="off" />
            </label>
            <button type="button" className="btn btn-secondary" onClick={load} disabled={busy || !deployed}>Reload treasury</button>
          </div>
        )}
      </details>
    </div>
  );
}

function checkLabel(id: string): string {
  if (id === "supplier") return "Approved recipient";
  if (id === "period") return "Within period allowance";
  if (id === "unpaused") return "Treasury is open";
  if (id === "threshold") return "Officer approvals";
  if (id === "fee") return "Network fee";
  return id;
}

function Mark({ state }: { state: "VERIFIED" | "PENDING" | "FAILED" }) {
  const word = state === "VERIFIED" ? "Pass" : state === "FAILED" ? "Fail" : "Pending";
  return <span className={`mark mark-${state.toLowerCase()}`}>{word}</span>;
}

function badgeTone(badge: string): string {
  if (badge === "Validator refusal" || badge === "Unexpected acceptance") return "fail";
  if (badge === "Application refusal" || badge === "Prerequisite missing" || badge === "Transaction-size rejection" || badge === "Infrastructure error") return "warn";
  return "pending";
}

function Timeline({ items, copied, onCopy }: { items: { txHash: string; label: string; ada?: string }[]; copied: string; onCopy: (hash: string) => void }) {
  if (items.length === 0) return <p>No recorded activity in this file.</p>;
  return (
    <ol className="timeline">
      {items.map((item) => (
        <li key={item.txHash}>
          <strong>{item.label}{item.ada ? ` ${item.ada} tADA` : ""}</strong>
          <span className="num">{shortHash(item.txHash)}</span>
          <a href={explorerTx(item.txHash)}>View on preprod</a>
          <button type="button" className="btn btn-secondary tiny" onClick={() => onCopy(item.txHash)} aria-label={`Copy transaction hash ${shortHash(item.txHash)}`}>
            {copied === item.txHash ? "Copied" : "Copy"}
          </button>
        </li>
      ))}
    </ol>
  );
}

function Identity({ deployment }: { deployment: CoopDeployment }) {
  const rows: [string, string][] = [
    ["Wallet address", deployment.walletAddress],
    ["Wallet policy", deployment.walletPolicyId],
    ["Officer settings", deployment.settingsPolicyId],
    ["Pause settings", deployment.pausePolicyId],
    ["Pointer", deployment.pointerPolicyId],
    ["officers_auth", deployment.officersAuthHash],
    ["pause_gate", deployment.pauseGateHash],
  ];
  return (
    <dl className="ids">
      {rows.map(([label, value]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>{value ? <a href={value.startsWith("addr") ? explorerAddress(value) : explorerPolicy(value)} title={value}>{shortHash(value)}</a> : "Not deployed"}</dd>
        </div>
      ))}
    </dl>
  );
}
