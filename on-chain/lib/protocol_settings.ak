use cardano/assets.{AssetName, PolicyId}
use cardano/transaction.{Transaction}
use contracts_library/settings/utils.{get_settings_datum}

// Reads the pause flag from a contracts-library Settings UTxO. The Settings
// validator itself is not compiled here: it ships precompiled in
// `@contracts-library/meshjs`. Settings #2 stores this record as `current`.
// A single-field record encodes as `Constr(0, [_])`, which is the shape
// `settings_typed` accepts. WalletConfig does not fit that shape (two
// fields), so the officer set lives in the untyped settings validator.

/// Emergency-brake flag stored in Settings #2.
pub type ProtocolSettings {
  pause_protocol: Bool,
}

/// Read `ProtocolSettings` from the reference input that holds the settings
/// NFT. Fails if that input is missing or the datum is a different shape.
/// `settings_policy` and `settings_token_name` must be validator parameters.
pub fn read(
  tx: Transaction,
  settings_policy: PolicyId,
  settings_token_name: AssetName,
) -> ProtocolSettings {
  let datum = get_settings_datum(tx, settings_policy, settings_token_name)
  expect settings: ProtocolSettings = datum.current
  settings
}
