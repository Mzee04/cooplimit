# CoopLimit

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
loads with no key.

Only the deployer needs faucet tADA. A deploy ties up about 215 ADA, mostly
in min-UTxO and reference-script deposits that a later spend can recover.
The other officers only sign. They do not need a balance.

| | |
| --- | --- |
| Wallet address | *(deploy to preprod)* |
| Wallet policy | *(deploy to preprod)* |
| Officer settings policy | *(deploy to preprod)* |
| Pause settings policy | *(deploy to preprod)* |
| Pointer policy | *(deploy to preprod)* |
| `officers_auth` | *(deploy to preprod)* |
| `pause_gate` | *(deploy to preprod)* |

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
| Aiken (`just test-on-chain`) | 39, including the 12 attack cases |
| MeshJS unit (`off-chain`, no devnet) | 20 |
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
