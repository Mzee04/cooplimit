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

function explorerAddress(address: string): string {
  return `https://preprod.cexplorer.io/address/${address}`;
}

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
    fetch("/preprod.json")
      .then((response) => (response.ok ? response.json() : Promise.reject(new Error("no deployment file"))))
      .then((json: CoopDeployment) => {
        setDeployment(json);
        setStatus(isDeployed(json) ? "Load the treasury to read preprod." : "This build has not been deployed to preprod yet.");
      })
      .catch(() => setStatus("This build has not been deployed to preprod yet."));
  }, []);
  const [busy, setBusy] = useState(false);
  const [attacks, setAttacks] = useState<AttackResult[]>([]);
  const [payTo, setPayTo] = useState(deployment.suppliers[0] ?? "");
  const [payAda, setPayAda] = useState("100");

  const [cip30, setCip30] = useState<{ signTx: (tx: string, partial?: boolean) => Promise<string>; getNetworkId: () => Promise<number> } | null>(null);
  const provider = useMemo(() => {
    if (blockfrost.trim()) return new BlockfrostProvider(blockfrost.trim());
    if (koios.trim()) return new KoiosProvider("preprod", koios.trim());
    return new KoiosProvider("preprod");
  }, [blockfrost, koios]);

  async function withCoop<T>(run: (coop: CoopLimit, wallets: MeshWallet[]) => Promise<T>): Promise<T> {
    if (!provider) throw new Error("Add a Blockfrost project id or a Koios token first.");
    if (!deployed) throw new Error("deployments/preprod.json still has empty policy ids. Deploy with `just deploy-preprod`.");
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
    const coop = new CoopLimit({
      provider,
      network: "preprod",
      deployment,
      payer: wallets[0],
    });
    return run(coop, wallets);
  }

  async function load() {
    setBusy(true);
    setStatus("Reading the treasury…");
    try {
      const next = await withCoop((coop) => coop.view());
      setView(next);
      setPayTo((current) => current || next.suppliers[0] || "");
      setStatus("Treasury loaded.");
    } catch (err) {
      setStatus(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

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
        <label>
          Blockfrost project id (optional, deprecated)
          <input value={blockfrost} onChange={(event) => setBlockfrost(event.target.value)} placeholder="leave empty" autoComplete="off" />
        </label>
        <label>
          Koios token (optional; public preprod needs none)
          <input value={koios} onChange={(event) => setKoios(event.target.value)} placeholder="leave empty" autoComplete="off" />
        </label>
        <label className="wide">
          Devnet or preprod throwaway mnemonics, one per line. Not for mainnet. A CIP-30 wallet is preferred when one is installed.
          <textarea value={mnemonics} onChange={(event) => setMnemonics(event.target.value)} rows={3} autoComplete="off" />
        </label>
        <button type="button" onClick={load} disabled={busy}>Load treasury</button>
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
              : "The period bar fills once the treasury is loaded. No wallet is required to read it."}
          </p>
          <Identity deployment={deployment} />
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
          <p className="caption">{attacks.length === 0 ? "No attacks run in this tab yet." : `${refused} / ${attacks.length} refused`}</p>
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
          <dd>{value ? <a href={value.startsWith("addr") ? explorerAddress(value) : `https://preprod.cexplorer.io/policy/${value}`}>{value}</a> : "not deployed"}</dd>
        </div>
      ))}
    </dl>
  );
}
