import { afterEach, describe, expect, it } from "vitest";

import { createProvider, isRetryableTopup, loadEnv, retryTopup } from "./node.js";

const ENV_KEYS = [
  "CARDANO_NETWORK",
  "INDEXER_URL",
  "BLOCKFROST_PROJECT_ID",
  "KOIOS_TOKEN",
  "KOIOS_API_KEY",
  "DEMETER_API_KEY",
  "MNEMONIC",
  "OFFICER1_MNEMONIC",
  "OFFICER2_MNEMONIC",
  "OFFICER3_MNEMONIC",
  "SUPPLIER_ADDRESSES",
  "YACI_ADMIN_URL",
] as const;

function authorizationHeader(provider: object): string | undefined {
  const axios = (provider as { _axiosInstance?: { defaults?: { headers?: unknown } } })._axiosInstance;
  const headers = axios?.defaults?.headers as
    | { Authorization?: unknown; get?: (name: string) => unknown; common?: { Authorization?: unknown } }
    | undefined;
  const fromGet = typeof headers?.get === "function" ? headers.get("Authorization") : undefined;
  const value = headers?.Authorization ?? headers?.common?.Authorization ?? fromGet;
  return typeof value === "string" ? value : undefined;
}

describe("provider selection", () => {
  const saved = new Map<string, string | undefined>();

  afterEach(() => {
    for (const key of ENV_KEYS) {
      const previous = saved.get(key);
      if (previous === undefined) delete process.env[key];
      else process.env[key] = previous;
    }
    saved.clear();
  });

  function isolateEnv(values: Record<string, string>) {
    for (const key of ENV_KEYS) {
      saved.set(key, process.env[key]);
      delete process.env[key];
    }
    Object.assign(process.env, values);
  }

  it("uses public Koios with no Authorization header when no API key is set", () => {
    isolateEnv({ CARDANO_NETWORK: "preprod", MNEMONIC: "abandon abandon abandon" });
    const loaded = loadEnv(["/tmp/cooplimit-no-such-env"]);
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) return;
    expect(loaded.env.provider).toEqual({ kind: "koios", token: "", network: "preprod" });

    const provider = createProvider(loaded.env.provider);
    expect(provider.constructor.name).toBe("KoiosProvider");
    expect(authorizationHeader(provider)).toBeUndefined();
  });

  it("sends a Bearer token only when a Koios token is configured", () => {
    const provider = createProvider({ kind: "koios", token: "real-token", network: "preprod" });
    expect(authorizationHeader(provider)).toBe("Bearer real-token");
  });
});

describe("devnet faucet", () => {
  it("retries a faucet 500 and does not retry a permanent error", async () => {
    const faucet = new Error(
      '{"data":{"adaAmount":10000,"status":false,"message":"Topup failed"},"status":500}',
    );
    expect(isRetryableTopup(faucet)).toBe(true);
    let calls = 0;
    await retryTopup(
      async () => {
        calls += 1;
        if (calls < 3) throw faucet;
      },
      { pause: async () => undefined },
    );
    expect(calls).toBe(3);

    await expect(retryTopup(async () => {
      throw new Error("the address is not a bech32 address");
    }, { attempts: 4, pause: async () => undefined })).rejects.toThrow(/bech32/);
  });
});
