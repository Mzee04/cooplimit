import { useEffect, useMemo, useState } from "react";
import { BlockfrostProvider, deserializeAddress, KoiosProvider, MeshWallet } from "@meshsdk/core";
import {
  ATTACKS,
  CoopLimit,
  PLACEHOLDER,
  attackHeadline,
  isDeployed,
  payChecks,
  periodEnd,
  selectSigners,
  type AttackId,
  type AttackResult,
  type CoopDeployment,
  type TreasuryView,
} from "cooplimit-off-chain";

type Tab = "ledger" | "pay" | "break" | "brake" | "officers";

const ada = (lovelace: bigint) => `${(Number(lovelace) / 1_000_000).toLocaleString(undefined, { maximumFractionDigits: 2 })} ADA`;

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

/** Public preprod transactions. Attacks are evaluated and not submitted, so they have no hash. */
const DEMO_DEPOSIT = "d204743bed8944243b4569478db80d16375c201a9549fab31db5fc27ec350a37";
const DEMO_PAYMENT = "b6a586da17377d546aa5c9081d2f2fbad2018c67a94eee08d28bd4d6ca16a2b1";

const RECORDED_ATTACKS: { id: AttackId; title: string; outcome: string }[] = [
  { id: "attack_over_cap", title: "Over the period cap", outcome: "Refused by the app guard before a transaction was built (500000001 lovelace asked, 500000000 left). On-chain check: Aiken test attack_over_cap." },
  { id: "attack_unlisted_address", title: "Unlisted address", outcome: "Refused on chain: allow_list script 813f7304…391c failed to evaluate (Reward[1])." },
  { id: "attack_single_signature", title: "Single signature", outcome: "Refused on chain: wallet script 7b95c2a1…dbd4a failed to evaluate (Spend[0])." },
];

function wordsOf(value: string): string[] {
  return value.trim().split(/\s+/).filter(Boolean);
}

export function App() {
  const [deployment, setDeployment] = useState<CoopDeployment>(PLACEHOLDER);
  const deployed = isDeployed(deployment);
  const [tab, setTab] = useState<Tab>("ledger");
  const [blockfrost, setBlockfrost] = useState(import.meta.env.VITE_BLOCKFROST_PROJECT_ID ?? "");
  const [koios, setKoios] = useState(import.meta.env.VITE_KOIOS_TOKEN ?? "");
  const [mnemonics, setMnemonics] = useState("");
  const [view, setView] = useState<TreasuryView | null>(null);
  const [status, setStatus] = useState("Loading the deployment record…");

  useEffect(() => {
    let cancelled = false;
    fetch("/preprod.json")
      .then((response) => (response.ok ? response.json() : Promise.reject(new Error("no deployment file"))))
      .then((json: CoopDeployment) => {
        if (cancelled) return;
        setDeployment(json);
        if (!isDeployed(json)) setStatus("This build has not been deployed to preprod yet.");
      })
      .catch(() => {
        if (!cancelled) setStatus("This build has not been deployed to preprod yet.");
      });
    return () => {
      cancelled = true;
    };
  }, []);
  const [busy, setBusy] = useState(false);
  const [attacks, setAttacks] = useState<AttackResult[]>([]);
  const [payTo, setPayTo] = useState(deployment.suppliers[0] ?? "");
  const [payAda, setPayAda] = useState("100");

  const [cip30, setCip30] = useState<{ signTx: (tx: string, partial?: boolean) => Promise<string>; getNetworkId: () => Promise<number> } | null>(null);
  const provider = useMemo(() => {
    if (blockfrost.trim()) return new BlockfrostProvider(blockfrost.trim());
    // Public Koios answers preflight but sends no Access-Control-Allow-Origin on the
    // real response, so a browser cannot call it from another origin. The host
    // forwards /koios/* to preprod.koios.rest (vercel.json, and the Vite proxy in dev).
    const koiosProvider = koios.trim() ? new KoiosProvider("preprod", koios.trim()) : new KoiosProvider("preprod");
    (koiosProvider as unknown as { _axiosInstance: { defaults: { baseURL: string } } })._axiosInstance.defaults.baseURL =
      `${window.location.origin}/koios`;
    return koiosProvider;
  }, [blockfrost, koios]);

  function openCoop(payer?: MeshWallet): CoopLimit {
    if (!deployed) throw new Error("deployments/preprod.json still has empty policy ids. Deploy with `just deploy-preprod`.");
    return new CoopLimit({ provider, network: "preprod", deployment, payer });
  }

  async function withCoop<T>(run: (coop: CoopLimit, wallets: MeshWallet[]) => Promise<T>): Promise<T> {
    const lists = mnemonics.split("\n").map(wordsOf).filter((words) => words.length > 0);
    const wallets: MeshWallet[] = [];
    for (const words of lists) {
      const wallet = new MeshWallet({
        networkId: 0,
        fetcher: provider,
        submitter: provider,
        key: { type: "mnemonic", words },
      });
      await wallet.init();
      wallets.push(wallet);
    }
    return run(openCoop(wallets[0]), wallets);
  }

  async function load() {
    setBusy(true);
    setStatus("Reading the treasury from public Koios…");
    try {
      const next = await openCoop().view();
      setView(next);
      setPayTo((current) => current || next.suppliers[0] || "");
      setStatus("Treasury loaded from preprod. No wallet is required to read it.");
    } catch (err) {
      setStatus(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    if (!deployed) return;
    let cancelled = false;
    setStatus("Reading the treasury from public Koios…");
    openCoop()
      .view()
      .then((next) => {
        if (cancelled) return;
        setView(next);
        setPayTo((current) => current || next.suppliers[0] || "");
        setStatus("Treasury loaded from preprod. No wallet is required to read it.");
      })
      .catch((err: unknown) => {
        if (!cancelled) setStatus(err instanceof Error ? err.message : String(err));
      });
    return () => {
      cancelled = true;
    };
    // Reload when the deployment record or the provider key changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deployed, deployment.walletPolicyId, blockfrost, koios]);

  async function submitPay() {
    setBusy(true);
    try {
      const hash = await withCoop(async (coop, wallets) => {
        if (!/^\d+$/.test(payAda)) throw new Error("Enter a whole number of ADA.");
        const viewNow = await coop.view();
        const available = [];
        for (const wallet of wallets) {
          const { pubKeyHash } = deserializeAddress(await wallet.getChangeAddress());
          if (pubKeyHash) available.push({ hash: pubKeyHash, wallet });
        }
        const chosen = selectSigners(viewNow.officers, viewNow.threshold, available);
        const built = await coop.pay(payTo, BigInt(payAda) * 1_000_000n, chosen.map((item) => item.hash));
        await built.sign({ signers: cip30 ? [...chosen.map((item) => item.wallet), cip30] : chosen.map((item) => item.wallet) });
        await built.submit();
        return built.txHash;
      });
      setStatus(`Submitted ${hash}. It is not confirmed until the indexer shows it in a block.`);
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
      await withCoop(async (coop, wallets) => {
        const proposal = await coop.proposePause(next);
        await proposal.built.sign({ signers: wallets.slice(0, deployment.threshold) });
        await proposal.built.submit();
        setStatus(`Proposed. Apply becomes valid at ${new Date(proposal.applyAfter).toLocaleString()}. Apply it from the same panel once that time has passed.`);
      });
    } catch (err) {
      setStatus(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function applyPause() {
    setBusy(true);
    try {
      const hash = await withCoop(async (coop, wallets) => {
        const built = await coop.applyPause();
        await built.sign({ signers: wallets.slice(0, deployment.threshold) });
        await built.submit();
        return built.txHash;
      });
      setStatus(`Pause change applied. ${hash}`);
      await load();
    } catch (err) {
      setStatus(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  const used = view ? view.maxSpendLovelace - view.remainingLovelace : 0n;
  const width = view && view.maxSpendLovelace > 0n ? Number((used * 100n) / view.maxSpendLovelace) : 0;
  const refused = attacks.filter((attack) => attack.refused).length;

  return (
    <div className="page">
      <header>
        <p className="eyebrow">Cooperative treasury · Cardano preprod</p>
        <h1>CoopLimit</h1>
        <p className="lede">
          A traders&apos; treasury that prevents unauthorized and over-budget routine payouts. Two of three officers, a supplier list, a period cap, a fee cap, and a brake. Closing the wallet is refused.
        </p>
      </header>

      <section className="keys">
        <p>This page reads preprod through public Koios. No API key and no wallet are required.</p>
        <button type="button" onClick={load} disabled={busy || !deployed}>Reload treasury</button>
        <details>
          <summary>Officer tools (optional)</summary>
          <label>
            Blockfrost project id (optional, deprecated)
            <input value={blockfrost} onChange={(event) => setBlockfrost(event.target.value)} placeholder="leave empty" autoComplete="off" />
          </label>
          <label>
            Koios token (optional; public preprod needs none)
            <input value={koios} onChange={(event) => setKoios(event.target.value)} placeholder="leave empty" autoComplete="off" />
          </label>
          <label className="wide">
            Officer mnemonics, one per line, only if you are signing. Not for mainnet. A CIP-30 wallet can co-sign instead.
            <textarea value={mnemonics} onChange={(event) => setMnemonics(event.target.value)} rows={3} autoComplete="off" />
          </label>
          <button
          type="button"
          onClick={async () => {
            const cardano = (window as unknown as { cardano?: Record<string, { enable?: () => Promise<{ signTx: (tx: string, partial?: boolean) => Promise<string>; getNetworkId: () => Promise<number> }> }> }).cardano;
            const entry = cardano && Object.values(cardano).find((item) => typeof item?.enable === "function");
            if (!entry?.enable) {
              setStatus("No CIP-30 wallet is installed. The read-only ledger still loads.");
              return;
            }
            const api = await entry.enable();
            if ((await api.getNetworkId()) === 1) {
              setStatus("Mainnet wallets are refused.");
              return;
            }
            setCip30(api);
            setStatus("CIP-30 wallet enabled. It can co-sign a preprod or devnet transaction.");
          }}
        >
          Connect CIP-30 wallet
          </button>
        </details>
        <p className="status">{status}</p>
      </section>

      <nav>
        {(["ledger", "pay", "break", "brake", "officers"] as Tab[]).map((item) => (
          <button key={item} type="button" className={tab === item ? "on" : ""} onClick={() => setTab(item)}>
            {item === "ledger" ? "Ledger" : item === "pay" ? "Pay" : item === "break" ? "Try to break it" : item === "brake" ? "Brake" : "Officers"}
          </button>
        ))}
      </nav>

      {tab === "ledger" && (
        <section className="panel">
          <div className="figures">
            <article>
              <span>Balance</span>
              <strong>{view ? ada(view.balanceLovelace) : "—"}</strong>
            </article>
            <article>
              <span>Brake</span>
              <strong>{view ? (view.paused ? "Paused" : "Open") : "—"}</strong>
            </article>
            <article>
              <span>Signatures</span>
              <strong>{deployment.threshold || 2} of {deployment.officers.length || 3}</strong>
            </article>
          </div>
          <div className="bar" aria-label="Period spend">
            <div style={{ width: `${Math.min(width, 100)}%` }} />
          </div>
          <p className="caption">
            {view
              ? `${ada(used)} used this period · ${ada(view.remainingLovelace)} still allowed of ${ada(view.maxSpendLovelace)} · ${Math.max(0, Math.ceil(((view.period.period > 0 ? view.period.period : periodEnd(view.asOf, deployment.periodIntervalMs)) - view.asOf) / 1000))} s until the period resets, measured from the chain tip`
              : "The period bar fills from the chain tip. No wallet is required to read it."}
          </p>
          <Identity deployment={deployment} />
          <h2>On preprod</h2>
          <ul className="evidence">
            {deployment.pointerAddress && <li><a href={explorerAddress(deployment.pointerAddress)}>Pointer address</a> · <a href={explorerPolicy(deployment.pointerPolicyId)}>{deployment.pointerPolicyId}</a></li>}
            {deployment.settingsAddress && <li><a href={explorerAddress(deployment.settingsAddress)}>Officer settings address</a> · <a href={explorerPolicy(deployment.settingsPolicyId)}>{deployment.settingsPolicyId}</a></li>}
            {deployment.pauseAddress && <li><a href={explorerAddress(deployment.pauseAddress)}>Pause settings address</a> · <a href={explorerPolicy(deployment.pausePolicyId)}>{deployment.pausePolicyId}</a></li>}
            <li><a href={explorerTx(DEMO_DEPOSIT)}>Deposit of 200 tADA</a></li>
            <li>
              <a href={explorerTx(DEMO_PAYMENT)}>2-of-3 payment of 50 tADA to supplier 1</a>
              <span> Treasury 210 to 160 tADA. 450 of 500 tADA left in the period. Fee 1.034021 tADA.</span>
            </li>
            {(deployment.txHashes ?? []).map((hash, index) => (
              <li key={hash}><a href={explorerTx(hash)}>Deploy transaction {index + 1}</a></li>
            ))}
          </ul>
        </section>
      )}

      {tab === "pay" && (
        <section className="panel">
          <label>
            Supplier address
            <input value={payTo} onChange={(event) => setPayTo(event.target.value)} />
          </label>
          <label>
            Amount (ADA)
            <input value={payAda} onChange={(event) => setPayAda(event.target.value)} />
          </label>
          {view && /^\d+$/.test(payAda) && (
            <ul className="checks">
              {payChecks({
                paused: view.paused,
                recipient: payTo,
                allowed: [...view.suppliers, ...deployment.officerAddresses],
                signers: view.officers.slice(0, view.threshold),
                officers: view.officers,
                threshold: view.threshold,
                amount: BigInt(payAda) * 1_000_000n,
                period: view.period,
                nowMs: view.asOf,
                intervalMs: deployment.periodIntervalMs,
                maxSpend: view.maxSpendLovelace,
                fee: 0n,
                maxFee: BigInt(deployment.maxFeeLovelace || "0"),
              }).map((check) => (
                <li key={check.id}>{check.pass ? "Pass" : "Fail"} — {check.label}: {check.detail}</li>
              ))}
            </ul>
          )}
          <button type="button" onClick={submitPay} disabled={busy}>Pay supplier</button>
          <p>The button builds the real spend. A cap, an unlisted address, a missing signature, a high fee, or an active pause comes back as a refusal.</p>
        </section>
      )}

      {tab === "break" && (
        <section className="panel">
          <h2>Recorded</h2>
          <p>
            These three attacks are evaluated, not submitted. Building one needs an officer key, so this page shows the recorded rows. There is no transaction link because nothing was submitted. Run on 10 Dec 2026, about 22:00 WAT, against the live preprod deployment.
          </p>
          <table className="recorded">
            <thead>
              <tr><th>Attack</th><th>Outcome</th></tr>
            </thead>
            <tbody>
              {RECORDED_ATTACKS.map((attack) => (
                <tr key={attack.id}>
                  <td>{attack.title}</td>
                  <td>{attack.outcome}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="caption">{attacks.length === 0 ? "An officer with a mnemonic can evaluate below. The page does not submit those transactions." : `${refused} / ${attacks.length} refused by the expected script`}</p>
          <div className="attacks">
            {ATTACKS.map((attack) => {
              const result = attacks.find((item) => item.id === attack.id);
              return (
                <button key={attack.id} type="button" onClick={() => runAttack(attack.id)} disabled={busy}>
                  <strong>{attack.title}</strong>
                  <span>{attack.aiken}</span>
                  {result && (
                    <em>
                      {attackHeadline(result)}
                      {result.validator ? ` · ${result.validator}` : ""}
                      {" — "}
                      {result.detail.slice(0, 220)}
                    </em>
                  )}
                </button>
              );
            })}
          </div>
        </section>
      )}

      {tab === "brake" && (
        <section className="panel">
          <p>Pause and resume both wait out the short delay. Two officers sign the proposal and the apply.</p>
          <div className="row">
            <button type="button" onClick={() => pause(true)} disabled={busy}>Propose pause</button>
            <button type="button" onClick={() => pause(false)} disabled={busy}>Propose resume</button>
            <button type="button" onClick={applyPause} disabled={busy}>Apply</button>
          </div>
        </section>
      )}

      {tab === "officers" && (
        <section className="panel">
          <h2>Officers</h2>
          <ul>
            {(view?.officers ?? deployment.officers).map((hash) => <li key={hash}><code>{hash}</code></li>)}
            {(view?.officers ?? deployment.officers).length === 0 && <li>Filled in when the treasury is deployed.</li>}
          </ul>
          <h2>Suppliers</h2>
          <ul>
            {(view?.suppliers ?? deployment.suppliers).map((address) => (
              <li key={address}><a href={explorerAddress(address)}>{address}</a></li>
            ))}
            {(view?.suppliers ?? deployment.suppliers).length === 0 && <li>No supplier addresses yet.</li>}
          </ul>
          <p>
            Officer changes wait out the longer settings delay. Supplier changes apply in the same transaction:
            the allow-list is a script parameter. Use <code>propose-officers</code> and, after it applies, <code>set-suppliers</code> so new officer addresses can receive change.
          </p>
        </section>
      )}
    </div>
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
          <dd>{value ? <a href={value.startsWith("addr") ? explorerAddress(value) : explorerPolicy(value)}>{value}</a> : "not deployed"}</dd>
        </div>
      ))}
    </dl>
  );
}
