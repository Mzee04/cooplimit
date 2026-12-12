# CoopLimit

## Team

- **Team:** CoopLimit
- **Member:** Toyyib Muhammed (`@Mzee04`)
- **Pitch deck:** [`CoopLimit-Pitch.pdf`](./CoopLimit-Pitch.pdf)

A cooperative treasury on Cardano that prevents unauthorized and over-budget
routine payouts. Dues sit in one wallet. A routine payout needs two of three
current officers, a recipient on the supplier list, room under the period cap,
and a fee under the fee cap. Any two officers can pause payouts. Changing
officers is public before it applies. Changing the supplier list is immediate:
the allow-list is a script parameter, not a settings value, so it has no
apply delay.

Two officers cannot close the wallet. `officers_auth` rejects every
transaction that burns a token, and close would skip the spend rules.
`pointer_lock` has no spend path, so the pointer NFT cannot be moved.
Settings #1 cannot be burned for the same reason. What two officers can still
do is `UpdatePermissions`: they can swap one of the stateless spender scripts,
including the fee cap or the pause gate, because those hashes cannot be fixed
inside `officers_auth` without a script-hash cycle. That limit is why the
headline does not say the treasury cannot overspend.

The design scenario is a traders' cooperative whose treasurer should not be
the only person who can move the money. No treasurer has confirmed a quote
for this build; none is invented here.

## Live on preprod

The treasury below is the deployment in `deployments/preprod.json`. Reads use
public Koios. Attacks in the table are evaluations: they are not submitted,
so they have no transaction id.

Hosted dashboard (public, no wallet, no API key):
https://cooplimit.vercel.app (project alias:
https://cooplimit-allahumuhyy767-3163s-projects.vercel.app). The host forwards
`/koios/*` to public preprod Koios, because Koios sends no CORS header on real
responses and a browser cannot call it directly.

## Governance limitations

Two officers can replace a stateless spender script, including the fee cap
and the pause gate, in one transaction. Those spending rules are not
immutable: the hashes cannot be fixed inside `officers_auth` without a
script-hash cycle. They cannot close the wallet or burn the officer-settings
token. The dashboard shows the same limit, and it warns if the live wallet
datum's script hashes no longer match `deployments/preprod.json`.

| | |
| --- | --- |
| Wallet | [addr_test1wpaets4pmhktkav0p45dum4wsprmydjqj0hchruvkcxm6js4hm958](https://preprod.cardanoscan.io/address/addr_test1wpaets4pmhktkav0p45dum4wsprmydjqj0hchruvkcxm6js4hm958) |
| Wallet policy | `7b95c2a1ddecbb758f0d68de6eae8047b2364093ef8b8f8cb60dbd4a` |
| Pointer | [address](https://preprod.cardanoscan.io/address/addr_test1wp0kyq8jvsc3n6ay3d0gzg098njpl3an3hkukkqrgzegdys0k9d69) · `cd5d53e51655c271a0b22f6910e3789b1e8314136281a4f77b8a0c8f` |
| Officer settings | [address](https://preprod.cardanoscan.io/address/addr_test1wzd00dmk5uvjn2ss6mg820xjznp7ty4qh2macktxt65hz8q60gl6g) · `9af7b776a71929aa10d6d0753cd214c3e592a0bab7dc59665ea9711c` |
| Pause settings | [address](https://preprod.cardanoscan.io/address/addr_test1wp0s3duwwgqs3twp2cpzcpcw9ngtrqy4xzjpkhnj29guu6qtgz23p) · `5f08b78e720108adc156022c070e2cd0b1809530a41b5e725151ce68` |

Deploy transactions, in order:

1. [efbf71dde4c2c5b92c2033f6898e39f4f22cd19dfec78c0c7e80f8de515e2474](https://preprod.cardanoscan.io/transaction/efbf71dde4c2c5b92c2033f6898e39f4f22cd19dfec78c0c7e80f8de515e2474)
2. [c38e5bc614a1dc575bada66ed87cd48f7fbb28dc6938d9a187c690889702d953](https://preprod.cardanoscan.io/transaction/c38e5bc614a1dc575bada66ed87cd48f7fbb28dc6938d9a187c690889702d953)
3. [50fae8a26a044051ac62173d631799558813274e269e8b4e15e90134f95f558a](https://preprod.cardanoscan.io/transaction/50fae8a26a044051ac62173d631799558813274e269e8b4e15e90134f95f558a)
4. [c8ad7b8191976aca0943735ef5686a342e174e731f67c42f9a892bfc0aebb780](https://preprod.cardanoscan.io/transaction/c8ad7b8191976aca0943735ef5686a342e174e731f67c42f9a892bfc0aebb780)
5. [0e26b342e400b7893bbec1705a4a451b708550d5415ea3b82f5ce3bcb201eb5a](https://preprod.cardanoscan.io/transaction/0e26b342e400b7893bbec1705a4a451b708550d5415ea3b82f5ce3bcb201eb5a)
6. [921fe91f93200a60cff8f5d3eb343a8f587b5ba35bbeef407659bcbde5766565](https://preprod.cardanoscan.io/transaction/921fe91f93200a60cff8f5d3eb343a8f587b5ba35bbeef407659bcbde5766565)
7. [39471902929bfa9a875f63eb75547983445e0cc76ce59b740ebd9fca6577c608](https://preprod.cardanoscan.io/transaction/39471902929bfa9a875f63eb75547983445e0cc76ce59b740ebd9fca6577c608)
8. [2886310a94e6cbe6fe467f5d17363760e7a01175c91e7476857fe0c264aeb7eb](https://preprod.cardanoscan.io/transaction/2886310a94e6cbe6fe467f5d17363760e7a01175c91e7476857fe0c264aeb7eb)
9. [d51e7b153a9bcfe6704a324d996619cc780fe8ef160d1e3a249a2e31198396d3](https://preprod.cardanoscan.io/transaction/d51e7b153a9bcfe6704a324d996619cc780fe8ef160d1e3a249a2e31198396d3)
10. [d83c0ad4c9aba699f311b541716e40bf441f3c369e1b456821baebb1a2fbea6a](https://preprod.cardanoscan.io/transaction/d83c0ad4c9aba699f311b541716e40bf441f3c369e1b456821baebb1a2fbea6a)

[Deposit of 200 tADA](https://preprod.cardanoscan.io/transaction/d204743bed8944243b4569478db80d16375c201a9549fab31db5fc27ec350a37).

[2-of-3 payment of 50 tADA to supplier 1](https://preprod.cardanoscan.io/transaction/b6a586da17377d546aa5c9081d2f2fbad2018c67a94eee08d28bd4d6ca16a2b1).
The treasury moved from 210 tADA to 160 tADA. 450 of the 500 tADA period cap
was still left. The fee was 1.034021 tADA.

Pause demo, run on 10 Dec 2026 at about 23:11 WAT (`npm run demo:pause`):

| Step | Result |
| --- | --- |
| Propose pause | [7502d9d5…8e4c](https://preprod.cardanoscan.io/transaction/7502d9d56650b7d44c90c6f3b9a948014c6311a30f5a040ef52c2e17aed28e4c) |
| Apply pause | [880137ae…c5d2](https://preprod.cardanoscan.io/transaction/880137ae5cb0dc1f7bf5da62bb2fc1e8610ec5239d49a282a77b33e9cf50c5d2) |
| Payment while paused | Refused on chain, evaluated and not submitted: `withdrawal: script evaluation failed: Reward[0] failed: Error evaluated`, script `58adcd23d9caf2f2ef50d1e7a759b33150e4d7f923b79f6fbdcaedc8` (`pause_gate`) |
| Propose resume | [27267ecb…7f85](https://preprod.cardanoscan.io/transaction/27267ecb747da5ea78680f1a8ac9710234ac549a4887c1ae5049abd0b0107f85) |
| Apply resume | [93ac180b…fac8](https://preprod.cardanoscan.io/transaction/93ac180b339cc98cdcb9ded24361628bbfe0fd67a00a9a6b1fddbdca1307fac8) |
| 2-of-3 payment of 10 tADA to supplier 1 | [696a2867…8ed2](https://preprod.cardanoscan.io/transaction/696a2867694885a6a873079adafbfe77a311288acb9fbc7b65550ce21ee18ed2) |

After it the treasury holds 150 tADA, with 10 tADA used and 490 of the 500 tADA
period cap left.

`demo:attacks` evaluated all twelve attacks. Validator refusals, with the
refusing script: unlisted address (`allow_list`), single signature (wallet),
inflated fee (`fee_cap` `8222511d…`), junk token deposit (`deposit_allow`
`848f8cd4…`), replay in a past period, double spend in a period, and a period
boundary cross (all three by the period validator `d398e08f…`). Four rows are
not refusals and are labelled `other` in `evidence/preprod-demo.json` with the
raw reason: the pause and officer-delay attacks need a live prerequisite, and
two oversized transactions exceed the 16384-byte limit.

On 11 Dec 2026 at about 06:07 WAT a [deposit of 400 tADA](https://preprod.cardanoscan.io/transaction/a2767d2e652897dc4c9659b04ae3222b59f10816992513fd37ee3517541fc579)
took the treasury from 150 to 550 tADA. Then `npm run demo:over-cap --
--evaluate-on-chain` built an over-cap spend that skips the app guard, and
the period validator refused it on chain: `withdrawal: script evaluation
failed: Reward[3] failed: Error evaluated`, script
`d398e08f3915348dbed502fa25ad4abbd812855590cd3d337bfbaede`. It was evaluated,
not submitted. So eight attacks are refused on chain: over the period cap,
unlisted address, single signature, inflated fee, junk token deposit, replay
in a past period, double spend in a period, and a period boundary cross. A
separate pause-gate refusal of a payment while paused is recorded in the
pause demo above. The dashboard caption counts them apart: "8 attacks refused
on chain · 1 pause-gate refusal · 1 application-guard refusal". The four
`other` rows are not refusals.

Run on 10 Dec 2026 at about 22:00 WAT against the live preprod deployment
(`npx tsx src/cli.ts attack <id>`). Each attack was evaluated, not submitted.

| Attack | Outcome |
| --- | --- |
| Over the period cap | Refused on chain by the period validator `d398e08f3915348dbed502fa25ad4abbd812855590cd3d337bfbaede`: `withdrawal: script evaluation failed: Reward[3] failed: Error evaluated` (11 Dec 2026, treasury at 550 tADA, `--evaluate-on-chain`). The app guard also refuses it earlier: "Over the period cap: 500000001 lovelace would be spent and 500000000 lovelace remains." |
| Unlisted address | Refused on chain: `withdrawal: script evaluation failed: Reward[1] failed: Error evaluated`, script `813f73040e6a447075650379a1600c02e72d642665993e48e351391c` (the `allow_list`). |
| Single signature | Refused on chain: `spend: script evaluation failed: Spend[0] failed: Error evaluated`, script `7b95c2a1ddecbb758f0d68de6eae8047b2364093ef8b8f8cb60dbd4a` (the wallet validator). |

## Two minutes, for a judge

1. Open https://cooplimit.vercel.app. The page is preprod, public Koios, and the deployment
   record bundled at build. No wallet and no API key.
2. Read the ledger: balance, period cap used and left, 2-of-3 officers,
   suppliers, and whether payouts are paused.
3. Use the address and transaction links for the wallet, the pointer, the
   settings and pause scripts, the ten deploy transactions, the 200 tADA
   deposit, and the 50 tADA payment.
4. Open **Defense Lab**. The recorded evaluations show 9 validator refusals (8 on-chain attack refusals plus 1 pause-gate refusal) and 1 application-guard refusal; none of those attack transactions were submitted. Connecting a CIP-30 wallet is optional and is only
   for an officer who wants to sign.

## Run

```bash
just build          # Aiken validators, then the MeshJS library
just test           # Aiken tests, MeshJS tests, then the devnet smoke test
just frontend       # dashboard at http://localhost:5173
just deploy-preprod # write deployments/preprod.json
```

`just test` runs the devnet end-to-end test when `yaci-devkit` is installed
and skips it otherwise. Install it with `npm install -g @bloxbean/yaci-devkit`
if you want that test to execute.

The network in `.env` is **preprod**. A local devnet still wins when
`INDEXER_URL` is set.

### Keys

Preprod reads use public Koios and send no `Authorization` header. A Koios
token is optional. Blockfrost is optional and deprecated: sign-ups are closed
and its preprod endpoint ends 30 Dec 2026. Do not set an empty or dummy Bearer
token; Koios answers that with 403.

Copy `off-chain/.env.example` to `off-chain/.env.local` for the deployer
mnemonic and `SUPPLIER_ADDRESSES`. Do not commit that file. The dashboard
loads with no key. The live addresses are in [Live on preprod](#live-on-preprod).

Only the deployer needs faucet tADA. A deploy ties up about 215 ADA, mostly
in min-UTxO and reference-script deposits that a later spend can recover.
The other officers only sign. They do not need a balance.

### Hosting the dashboard

Vercel serves the static build. In the project settings set the root
directory to the repository root (`.`), not `frontend/`. No environment
variables are required: the page uses public Koios and the committed
`deployments/preprod.json`.

| Setting | Value |
| --- | --- |
| Root directory | `.` |
| Install command | `npm ci --prefix off-chain --no-fund --no-audit && npm ci --prefix frontend --no-fund --no-audit` |
| Build command | `bash scripts/vercel-build.sh` |
| Output directory | `frontend/dist` |
| Environment variables | none |

`vercel.json` at the repository root sets the install command, the build
command, and the output directory. The build script installs Aiken and
`just`, runs `just build`, then the frontend production build.

## What is ours and what is Contracts Library

Contracts Library is pre-release and not audited. Only the rows marked
**ours** are new code.

| Piece | Source |
| --- | --- |
| `smart_wallet` | Contracts Library, used as published |
| `lovelace_spending_period_limit` | Contracts Library |
| `full_recipient_allow_list` | Contracts Library |
| `fee_cap` | Contracts Library |
| `asset_deposit_allow_list` (empty list, so only ada) | Contracts Library |
| Settings for `WalletConfig` (untyped, because the config has two fields) | Contracts Library |
| Settings for `ProtocolSettings { pause_protocol }` (typed) | Contracts Library |
| `config_pointer` and `pointer_lock` | **ours** |
| `officers_auth` | **ours** |
| `pause_gate` | **ours** |
| MeshJS `CoopLimit` module, CLI, deploy script, dashboard | **ours** |

`officers_auth` is the wallet admin and the propose/apply credential of both
settings instances. It reads the officer set from Settings #1. The pointer
exists because that settings instance is parameterised by `officers_auth`, so
`officers_auth` cannot also be parameterised by the settings policy. The
pointer's datum is that policy id, and `pointer_lock` never spends it.

The first commit is the unmodified `cardano-init` scaffold.

## Where the work lives

| Area | Where to look |
| --- | --- |
| Validators and the rules they enforce | `spec/cooplimit.md`, `on-chain/validators/` |
| Composition of the library scripts | `off-chain/src/scripts.ts`, `off-chain/src/cooplimit.ts` |
| Tests of our validators, including the attack matrix | `on-chain/validators/cooplimit_tests.ak` |
| Off-chain checks and datum round-trips | `off-chain/src/cooplimit.test.ts` |
| Devnet deposit, pay, and three refusals | `off-chain/src/cooplimit.integration.test.ts` |
| Dashboard | `frontend/`, `just frontend` |
| Build and test in CI | `.github/workflows/ci.yml` |

## Tests

Counted from the suites in this repository:

| Suite | Count |
| --- | --- |
| Aiken (`just test-on-chain`) | 42, including the 12 attack cases |
| MeshJS unit (`off-chain`, no devnet) | 38, including payment preview, period reset, script drift, and evidence labels |
| Devnet | 1 test: deposit, a valid spend, refusal of an over-cap spend, an unlisted address, and a single signature. It runs when Yaci DevKit is up and skips otherwise. |

## Attack matrix

Each name is an Aiken test in `on-chain/validators/cooplimit_tests.ak` and a
button on the dashboard.

| Case | What is refused |
| --- | --- |
| `attack_over_cap` | A spend past the lovelace still left in the period |
| `attack_unlisted_address` | A payout to an address that is not listed |
| `attack_single_signature` | One officer signing a 2-of-3 action |
| `attack_inflated_fee` | A fee above the fee cap |
| `attack_pay_while_paused` | A spend while the pause flag is set |
| `attack_apply_officers_before_delay` | Applying an officer change before `next_apply` |
| `attack_junk_token_deposit` | Depositing a token other than ada |
| `attack_replay_past_period` | A validity range in a period that has already closed |
| `attack_double_spend_period` | Resetting the period accumulator inside the same period |
| `attack_duplicate_allow_list` | A listed payout plus an unlisted side output. Duplicate entries themselves are the Aiken test of the same name: the list is a script parameter, so a live spend cannot rewrite it. |
| `attack_nftless_wallet_output` | An output at the wallet address without the wallet NFT |
| `attack_period_boundary_cross` | One validity range that covers two periods |

## Threat model and limits

One officer, or one stolen key, cannot pay, change the supplier list, pause,
resume, or replace an officer. Deposits cannot smuggle a native token into
the wallet. A spend cannot exceed the period cap or the fee cap, and it
cannot land while the treasury is paused.

Two officers can swap one spender script immediately, including the fee cap
or the pause gate, and they can change the supplier list in that same
transaction. After the longer delay they can replace the third officer.
They cannot close the wallet or burn Settings #1.

The allow-list includes the officer addresses. Their change output would
otherwise be an unlisted recipient, so a payment to an officer is possible.
It still needs two signatures, the cap, the fee cap, and an unpaused
treasury. After a rotation, add the new officers' addresses with
`set-suppliers`; until then the old addresses remain payable.

The pause delay is shorter than the officer-change delay. Pause and resume
share the shorter delay, because they are the same settings instance.

Yaci Store's address query returns a datum hash that does not match the
inline datum. The client drops that hash when an inline datum is present and
lets the transaction builder recompute it. Koios is expected to return a
consistent pair; the inline datum is still what the script reads.

This software has not been audited. Contracts Library is pre-release.

## Demo parameters

| | Demo | A production coop |
| --- | --- | --- |
| Period | 10 minutes | 7 days |
| Cap | 500 ADA | the coop's own ceiling |
| Fee cap | 5 ADA | headroom over a real fee |
| Officer change | 5 minutes | 24 hours |
| Pause / resume | 1 minute | about 1 hour |

## Layout

```
on-chain/     Aiken: pointer, officers_auth, pause_gate
off-chain/    MeshJS library, CLI, deploy
frontend/     Dashboard (`just frontend`)
devnet/       Yaci DevKit
spec/         Protocol specification
deployments/  preprod.json, filled in by the deploy command
```

## Preprod demos

These scripts use the officer mnemonics in `off-chain/.env.local`. They are
not run in CI. Each step writes a transaction hash or the raw evaluator text
into `evidence/preprod-demo.json`. The dashboard reads that file. Do not put
seeds in the evidence file.

```bash
cd off-chain
npm run demo:attacks    # evaluate every attack, do not submit
npm run demo:over-cap   # same, and also evaluate over-cap against the period validator
npm run demo:pause      # pause, expect a pause-gate refusal, resume, pay 10 tADA
```

`demo:over-cap` is the developer path that skips the local period-cap guard.
The default attack still stops at that guard. `npx tsx src/cli.ts attack attack_over_cap --evaluate-on-chain` does the same for one case.

`demo:pause` proposes a pause, waits out `pauseDelayMs`, applies it, evaluates
a payment while paused (not submitted), then proposes and applies a resume
and submits a 2-of-3 payment of 10 tADA to supplier 1.

## CLI

From `off-chain/`, after a deployment exists:

```bash
npx tsx src/cli.ts status
npx tsx src/cli.ts deposit 100
npx tsx src/cli.ts pay <address> 10
npx tsx src/cli.ts pause
npx tsx src/cli.ts resume
npx tsx src/cli.ts propose-officers <hash,hash,hash> 2
npx tsx src/cli.ts apply-officers
npx tsx src/cli.ts set-suppliers <address,address>
npx tsx src/cli.ts attacks
npx tsx src/cli.ts attack attack_over_cap
npx tsx src/cli.ts close
```

Refusals are printed with a reason. An evaluation failure keeps the
evaluator's message as well.
