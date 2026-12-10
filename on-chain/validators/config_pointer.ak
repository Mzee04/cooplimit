use aiken/builtin.{length_of_bytearray}
use aiken/collection/dict
use aiken/collection/list
use aiken/crypto.{ScriptHash}
use cardano/address.{Script}
use cardano/assets.{PolicyId}
use cardano/transaction.{InlineDatum, OutputReference, Transaction}
use cardano/assets

/// Asset name of the one-shot pointer NFT. The datum it guards is the policy
/// id of Settings #1 (the officer set).
pub const pointer_token = "pointer"

/// One-shot mint of the config pointer.
///
/// `officers_auth` has to name a single Settings instance, and that instance's
/// propose/apply credential is `officers_auth` itself. Those two hashes depend
/// on each other, so the pointer is the indirection: its policy id depends
/// only on `seed` and `lock_hash`, `officers_auth` is parameterised by that
/// policy id, and Settings #1 is parameterised by the `officers_auth` hash.
/// The pointer output locks the Settings #1 policy id (28 bytes) at
/// `pointer_lock`, which never spends, so the binding cannot be rewritten.
validator config_pointer(seed: OutputReference, lock_hash: ScriptHash) {
  mint(_redeemer: Data, policy_id: PolicyId, self: Transaction) {
    expect [Pair(asset_name, amount)] =
      self.mint
        |> assets.tokens(policy_id)
        |> dict.to_pairs()
    expect Some(_seed_input) =
      list.find(self.inputs, fn(input) { input.output_reference == seed })
    let locked =
      list.filter(
        self.outputs,
        fn(output) {
          output.address.payment_credential == Script(lock_hash) && assets.has_nft(
            output.value,
            policy_id,
            pointer_token,
          )
        },
      )
    expect [output] = locked
    expect InlineDatum(raw) = output.datum
    expect policy: ByteArray = raw
    and {
      amount == 1,
      asset_name == pointer_token,
      length_of_bytearray(policy) == 28,
      output.reference_script == None,
    }
  }

  else(_) {
    fail
  }
}

/// The pointer NFT sits here forever.
///
/// This validator must stay free of any spend path. A branch that returned
/// true, even for an "admin", would let that spend rewrite the datum and
/// point `officers_auth` at a different Settings instance. There is no
/// migration redeemer on purpose. Replacing the treasury means deploying a
/// new pointer, not spending this one.
validator pointer_lock {
  spend(_datum: Option<Data>, _redeemer: Data, _input: OutputReference, _self: Transaction) {
    False
  }

  else(_) {
    fail
  }
}
