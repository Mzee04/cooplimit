use aiken/collection/list
use cardano/address.{Credential}
use cardano/assets.{AssetName, PolicyId, has_nft_strict}
use cardano/certificate.{Certificate, RegisterCredential}
use cardano/transaction.{InlineDatum, Input, Output, Transaction}
use contracts_library/settings/types.{SettingsDatum}
use contracts_library/smart_wallet/checks
use contracts_library/smart_wallet/types as wallet_types
use config_pointer.{pointer_token}

/// Withdraw-0 credential for the coop's officers.
///
/// It passes only when at least `threshold` of the *current* `WalletConfig`
/// members have signed. The config is Settings #1, found via the config
/// pointer (so this script can also be Settings #1's own propose/apply
/// credential without a hash cycle).
///
/// Which UTxO is read:
/// - the spent input, when Settings #1 is being proposed or applied (the
///   pre-state `current`, so the officers in seat authorize the change);
/// - otherwise a reference input (wallet admin, pause);
/// - otherwise an output (the launch transaction, where the NFT is born).
///
/// Registration is accepted once and unregistration is refused, so the stake
/// credential cannot be pulled out from under the treasury.
validator officers_auth(pointer_policy: PolicyId) {
  publish(_redeemer: Data, certificate: Certificate, _self: Transaction) {
    when certificate is {
      RegisterCredential { .. } -> True
      _ -> False
    }
  }

  withdraw(_redeemer: Data, _account: Credential, self: Transaction) {
    let settings_policy = read_pointer(self, pointer_policy)
    let output = find_settings(self, settings_policy)
    expect InlineDatum(raw) = output.datum
    expect settings: SettingsDatum = raw
    expect config: wallet_types.WalletConfig = settings.current
    checks.members_signed(
      config.members,
      config.threshold,
      self.extra_signatories,
    )
  }

  else(_) {
    fail
  }
}

/// Settings #1 policy id stored as the pointer's inline datum.
fn read_pointer(self: Transaction, pointer_policy: PolicyId) -> PolicyId {
  let output = find_nft(self, pointer_policy, pointer_token)
  expect InlineDatum(raw) = output.datum
  expect policy: ByteArray = raw
  policy
}

/// The Settings NFT output: spent input, then reference input, then output.
fn find_settings(self: Transaction, settings_policy: PolicyId) -> Output {
  find_nft(self, settings_policy, "settings")
}

fn find_nft(self: Transaction, policy: PolicyId, name: AssetName) -> Output {
  when find_in(self.inputs, policy, name) is {
    Some(output) -> output
    None ->
      when find_in(self.reference_inputs, policy, name) is {
        Some(output) -> output
        None -> {
          expect Some(output) =
            list.find(
              self.outputs,
              fn(output) { has_nft_strict(output.value, policy, name) },
            )
          output
        }
      }
  }
}

fn find_in(inputs: List<Input>, policy: PolicyId, name: AssetName) -> Option<Output> {
  when
    list.find(
      inputs,
      fn(input) { has_nft_strict(input.output.value, policy, name) },
    )
  is {
    Some(input) -> Some(input.output)
    None -> None
  }
}
