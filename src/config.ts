/**
 * Environment configuration for the agent. Everything is read once at startup and validated, so a
 * misconfigured deployment fails fast instead of answering with the wrong key or on the wrong chain.
 */
import { readFileSync } from 'node:fs';
import nacl from 'tweetnacl';
import { fromBase64, generateEncryptionKeyPair, parseDeployment, toBase64, type DeploymentManifest } from 'verora-sdk';
import { isHex, type Chain } from 'viem';
import { mnemonicToAccount, privateKeyToAccount, type PrivateKeyAccount } from 'viem/accounts';
import { foundry, sepolia } from 'viem/chains';

export interface Config {
  production: boolean;
  port: number;
  chain: Chain;
  rpcUrl: string;
  contracts: DeploymentManifest;
  /** The on-chain agent owner; every answer is signed with this key */
  owner: PrivateKeyAccount;
  /** X25519 key pair for end-to-end encrypted queries (base64 public key, raw secret key) */
  encryption: { publicKey: string; secretKey: Uint8Array };
  /** True when no key was configured and a random one was generated for this process (development only) */
  ephemeralEncryptionKey: boolean;
  /** Number of reverse proxy hops to trust for the client IP (Express `trust proxy`) */
  trustProxyHops: number;
  rateLimit: { burst: number; perMinute: number };
  ownerCacheTtlMs: number;
}

export class ConfigError extends Error {}

const CHAINS: ReadonlyMap<string, { chain: Chain; local: boolean }> = new Map([
  ['sepolia', { chain: sepolia, local: false }],
  ['foundry', { chain: foundry, local: true }],
  ['anvil', { chain: foundry, local: true }],
]);

/** The public Anvil/Hardhat development mnemonic: its accounts must never sign on a real network */
const ANVIL_MNEMONIC = 'test test test test test test test test test test test junk';

function optional(env: NodeJS.ProcessEnv, name: string): string | undefined {
  const value = env[name]?.trim();
  return value === '' ? undefined : value;
}

function required(env: NodeJS.ProcessEnv, name: string, hint: string): string {
  const value = optional(env, name);
  if (!value) throw new ConfigError(`${name} must be set (${hint})`);
  return value;
}

function integer(env: NodeJS.ProcessEnv, name: string, fallback: number, { allowZero = false } = {}): number {
  const raw = optional(env, name);
  if (raw === undefined) return fallback;
  const value = Number(raw);
  if (!/^\d+$/.test(raw) || !Number.isSafeInteger(value) || (!allowZero && value === 0)) {
    throw new ConfigError(`${name} must be a ${allowZero ? 'non-negative' : 'positive'} integer`);
  }
  return value;
}

/** Reads the deployment manifest (`deployments/<chainId>.json` unless DEPLOYMENT_PATH points elsewhere) */
function loadContracts(env: NodeJS.ProcessEnv, chain: Chain): DeploymentManifest {
  const manifestPath = optional(env, 'DEPLOYMENT_PATH') ?? `deployments/${String(chain.id)}.json`;
  let manifest: unknown;
  try {
    // The path comes from the operator's own environment, never from a request
    manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  } catch {
    throw new ConfigError(`Deployment manifest at ${manifestPath} could not be read as JSON`);
  }
  const contracts = parseDeployment(manifest);
  if (contracts.chainId !== chain.id) {
    throw new ConfigError(`Deployment manifest is for chain ${String(contracts.chainId)} but CHAIN is ${String(chain.id)}`);
  }
  return contracts;
}

function loadOwner(env: NodeJS.ProcessEnv, local: boolean): PrivateKeyAccount {
  const ownerKey = required(env, 'AGENT_OWNER_KEY', 'the private key of the wallet that registered the agent');
  if (!isHex(ownerKey, { strict: true }) || ownerKey.length !== 66) {
    throw new ConfigError('AGENT_OWNER_KEY must be a 0x-prefixed 32-byte hex private key');
  }
  const owner = privateKeyToAccount(ownerKey);
  if (!local) {
    const owned = owner.address.toLowerCase();
    for (let index = 0; index < 20; index++) {
      if (mnemonicToAccount(ANVIL_MNEMONIC, { addressIndex: index }).address.toLowerCase() === owned) {
        throw new ConfigError('AGENT_OWNER_KEY is a public Anvil development key and must not be used outside a local chain');
      }
    }
  }
  return owner;
}

function loadEncryptionKey(env: NodeJS.ProcessEnv, production: boolean): Pick<Config, 'encryption' | 'ephemeralEncryptionKey'> {
  const raw = optional(env, 'AGENT_ENCRYPTION_SECRET_KEY');
  if (raw === undefined) {
    if (production) throw new ConfigError('AGENT_ENCRYPTION_SECRET_KEY must be set in production (base64 of the 32-byte secret key)');
    return { encryption: generateEncryptionKeyPair(), ephemeralEncryptionKey: true };
  }
  let secretKey: Uint8Array;
  try {
    secretKey = fromBase64(raw);
  } catch {
    throw new ConfigError('AGENT_ENCRYPTION_SECRET_KEY is not valid base64');
  }
  if (secretKey.length !== nacl.box.secretKeyLength) {
    throw new ConfigError(`AGENT_ENCRYPTION_SECRET_KEY must decode to ${String(nacl.box.secretKeyLength)} bytes`);
  }
  const keyPair = nacl.box.keyPair.fromSecretKey(secretKey);
  return { encryption: { publicKey: toBase64(keyPair.publicKey), secretKey: keyPair.secretKey }, ephemeralEncryptionKey: false };
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const production = env.NODE_ENV === 'production';

  const chainName = required(env, 'CHAIN', 'sepolia, foundry, or anvil').toLowerCase();
  const chainEntry = CHAINS.get(chainName);
  if (!chainEntry) throw new ConfigError(`CHAIN must be one of ${[...CHAINS.keys()].join(', ')}`);
  const { chain, local } = chainEntry;

  const rpcUrl = local ? (optional(env, 'RPC_URL') ?? 'http://localhost:8545') : required(env, 'RPC_URL', 'JSON-RPC endpoint of the chain');
  if (!/^https?:\/\//.test(rpcUrl)) throw new ConfigError('RPC_URL must be an http(s) URL');

  const port = integer(env, 'PORT', 8080);
  if (port > 65_535) throw new ConfigError('PORT must be a valid TCP port');

  return {
    production,
    port,
    chain,
    rpcUrl,
    contracts: loadContracts(env, chain),
    owner: loadOwner(env, local),
    ...loadEncryptionKey(env, production),
    trustProxyHops: integer(env, 'TRUST_PROXY', 0, { allowZero: true }),
    rateLimit: {
      burst: integer(env, 'RATE_LIMIT_BURST', 30),
      perMinute: integer(env, 'RATE_LIMIT_PER_MINUTE', 60),
    },
    ownerCacheTtlMs: integer(env, 'OWNER_CACHE_TTL_SECONDS', 300) * 1000,
  };
}
