import { useEffect, useMemo, useState } from "react";
import { BlockfrostProvider, KoiosProvider, MeshWallet } from "@meshsdk/core";
import {
  ATTACKS,
  CoopLimit,
  PLACEHOLDER,
  isDeployed,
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

  const provider = useMemo(() => {
    if (blockfrost.trim()) return new BlockfrostProvider(blockfrost.trim());
    if (koios.trim()) return new KoiosProvider("preprod", koios.trim());
    return null;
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
        const signers = deployment.officers.slice(0, deployment.threshold);
        const built = await coop.pay(payTo, BigInt(Math.round(Number(payAda) * 1_000_000)), signers);
        await built.sign({ signers: wallets.slice(0, deployment.threshold) });
        await built.submit();
        return built.txHash;
      });
      setStatus(`Paid. ${hash}`);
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
      setStatus(result.refused ? `Refused: ${result.reason}` : result.reason);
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
          A traders&apos; treasury that cannot overspend. Two of three officers, a supplier list, a period cap, a fee cap, and a brake.
        </p>
      </header>

      <section className="keys">
        <label>
          Blockfrost preprod project id
          <input value={blockfrost} onChange={(event) => setBlockfrost(event.target.value)} placeholder="preprod…" autoComplete="off" />
        </label>
        <label>
          or Koios token
          <input value={koios} onChange={(event) => setKoios(event.target.value)} placeholder="token" autoComplete="off" />
        </label>
        <label className="wide">
          Officer mnemonics, one wallet per line (preprod only, kept in this tab)
          <textarea value={mnemonics} onChange={(event) => setMnemonics(event.target.value)} rows={3} autoComplete="off" />
        </label>
        <button type="button" onClick={load} disabled={busy}>Load treasury</button>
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
              ? `${ada(used)} used this period · ${ada(view.remainingLovelace)} still allowed of ${ada(view.maxSpendLovelace)}`
              : "The period bar fills once the treasury is loaded."}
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
                  {result && <em>{result.refused ? "Refused" : "Not refused"} — {result.detail.slice(0, 180)}</em>}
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
          <p>Changing either list is a delayed transaction. Use <code>just -f off-chain/Justfile propose-officers</code> and <code>set-suppliers</code>.</p>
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
