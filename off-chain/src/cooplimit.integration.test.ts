import { existsSync } from "node:fs";

import { config as loadDotenv } from "dotenv";
import { MeshWallet, YaciProvider, type BuiltTx } from "@meshsdk/core";
import { describe, expect, it } from "vitest";

import { bundledBlueprint } from "./blueprint.generated.js";
import { CoopLimit } from "./cooplimit.js";
import { deployTreasury } from "./deploy.js";
import { resolveNetwork, topupOnDevnet, waitForTx } from "./node.js";

for (const path of ["../.env", ".env.local", ".env"]) {
  if (existsSync(path)) loadDotenv({ path, override: false });
}

const indexerUrl = (process.env.INDEXER_URL ?? "").trim();
const adminUrl = (process.env.YACI_ADMIN_URL ?? "http://localhost:10000").trim();
const canRun = indexerUrl !== "" && bundledBlueprint !== null;
const requireDevnet = (process.env.CARDANO_INIT_REQUIRE_DEVNET ?? "").trim() !== "";

if (requireDevnet && !canRun) {
  throw new Error(
    "CARDANO_INIT_REQUIRE_DEVNET is set, but the Yaci devnet e2e cannot run. INDEXER_URL and a bundled blueprint are required.",
  );
}

function wordsOf(brewed: string | string[]): string[] {
  return Array.isArray(brewed) ? brewed : String(brewed).split(" ");
}

async function wallet(provider: YaciProvider, fund = false): Promise<MeshWallet> {
  const created = new MeshWallet({
    networkId: 0,
    fetcher: provider,
    submitter: provider,
    key: { type: "mnemonic", words: wordsOf(MeshWallet.brew()) },
  });
  await created.init();
  if (!fund) return created;
  const address = await created.getChangeAddress();
  await topupOnDevnet(provider, address, "10000");
  const deadline = Date.now() + 90_000;
  while ((await provider.fetchAddressUTxOs(address)).length < 1) {
    if (Date.now() > deadline) throw new Error("The faucet UTxOs did not arrive.");
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  return created;
}

async function send(built: BuiltTx, signers: MeshWallet[], provider: YaciProvider, address: string): Promise<string> {
  await built.sign({ signers });
  await built.submit();
  await waitForTx(provider, built.txHash, address);
  return built.txHash;
}

(canRun ? describe : describe.skip)("CoopLimit on a Yaci devnet", () => {
  it("deposits, pays a supplier, and refuses the three spend attacks", async () => {
    const provider = new YaciProvider(indexerUrl, adminUrl);
    const officerA = await wallet(provider, true);
    const [officerB, officerC, supplier, stranger] = await Promise.all([
      wallet(provider),
      wallet(provider),
      wallet(provider),
      wallet(provider),
    ]);
    const supplierAddress = await supplier.getChangeAddress();
    const strangerAddress = await stranger.getChangeAddress();
    const network = await resolveNetwork(
      {
        network: "preprod",
        networkId: 0,
        provider: { kind: "yaci", url: indexerUrl, adminUrl },
        mnemonic: wordsOf(MeshWallet.brew()),
        officers: [],
        suppliers: [],
      },
      provider,
    );
    const officers = [officerA!, officerB!, officerC!];
    const { deployment } = await deployTreasury({
      provider,
      network,
      networkName: "devnet",
      networkId: 0,
      officers,
      suppliers: [supplierAddress],
      maxSpendLovelace: 20_000_000n,
      officerDelayMs: 15_000,
      pauseDelayMs: 15_000,
    });
    const coop = new CoopLimit({ provider, network, deployment, payer: officerA });
    const payer = await officerA!.getChangeAddress();

    const deposited = await coop.deposit(100_000_000n);
    await send(deposited, [officerA!], provider, payer);
    const afterDeposit = await coop.view();
    expect(afterDeposit.balanceLovelace > 50_000_000n).toBe(true);

    const paid = await coop.pay(supplierAddress, 5_000_000n, deployment.officers.slice(0, 2));
    const payHash = await send(paid, [officerA!, officerB!], provider, payer);
    expect(payHash).toMatch(/^[0-9a-f]{64}$/);

    await expect(coop.pay(supplierAddress, 30_000_000n, deployment.officers.slice(0, 2), false)).rejects.toThrow();
    await expect(coop.pay(strangerAddress, 2_000_000n, deployment.officers.slice(0, 2), false)).rejects.toThrow();
    await expect(coop.pay(supplierAddress, 2_000_000n, deployment.officers.slice(0, 1), false)).rejects.toThrow();
  }, 600_000);
});
