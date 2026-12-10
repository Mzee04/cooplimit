# CoopLimit

A cooperative treasury that prevents unauthorized and over-budget routine
payouts. Ada is locked in one smart-wallet
UTxO. A payout needs two of three officers, an approved recipient, room under
the period cap, and a fee under the fee cap. Any two officers can pause
payouts. Changing the officers or the supplier list is public before it takes
effect.

The spending rules are Contracts Library validators. CoopLimit adds three
scripts of its own: a config pointer, `officers_auth`, and `pause_gate`.

## Actors

| Actor | What they can do |
| --- | --- |
| Officer | One of three keys. Two must sign every payout, pause, resume, supplier change, and officer change. |
| Depositor | Anyone. Can add ada. Cannot add other tokens. |
| Supplier | An address on the allow-list. The only outsider who can be paid. |
| Founding deployment | Spends the one-shot seeds that create the pointer, the two settings instances, and the wallet. After that, those seeds are gone. |

## Assets

| Asset | Where it lives |
| --- | --- |
| Treasury ada | The wallet UTxO, next to the wallet NFT. |
| Wallet NFT | One token under the wallet's own policy. Identifies the treasury. |
| Settings NFT ×2 | One for the officer set, one for the pause flag. Each sits at its own settings address. |
| Pointer NFT | One token under `config_pointer`. Its datum is the policy id of the officer-set settings. It never moves. |

## Parameters used in the demo

| Parameter | Demo | What a production coop would use |
| --- | --- | --- |
| Period length | 10 minutes | 7 days |
| Period cap | 500 ADA | The coop's own weekly ceiling |
| Fee cap | 5 ADA | Headroom over a real spend's fee |
| Officer-change delay | 5 minutes | 24 hours |
| Pause / resume delay | 1 minute | About 1 hour |

The pause instance uses a shorter delay than the officer-set instance. Stopping
and restarting payouts is faster than replacing an officer. Both directions of
the pause flag share that shorter delay, because one settings instance has one
delay.

## Contracts Library pieces (used as published)

| Piece | Role |
| --- | --- |
| `smart_wallet` | Holds the ada. Spend needs the M-of-N floor plus every spender script. Deposit needs every depositor script. Admin is `officers_auth`. |
| `lovelace_spending_period_limit` | At most `max_spend` lovelace leaving the wallet per period. The script stores `(period end, spent so far)` in the wallet datum and advances it on each spend. |
| `full_recipient_allow_list` | Every output that is not the wallet itself must be an allow-listed address. Officer addresses are listed so their change is legal. |
| `fee_cap` | The transaction fee cannot exceed `max_fee`. |
| `asset_deposit_allow_list` with an empty list | Ada may be deposited. Any native token moving into the wallet is rejected. |
| Settings (untyped) | `current` is `WalletConfig { members, threshold }`. |
| Settings (typed) | `current` is `ProtocolSettings { pause_protocol }`. |

`WalletConfig` is a two-field constructor, so it does not fit the typed
settings predicate (`Constr(0, [_])`). The officer set uses the untyped
settings validator. The pause flag is one field, so it uses the typed one.

## Our validators

### `config_pointer(seed, lock_hash)` and `pointer_lock`

`officers_auth` has to be pinned to one settings instance, and that instance's
propose and apply credentials are `officers_auth`. Each script would have to
contain the other's hash. The pointer breaks the cycle:

1. Its policy id depends only on the seed and the lock hash.
2. `officers_auth` is parameterised by that policy id.
3. Settings #1 is parameterised by the `officers_auth` script hash.
4. The pointer's inline datum is that settings policy id, locked at
   `pointer_lock`, which always rejects spends.

Minting requires the seed to be spent and exactly one `pointer` token to land
on the lock address with a 28-byte datum.

### `officers_auth(pointer_policy)`

A withdraw-0 script. It reads the pointer, then the settings NFT named there,
and passes only when `members_signed` holds for that `WalletConfig`.

It looks for the settings NFT on the spent input first, then on a reference
input, then on an output. Propose and apply spend the settings UTxO, so the
officers currently in seat authorize the change, not the set being written.
Launch has no input yet, so the output is read. Everything else uses a
reference input.

Registration of its stake credential is accepted. Unregistration is refused,
so the credential cannot be removed out from under the treasury.

This script is the wallet admin and the propose/apply credential of both
settings instances. No single officer key can pay, change suppliers, pause, or
replace an officer.

### `pause_gate(wallet, wallet_token_name, settings_policy, settings_token_name)`

A stateless spender (`Data` stays `0`). On every spend it reads Settings #2
as a reference input and fails while `pause_protocol` is true. Built on
`reference_publish` / `reference_withdraw`.

## Wallet datum

```
spenders:
  period limit  -> SpendingPeriodState { period, acc_spend }
  allow-list    -> 0
  fee cap       -> 0
  pause gate    -> 0
depositors:
  asset deposit allow-list -> 0
```

`period` is the end of the charged period in POSIX milliseconds, a multiple of
the interval. `0` means nothing has been spent yet.

## Transactions

### Deploy

1. Mint the pointer. Datum = Settings #1 policy id.
2. Register `officers_auth` and launch Settings #1 with the three officers and threshold 2. The launch is signed by two of them.
3. Launch Settings #2 with `pause_protocol = false`.
4. Mint the wallet NFT into a fresh wallet UTxO. Register the five delegated scripts. Admin authorization is `officers_auth`.

### Deposit

Spend the wallet with `Deposit`. The deposit allow-list runs. The continuation
holds at least the previous value, the same spender map, and the same depositor
keys. No officer signature is required.

### Pay

Spend the wallet with `Spend`. Two officers sign. All four spender scripts
withdraw 0. Settings #1 and Settings #2 are reference inputs. The validity
range is finite and lies inside one period. The continuation keeps the NFT,
does not gain value, and stores the new period state. The payout address is on
the allow-list. The fee is within the cap.

### Pause and resume

Propose on Settings #2, wait out its delay, apply. Two officers sign both
steps. A pay submitted while the flag is true is rejected by `pause_gate`.

### Change officers

Propose a new `WalletConfig` on Settings #1, wait out its longer delay, apply.
Two of the *current* officers must sign. Until apply, spends still use the old
set.

### Change suppliers

`UpdatePermissions` swaps the allow-list script for a new one parameterised by
the new addresses. Two current officers sign, and the change applies in that
same transaction. There is no settings delay: the allowed addresses are
parameters of the script, and Settings #1's datum has to stay a `WalletConfig`
so the wallet can read it. The period-limit state is preserved. Officer
addresses stay on the list so their change outputs still validate. After an
officer rotation, run this again with the new officers' addresses. Until
then, a payment to a former officer's address is still allowed.

### Close

`officers_auth` rejects any transaction that burns a token. That includes
wallet close and burning Settings #1. Close would skip the spenders, so it is
not available. The pointer UTxO is locked by `pointer_lock`, which has no
successful spend. Recovery from a lost officer majority is a new deployment,
not a burn of these NFTs.

## Invariants

1. One wallet NFT exists. Minting spends a seed that cannot be spent again.
2. A spend without two current officer signatures is rejected by the wallet floor.
3. Ada leaving the wallet in a period cannot exceed the cap, including a second spend in the same period and a backdated validity range.
4. A payout to an address that is not on the allow-list is rejected. Duplicating an entry does not add a new address.
5. A fee above the cap is rejected.
6. While paused, no spend succeeds.
7. A settings change applied before its `next_apply` time is rejected.
8. A native token cannot be deposited.
9. An output at the wallet address that does not carry the NFT is rejected, so ada cannot be stranded there.
10. The pointer datum cannot be changed, so `officers_auth` cannot be pointed at a different officer set.

## Limits

This is not an audit. Contracts Library is pre-release. Two colluding officers
can replace one spender script immediately, which can remove the fee cap or
the pause gate, and they can rewrite the supplier list in the same
transaction. They cannot close the wallet or burn Settings #1: `officers_auth`
rejects a negative mint. Officer replacement still waits out the longer
settings delay. Pause and resume share the shorter delay, because they are
one settings instance. The design stops one officer and one stolen key. It
does not stop two officers from editing the spender set.

The allow-list includes the officers' own addresses, because their change
output would otherwise be an unlisted recipient. A payment to an officer
address is therefore possible with two signatures, still under the cap, the
fee cap, and the pause gate.

Native-token payouts, more than one treasury, and mainnet are out of scope.
