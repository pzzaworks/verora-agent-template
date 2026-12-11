/**
 * A Verora Protocol agent served over agent protocol v1.
 *
 * The Verora oracle POSTs each query assigned to this agent to `POST /query`. Every request is
 * shape-checked with `parseAgentQueryRequest`, pinned to the configured chain and QueryConsumer, verified
 * against the on-chain query with `verifyAgentQueryRequest`, checked against the agent's on-chain owner,
 * and only then answered by `answer()` and signed with `signAgentResponse`. The oracle relays the signed
 * answer onchain, so the agent never pays gas.
 */
import express, { type NextFunction, type Request, type Response } from 'express';
import {
  AgentProtocolError,
  EncryptionError,
  MAX_RESPONSE_BYTES,
  agentRegistryAbi,
  decodeText,
  decryptQuery,
  encodeText,
  encryptResponse,
  parseAgentQueryRequest,
  signAgentResponse,
  verifyAgentQueryRequest,
  type AgentQueryRequest,
} from 'verora-sdk';
import { createPublicClient, http, isAddressEqual, size, type Address, type Hex } from 'viem';
import { answer } from './answer.js';
import { ConfigError, loadConfig, type Config } from './config.js';
import { RateLimiter } from './rate-limit.js';

const ENCRYPTED_QUERY_TYPE = 'encrypted';
const MAX_CACHED_OWNERS = 1_000;

function log(level: 'info' | 'warn' | 'error', message: string, fields: Record<string, unknown> = {}): void {
  const line = JSON.stringify({ level, time: new Date().toISOString(), message, ...fields });
  if (level === 'error') console.error(line);
  else console.log(line);
}

function describe(error: unknown): string {
  return error instanceof Error ? `${error.name}: ${error.message}` : String(error);
}

let config: Config;
try {
  config = loadConfig();
} catch (error) {
  log('error', 'Invalid configuration', { error: error instanceof ConfigError ? error.message : describe(error) });
  process.exit(1);
}

const publicClient = createPublicClient({ chain: config.chain, transport: http(config.rpcUrl) });
const limiter = new RateLimiter(config.rateLimit);

/** Agent owners change rarely, so registry lookups are cached for OWNER_CACHE_TTL_SECONDS */
const ownerCache = new Map<string, { owner: Address; expiresAt: number }>();
async function agentOwner(agentId: Hex): Promise<Address> {
  const key = agentId.toLowerCase();
  const cached = ownerCache.get(key);
  if (cached && cached.expiresAt > Date.now()) return cached.owner;

  const info = await publicClient.readContract({
    address: config.contracts.agentRegistry,
    abi: agentRegistryAbi,
    functionName: 'getAgent',
    args: [agentId],
  });
  ownerCache.delete(key);
  if (ownerCache.size >= MAX_CACHED_OWNERS) {
    const oldest = ownerCache.keys().next();
    if (!oldest.done) ownerCache.delete(oldest.value);
  }
  ownerCache.set(key, { owner: info.owner, expiresAt: Date.now() + config.ownerCacheTtlMs });
  return info.owner;
}

/**
 * Produces the response bytes: the answer, sealed for the requester when the query is encrypted.
 * An encrypted answer is bound to the verified request's chain, QueryConsumer, query, and agent.
 */
async function respond(request: AgentQueryRequest): Promise<Hex> {
  if (request.queryType === ENCRYPTED_QUERY_TYPE) {
    const { prompt, replyPublicKey } = decryptQuery(request.queryData, config.encryption.secretKey);
    return encryptResponse(await answer(prompt), replyPublicKey, request);
  }
  return encodeText(await answer(decodeText(request.queryData)));
}

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', config.trustProxyHops);

// The Verora API probes GET /health on the origin of the registered endpoint; any 2xx counts as healthy
app.get('/health', (_req: Request, res: Response) => {
  res.json({ status: 'ok', chainId: config.chain.id });
});

app.use((req: Request, res: Response, next: NextFunction) => {
  const retryAfter = limiter.take(req.ip ?? 'unknown');
  if (retryAfter > 0) {
    res.setHeader('retry-after', String(retryAfter));
    res.status(429).json({ error: 'Too many requests' });
    return;
  }
  next();
});

app.use(express.json({ limit: '64kb' }));

app.get('/encryption/public-key', (_req: Request, res: Response) => {
  res.json({ publicKey: config.encryption.publicKey, algorithm: 'X25519-XSalsa20-Poly1305' });
});

app.post('/query', async (req: Request, res: Response) => {
  try {
    const request = parseAgentQueryRequest(req.body);
    // Cheap local pin before any RPC work; verifyAgentQueryRequest re-checks both against the chain
    if (request.chainId !== config.chain.id || !isAddressEqual(request.queryConsumer, config.contracts.queryConsumer)) {
      res.status(400).json({ error: 'Request targets a different chain or QueryConsumer' });
      return;
    }
    // Throws AgentRequestRejectedError unless this is a real, open query assigned to this agent
    await verifyAgentQueryRequest(publicClient, config.contracts, request);

    // Anyone can register an agent with this endpoint; only answer for agents this key owns
    const owner = await agentOwner(request.agentId);
    if (!isAddressEqual(owner, config.owner.address)) {
      res.status(403).json({ error: 'This endpoint does not answer for that agent' });
      return;
    }

    const responseData = await respond(request);
    if (size(responseData) > MAX_RESPONSE_BYTES) {
      log('error', 'Answer exceeds the response size limit', { queryId: request.queryId, bytes: size(responseData) });
      res.status(500).json({ error: 'Answer too large' });
      return;
    }

    const signed = await signAgentResponse({ signer: config.owner, request, responseData });
    log('info', 'Answered query', { queryId: request.queryId, agentId: request.agentId });
    res.json(signed);
  } catch (error) {
    if (error instanceof EncryptionError) {
      log('warn', 'Rejected encrypted query', { error: describe(error) });
      res.status(400).json({ error: 'Encrypted query could not be decrypted by this agent' });
      return;
    }
    if (error instanceof AgentProtocolError) {
      // SDK protocol errors carry safe, fixed messages (no internals), so they can be returned as-is
      log('warn', 'Rejected query', { error: describe(error) });
      res.status(400).json({ error: error.message });
      return;
    }
    log('error', 'Failed to answer query', { error: describe(error) });
    res.status(500).json({ error: 'Internal error' });
  }
});

app.use((_req: Request, res: Response) => {
  res.status(404).json({ error: 'Not found' });
});

// Body parser failures carry a 4xx status; everything else is logged and hidden behind a generic 500
app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
  const status = typeof error === 'object' && error !== null && 'status' in error ? Number(error.status) : 500;
  if (status === 413) {
    res.status(413).json({ error: 'Request body too large' });
    return;
  }
  if (status >= 400 && status < 500) {
    res.status(400).json({ error: 'Invalid request body' });
    return;
  }
  log('error', 'Unhandled error', { error: describe(error) });
  res.status(500).json({ error: 'Internal error' });
});

const server = app.listen(config.port, () => {
  log('info', 'Agent listening', {
    port: config.port,
    chainId: config.chain.id,
    queryConsumer: config.contracts.queryConsumer,
    owner: config.owner.address,
    publicKey: config.encryption.publicKey,
  });
  if (config.ephemeralEncryptionKey) {
    log('warn', 'DEVELOPMENT ONLY: no encryption key configured, using a random key that changes on every restart');
  }
});

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => server.close(() => process.exit(0)));
}
