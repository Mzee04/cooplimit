use aiken/interval
use cardano/address.{Script, from_script}
use cardano/assets
use cardano/certificate.{RegisterCredential, UnregisterCredential}
use cardano/transaction.{
  InlineDatum, Input, NoDatum, Output, OutputReference, Transaction, placeholder,
}
use config_pointer
use contracts_library/settings/types.{Apply, SettingsDatum}
use contracts_library/smart_wallet/checks.{validate_spend_continuation}
use contracts_library/smart_wallet/types as wallet_types
use contracts_library/smart_wallet/withdrawal_scripts/asset_list_logic.{
  only_allowed_assets_moved,
}
use contracts_library/smart_wallet/withdrawal_scripts/fee_cap_logic.{fee_within_cap}
use contracts_library/smart_wallet/withdrawal_scripts/full_recipient_list_logic.{
  only_allowed_recipients,
}
use contracts_library/smart_wallet/withdrawal_scripts/lovelace_spending_period_limit_logic.{
  SpendingPeriodState, validate_withdraw,
}
use contracts_library/settings/reference.{reference_spend}
use officers_auth
use pause_gate
use protocol_settings.{ProtocolSettings}

const k1 = #"11111111111111111111111111111111111111111111111111111111"

const k2 = #"22222222222222222222222222222222222222222222222222222222"

const k3 = #"33333333333333333333333333333333333333333333333333333333"

const stranger = #"44444444444444444444444444444444444444444444444444444444"

const pointer_policy =
  #"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"

const settings_policy =
  #"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"

const other_policy =
  #"cccccccccccccccccccccccccccccccccccccccccccccccccccccccc"

const wallet_policy =
  #"dddddddddddddddddddddddddddddddddddddddddddddddddddddddd"

const pause_hash =
  #"eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee"

const lock_hash =
  #"ffffffffffffffffffffffffffffffffffffffffffffffffffffffff"

const tx_id =
  #"0000000000000000000000000000000000000000000000000000000000000000"

const settings_token = "settings"

const wallet_token = "COOP"

const zero = 0

fn ref(index: Int) -> OutputReference {
  OutputReference { transaction_id: tx_id, output_index: index }
}

fn nft(policy: ByteArray, name: ByteArray) -> assets.Assets {
  assets.from_lovelace(2_000_000) |> assets.add(policy, name, 1)
}

fn config(members: List<ByteArray>, threshold: Int) -> Data {
  let current: Data = wallet_types.WalletConfig { members, threshold }
  current
}

fn settings_datum(members: List<ByteArray>, threshold: Int) -> SettingsDatum {
  SettingsDatum { current: config(members, threshold), next: None, next_apply: None }
}

fn settings_output(datum: SettingsDatum) -> Output {
  Output {
    address: from_script(settings_policy),
    value: nft(settings_policy, settings_token),
    datum: InlineDatum(datum),
    reference_script: None,
  }
}

fn settings_input(datum: SettingsDatum, index: Int) -> Input {
  Input { output_reference: ref(index), output: settings_output(datum) }
}

fn pointer_output(policy: ByteArray) -> Output {
  Output {
    address: from_script(lock_hash),
    value: nft(pointer_policy, config_pointer.pointer_token),
    datum: InlineDatum(policy),
    reference_script: None,
  }
}

fn pointer_ref() -> Input {
  Input { output_reference: ref(7), output: pointer_output(settings_policy) }
}

fn auth_tx(
  inputs: List<Input>,
  reference_inputs: List<Input>,
  outputs: List<Output>,
  signers: List<ByteArray>,
) -> Transaction {
  Transaction { ..placeholder, inputs, reference_inputs, outputs, extra_signatories: signers }
}

fn withdraw_auth(tx: Transaction) -> Bool {
  officers_auth.officers_auth.withdraw(pointer_policy, zero, Script(pointer_policy), tx)
}

fn live_config() -> SettingsDatum {
  settings_datum([k1, k2, k3], 2)
}

// ---------------------------------------------------------------- officers

test officers_pass_with_two_of_three_on_reference() {
  withdraw_auth(
    auth_tx([], [pointer_ref(), settings_input(live_config(), 1)], [], [k1, k3]),
  )
}

test officers_pass_reading_the_spent_settings_input() {
  // Propose/apply spends Settings #1, so it cannot also be a reference input.
  withdraw_auth(
    auth_tx([settings_input(live_config(), 1)], [pointer_ref()], [], [k2, k3]),
  )
}

test officers_pass_reading_the_launch_output() {
  withdraw_auth(
    auth_tx(
      [],
      [pointer_ref()],
      [settings_output(live_config())],
      [k1, k2],
    ),
  )
}

test officers_reject_a_single_signature() fail {
  withdraw_auth(
    auth_tx([], [pointer_ref(), settings_input(live_config(), 1)], [], [k1]),
  )
}

test officers_reject_non_members() fail {
  withdraw_auth(
    auth_tx(
      [],
      [pointer_ref(), settings_input(live_config(), 1)],
      [],
      [stranger, k1],
    ),
  )
}

test officers_count_a_member_once() fail {
  withdraw_auth(
    auth_tx(
      [],
      [pointer_ref(), settings_input(live_config(), 1)],
      [],
      [k1, k1],
    ),
  )
}

test officers_reject_a_zero_threshold() fail {
  withdraw_auth(
    auth_tx(
      [],
      [pointer_ref(), settings_input(settings_datum([k1, k2, k3], 0), 1)],
      [],
      [k1, k2, k3],
    ),
  )
}

test officers_reject_threshold_above_unique_members() fail {
  // Duplicates in the member list do not inflate the seat count.
  withdraw_auth(
    auth_tx(
      [],
      [pointer_ref(), settings_input(settings_datum([k1, k1, k1], 2), 1)],
      [],
      [k1],
    ),
  )
}

test officers_reject_duplicate_members() fail {
  withdraw_auth(
    auth_tx(
      [],
      [pointer_ref(), settings_input(settings_datum([k1, k1, k2], 2), 1)],
      [],
      [k1, k2],
    ),
  )
}

test officers_reject_a_short_key() fail {
  withdraw_auth(
    auth_tx(
      [],
      [pointer_ref(), settings_input(settings_datum([#"aa"], 1), 1)],
      [],
      [#"aa"],
    ),
  )
}

test officers_reject_a_burn() fail {
  let tx =
    auth_tx([], [pointer_ref(), settings_input(live_config(), 1)], [], [k1, k2])
  withdraw_auth(
    Transaction {
      ..tx,
      mint: assets.from_asset(settings_policy, settings_token, -1),
    },
  )
}

test officers_accept_each_pair() {
  let tx =
    auth_tx([], [pointer_ref(), settings_input(live_config(), 1)], [], [])
  withdraw_auth(Transaction { ..tx, extra_signatories: [k1, k2] }) && withdraw_auth(
    Transaction { ..tx, extra_signatories: [k1, k3] },
  ) && withdraw_auth(Transaction { ..tx, extra_signatories: [k2, k3] })
}

test officers_prefer_the_spent_input_over_a_forged_output() {
  // Apply writes the new officer set on the output. Authorization must use
  // the input's current set, not the set being installed.
  let tx =
    auth_tx(
      [settings_input(settings_datum([k1, k2, k3], 2), 1)],
      [pointer_ref()],
      [settings_output(settings_datum([stranger], 1))],
      [k1, k2],
    )
  withdraw_auth(tx) && !withdraw_auth(
    Transaction { ..tx, extra_signatories: [stranger] },
  )
}

test officers_ignore_a_settings_nft_the_pointer_does_not_name() fail {
  let wrong =
    Input {
      output_reference: ref(3),
      output: Output {
        ..settings_output(settings_datum([stranger], 1)),
        value: nft(other_policy, settings_token),
      },
    }
  withdraw_auth(auth_tx([], [pointer_ref(), wrong], [], [stranger]))
}

test officers_fail_without_the_pointer() fail {
  withdraw_auth(auth_tx([], [settings_input(live_config(), 1)], [], [k1, k2]))
}

test officers_publish_accepts_registration() {
  officers_auth.officers_auth.publish(
    pointer_policy,
    zero,
    RegisterCredential { credential: Script(pointer_policy), deposit: Never },
    placeholder,
  )
}

test officers_publish_refuses_unregistration() fail {
  officers_auth.officers_auth.publish(
    pointer_policy,
    zero,
    UnregisterCredential { credential: Script(pointer_policy), refund: Never },
    placeholder,
  )
}

// ---------------------------------------------------------------- pause gate

fn stateless() -> Pairs<ByteArray, Data> {
  let data: Data = 0
  [Pair(pause_hash, data)]
}

fn wallet_out(spenders: Pairs<ByteArray, Data>) -> Output {
  Output {
    address: from_script(wallet_policy),
    value: nft(wallet_policy, wallet_token),
    datum: InlineDatum(wallet_types.WalletDatum { spenders, depositors: [] }),
    reference_script: None,
  }
}

fn pause_settings(paused: Bool) -> Input {
  let current: Data = ProtocolSettings { pause_protocol: paused }
  Input {
    output_reference: ref(4),
    output: Output {
      address: from_script(settings_policy),
      value: nft(settings_policy, settings_token),
      datum: InlineDatum(SettingsDatum { current, next: None, next_apply: None }),
      reference_script: None,
    },
  }
}

fn pause_spend(paused: Bool, spenders: Pairs<ByteArray, Data>) -> Transaction {
  Transaction {
    ..placeholder,
    inputs: [
      Input { output_reference: ref(0), output: wallet_out(stateless()) },
    ],
    outputs: [wallet_out(spenders)],
    reference_inputs: [pause_settings(paused)],
  }
}

fn run_pause(tx: Transaction) -> Bool {
  pause_gate.pause_gate.withdraw(
    Script(wallet_policy),
    wallet_token,
    settings_policy,
    settings_token,
    zero,
    Script(pause_hash),
    tx,
  )
}

test pause_gate_allows_a_live_spend() {
  run_pause(pause_spend(False, stateless()))
}

test pause_gate_refuses_a_paused_spend() fail {
  run_pause(pause_spend(True, stateless()))
}

test pause_gate_fails_without_the_settings_reference() fail {
  let tx = pause_spend(False, stateless())
  run_pause(Transaction { ..tx, reference_inputs: [] })
}

test pause_gate_refuses_a_rewritten_marker() fail {
  let data: Data = 1
  run_pause(pause_spend(False, [Pair(pause_hash, data)]))
}

test pause_gate_publish_accepts_the_zero_marker() {
  pause_gate.pause_gate.publish(
    Script(wallet_policy),
    wallet_token,
    settings_policy,
    settings_token,
    zero,
    RegisterCredential { credential: Script(pause_hash), deposit: Never },
    Transaction { ..placeholder, outputs: [wallet_out(stateless())] },
  )
}

test pause_gate_publish_rejects_a_nonzero_marker() fail {
  let data: Data = 7
  pause_gate.pause_gate.publish(
    Script(wallet_policy),
    wallet_token,
    settings_policy,
    settings_token,
    zero,
    RegisterCredential { credential: Script(pause_hash), deposit: Never },
    Transaction {
      ..placeholder,
      outputs: [wallet_out([Pair(pause_hash, data)])],
    },
  )
}

test pause_gate_publish_accepts_removal() {
  pause_gate.pause_gate.publish(
    Script(wallet_policy),
    wallet_token,
    settings_policy,
    settings_token,
    zero,
    UnregisterCredential { credential: Script(pause_hash), refund: Never },
    Transaction {
      ..placeholder,
      inputs: [
        Input { output_reference: ref(0), output: wallet_out(stateless()) },
      ],
      outputs: [wallet_out([])],
    },
  )
}

test pause_gate_publish_rejects_unregister_while_listed() fail {
  pause_gate.pause_gate.publish(
    Script(wallet_policy),
    wallet_token,
    settings_policy,
    settings_token,
    zero,
    UnregisterCredential { credential: Script(pause_hash), refund: Never },
    Transaction {
      ..placeholder,
      inputs: [
        Input { output_reference: ref(0), output: wallet_out(stateless()) },
      ],
      outputs: [wallet_out(stateless())],
    },
  )
}

// ---------------------------------------------------------------- pointer

fn pointer_mint(outputs: List<Output>, spend_seed: Bool) -> Bool {
  let inputs =
    if spend_seed {
      [
        Input {
          output_reference: ref(0),
          output: Output {
            address: from_script(other_policy),
            value: assets.from_lovelace(1),
            datum: NoDatum,
            reference_script: None,
          },
        },
      ]
    } else {
      []
    }
  config_pointer.config_pointer.mint(
    ref(0),
    lock_hash,
    zero,
    pointer_policy,
    Transaction {
      ..placeholder,
      inputs,
      outputs,
      mint: assets.from_asset(pointer_policy, config_pointer.pointer_token, 1),
    },
  )
}

test pointer_mint_locks_a_28_byte_policy() {
  pointer_mint([pointer_output(settings_policy)], True)
}

test pointer_mint_rejects_a_short_datum() fail {
  pointer_mint([pointer_output(#"abcd")], True)
}

test pointer_mint_rejects_a_missing_seed() fail {
  pointer_mint([pointer_output(settings_policy)], False)
}

test pointer_lock_never_spends() fail {
  config_pointer.pointer_lock.spend(None, zero, ref(0), placeholder)
}

// --------------------------------------------------------- attack matrix
// Twelve refusals. Names are the ones the off-chain catalogue and the
// "Try to break it" panel cite.

const period_ms = 1_000

const max_spend = 500

fn period_state(period: Int, acc: Int) -> Data {
  let state = SpendingPeriodState { period, acc_spend: acc }
  let data: Data = state
  data
}

fn period_output(lovelace: Int, period: Int, acc: Int) -> Output {
  Output {
    address: from_script(wallet_policy),
    value: assets.from_lovelace(lovelace)
      |> assets.add(wallet_policy, wallet_token, 1),
    datum: InlineDatum(
      wallet_types.WalletDatum { spenders: [Pair(pause_hash, period_state(period, acc))], depositors: [] },
    ),
    reference_script: None,
  }
}

fn period_tx(
  in_lovelace: Int,
  in_period: Int,
  in_acc: Int,
  out_lovelace: Int,
  out_period: Int,
  out_acc: Int,
  lower: Int,
  upper: Int,
) -> Transaction {
  Transaction {
    ..placeholder,
    inputs: [
      Input {
        output_reference: ref(0),
        output: period_output(in_lovelace, in_period, in_acc),
      },
    ],
    outputs: [period_output(out_lovelace, out_period, out_acc)],
    validity_range: interval.between(lower, upper),
  }
}

fn run_period(tx: Transaction) -> Bool {
  validate_withdraw(
    tx,
    Script(wallet_policy),
    wallet_token,
    pause_hash,
    period_ms,
    max_spend,
  )
}

test attack_over_cap() fail {
  // 400 already spent in this period; another 200 would pass 500.
  run_period(period_tx(1_000, 2_000, 400, 800, 2_000, 600, 1_500, 1_900))
}

test attack_unlisted_address() fail {
  let supplier = from_script(k1)
  let stranger_addr = from_script(stranger)
  let tx =
    Transaction {
      ..placeholder,
      outputs: [
        Output {
          address: from_script(wallet_policy),
          value: assets.zero,
          datum: NoDatum,
          reference_script: None,
        },
        Output {
          address: stranger_addr,
          value: assets.from_lovelace(1),
          datum: NoDatum,
          reference_script: None,
        },
      ],
    }
  only_allowed_recipients(tx, Script(wallet_policy), [supplier, supplier])
}

test attack_single_signature() fail {
  withdraw_auth(
    auth_tx([], [pointer_ref(), settings_input(live_config(), 1)], [], [k2]),
  )
}

test attack_inflated_fee() fail {
  fee_within_cap(Transaction { ..placeholder, fee: 5_000_001 }, 5_000_000)
}

test attack_pay_while_paused() fail {
  run_pause(pause_spend(True, stateless()))
}

test apply_officers_after_the_delay() {
  let pending: Data = config([k1, k2, stranger], 2)
  let input_datum =
    SettingsDatum { current: config([k1, k2, k3], 2), next: Some(pending), next_apply: Some(5_000) }
  let applied =
    SettingsDatum { current: pending, next: None, next_apply: None }
  reference_spend(
    Script(pause_hash),
    Script(pause_hash),
    1_000,
    Some(input_datum),
    Apply { out_ix: 0 },
    ref(1),
    Transaction {
      ..placeholder,
      inputs: [settings_input(input_datum, 1)],
      outputs: [settings_output(applied)],
      validity_range: interval.between(5_000, 5_500),
      withdrawals: [Pair(Script(pause_hash), 0)],
    },
    fn(_data) { True },
  )
}

test attack_apply_officers_before_delay() fail {
  let pending: Data = config([k1, k2, stranger], 2)
  let input_datum =
    SettingsDatum { current: config([k1, k2, k3], 2), next: Some(pending), next_apply: Some(5_000) }
  let applied =
    SettingsDatum { current: pending, next: None, next_apply: None }
  reference_spend(
    Script(pause_hash),
    Script(pause_hash),
    1_000,
    Some(input_datum),
    Apply { out_ix: 0 },
    ref(1),
    Transaction {
      ..placeholder,
      inputs: [settings_input(input_datum, 1)],
      outputs: [settings_output(applied)],
      // Lower bound is before next_apply.
      validity_range: interval.between(4_000, 4_500),
      withdrawals: [Pair(Script(pause_hash), 0)],
    },
    fn(_data) { True },
  )
}

test attack_junk_token_deposit() fail {
  let junk = assets.from_lovelace(2_000_000) |> assets.add(other_policy, "junk", 1)
  let tx =
    Transaction {
      ..placeholder,
      inputs: [
        Input {
          output_reference: ref(0),
          output: Output {
            address: from_script(wallet_policy),
            value: nft(wallet_policy, wallet_token),
            datum: NoDatum,
            reference_script: None,
          },
        },
      ],
      outputs: [
        Output {
          address: from_script(wallet_policy),
          value: assets.merge(nft(wallet_policy, wallet_token), junk),
          datum: NoDatum,
          reference_script: None,
        },
      ],
    }
  // Empty allow-list: ada may move, native assets may not.
  only_allowed_assets_moved(tx, Script(wallet_policy), wallet_token, [])
}

test attack_replay_past_period() fail {
  // State is already in the period ending at 3000; a backdated range must not
  // spend against an earlier budget.
  run_period(period_tx(1_000, 3_000, 100, 900, 2_000, 100, 1_100, 1_500))
}

test attack_double_spend_period() fail {
  // Same period, but the continuation pretends the accumulator reset.
  run_period(period_tx(1_000, 2_000, 400, 800, 2_000, 0, 1_500, 1_900))
}

test attack_duplicate_allow_list() fail {
  // Listing the supplier twice does not admit anyone else.
  let supplier = from_script(k1)
  let tx =
    Transaction {
      ..placeholder,
      outputs: [
        Output {
          address: from_script(stranger),
          value: assets.from_lovelace(1),
          datum: NoDatum,
          reference_script: None,
        },
      ],
    }
  only_allowed_recipients(tx, Script(wallet_policy), [supplier, supplier])
}

test attack_nftless_wallet_output() fail {
  let data: Data = 0
  let datum = wallet_types.WalletDatum { spenders: [], depositors: [Pair(pause_hash, data)] }
  let continuation =
    Output {
      address: from_script(wallet_policy),
      value: nft(wallet_policy, wallet_token),
      datum: InlineDatum(datum),
      reference_script: None,
    }
  let stranded =
    Output {
      address: from_script(wallet_policy),
      value: assets.from_lovelace(500_000),
      datum: NoDatum,
      reference_script: None,
    }
  validate_spend_continuation(
    datum,
    nft(wallet_policy, wallet_token),
    from_script(wallet_policy),
    wallet_policy,
    wallet_token,
    Transaction { ..placeholder, outputs: [continuation, stranded] },
  )
}

test attack_period_boundary_cross() fail {
  // A validity range that starts in one period and ends in the next is rejected,
  // so one transaction cannot draw two budgets.
  run_period(period_tx(1_000, 2_000, 0, 900, 3_000, 100, 1_900, 2_100))
}
