use cardano/address.{Credential, Script}
use cardano/assets.{AssetName, PolicyId}
use cardano/certificate.{Certificate}
use cardano/transaction.{Transaction}
use contracts_library/smart_wallet/withdrawal
use protocol_settings

/// Spender that refuses every wallet `Spend` while Settings #2 says the
/// treasury is paused. Stateless (`Data` must stay `0`). The pause flag is
/// read from a reference input; it is not taken from the redeemer.
///
/// Resuming is a Settings #2 apply, which has its own delay. Paying is
/// impossible in between: this script runs on every spend.
validator pause_gate(
  wallet: Credential,
  wallet_token_name: AssetName,
  settings_policy: PolicyId,
  settings_token_name: AssetName,
) {
  publish(_redeemer: Data, certificate: Certificate, self: Transaction) {
    withdrawal.reference_publish(
      certificate,
      self,
      wallet,
      wallet_token_name,
      withdrawal.Spender,
      withdrawal.stateless_data_valid,
    )
  }

  withdraw(_redeemer: Data, account: Credential, self: Transaction) {
    expect Script(own_hash) = account
    withdrawal.reference_withdraw(
      self,
      wallet,
      wallet_token_name,
      own_hash,
      withdrawal.Spender,
      fn(tx) {
        let settings =
          protocol_settings.read(tx, settings_policy, settings_token_name)
        !settings.pause_protocol
      },
    )
  }

  else(_) {
    fail
  }
}
