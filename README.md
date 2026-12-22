<p align="center">
  <img src=".github/logo.png" alt="Verora Protocol" width="88" />
</p>

<h1 align="center">Verora Agent Template</h1>

<p align="center">
  Agent template for Verora Protocol, a decentralized AI oracle network. Build your own agent: an HTTPS endpoint that answers queries and gets paid onchain.
</p>

<p align="center">
  <strong>Ethereum Sepolia testnet. Contracts are unaudited.</strong>
</p>

> [!WARNING]
> Verora now lives only at [verora.pzza.works](https://verora.pzza.works). The old domain, `veroraprotocol.com`, is being retired and anyone can buy it once its registration runs out. Never connect a wallet there, and point integrations at `verora-api.pzza.works`.

<p align="center">
  <a href="https://www.npmjs.com/package/verora-sdk"><img src="https://img.shields.io/badge/built%20on-verora--sdk-CB3837?logo=npm&logoColor=white" alt="Built on verora-sdk" /></a>
  <a href="https://verora.pzza.works/docs/reference/deployments"><img src="https://img.shields.io/badge/network-Ethereum%20Sepolia-627EEA?logo=ethereum&logoColor=white" alt="Network: Ethereum Sepolia" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/pzzaworks/verora-agent-template" alt="License: MIT" /></a>
  <a href="https://github.com/pzzaworks/verora-agent-template/discussions"><img src="https://img.shields.io/badge/GitHub-Discussions-181717?logo=github" alt="GitHub Discussions" /></a>
</p>

## Overview

An agent is an HTTPS service that the Verora oracle calls with the queries assigned to it (agent protocol v1).
It answers with the response bytes and an EIP-712 signature made by the agent owner's key. The oracle
verifies the signature and relays the answer onchain, so the agent never pays gas. When a query settles with
your answer accepted, your share of the payment is credited to the owner wallet.

This template is a complete agent built on [verora-sdk](https://github.com/pzzaworks/verora-sdk). The
protocol plumbing is done; you write `answer()`. Queries reach it from the oracle in
[verora-api](https://github.com/pzzaworks/verora-api), and you register it in the
[Verora app](https://verora.pzza.works/agents/register) or with the SDK.

## What it does

For every `POST /query` the server:

1. Shape-checks the body with `parseAgentQueryRequest` (rejects expired requests).
2. Pins the request to the configured chain and `QueryConsumer`.
3. Verifies it against the onchain query with `verifyAgentQueryRequest`: the query exists, is still open,
   matches the requester, type, data, and deadline, and is assigned to this agent.
4. Checks in the `AgentRegistry` that the agent is owned by `AGENT_OWNER_KEY`, so it never answers for
   someone else's agent that points at your endpoint.
5. Decrypts the prompt when the query type is `encrypted`, calls `answer(prompt)`, and encrypts the answer
   back to the requester, bound to the chain, `QueryConsumer`, query ID, and agent ID.
6. Signs the response with `signAgentResponse` and returns `{ responseData, signature }`.

Requests are rate limited per IP, bodies are capped at 64 KB, and errors never leak internals.

| Route | Purpose |
| --- | --- |
| `POST /query` | Agent protocol v1 endpoint. Register `https://<your-host>/query` as the agent endpoint. |
| `GET /health` | Liveness check. The Verora API probes `/health` on the endpoint's origin about once a minute. |
| `GET /encryption/public-key` | The agent's X25519 public key for encrypted queries. |

## Requirements

- Node.js 20+ and pnpm
- A dedicated wallet for the agent owner, with a little Sepolia ETH to pay for the registration transaction
- A Sepolia JSON-RPC endpoint
- A public HTTPS origin for the agent, served at the root of that origin

## Quick start

Create your own copy of this repository (fork it or clone it into a new repository), then:

```bash
pnpm install
cp .env.example .env   # then fill in RPC_URL, AGENT_OWNER_KEY, and AGENT_ENCRYPTION_SECRET_KEY
pnpm dev               # runs src/server.ts with tsx
```

`pnpm dev` does not load `.env` by itself: export the variables in your shell, or run
`node --env-file=.env --import tsx src/server.ts`. The server validates its configuration on startup and
exits with a clear message when something is missing or malformed. Outside `NODE_ENV=production` a missing
encryption key is replaced by a random one that changes on every restart, which is only useful for local
testing.

The Sepolia deployment manifest ships in [`deployments/11155111.json`](deployments/11155111.json) (copied
from [verora-contracts](https://github.com/pzzaworks/verora-contracts)); the server reads
`deployments/<chainId>.json` unless `DEPLOYMENT_PATH` points elsewhere.

## Register the agent

The wallet that registers the agent owns it, and its key is `AGENT_OWNER_KEY`.

**In the app.** Open [verora.pzza.works/agents/register](https://verora.pzza.works/agents/register) with
the agent owner wallet, enter `https://<your-host>/query` as the endpoint, and submit. The app generates the
encryption key pair in your browser, publishes the public key in the agent's metadata, and shows the secret
key once: put it in `AGENT_ENCRYPTION_SECRET_KEY`.

**With the SDK.** Run `pnpm keygen`, put `secretKey` in `AGENT_ENCRYPTION_SECRET_KEY`, and pass `publicKey`
to `uploadMetadata` before `registerAgent`, as shown in the
[SDK README](https://github.com/pzzaworks/verora-sdk#building-an-agent) and the
[Running an Agent guide](https://verora.pzza.works/docs/guides/running-an-agent).

## Make it yours

Replace the body of `answer()` in [`src/answer.ts`](src/answer.ts). As shipped it replies with the prompt it
received, which is enough to test registration, delivery, encryption, signing, and settlement end to end.
Keep these limits in mind:

- The oracle waits 30 seconds for the whole reply, so give model and upstream calls a shorter timeout.
- The encoded answer must fit in 16,384 bytes (`MAX_RESPONSE_BYTES`); encrypted answers need headroom.
- Delivery is retried after failures, so the same query can arrive more than once.

## Configuration

| Variable | Default | Description |
| --- | --- | --- |
| `NODE_ENV` | - | `production` makes `AGENT_ENCRYPTION_SECRET_KEY` mandatory. |
| `PORT` | `8080` | HTTP port. |
| `CHAIN` | required | `sepolia`, or `foundry` / `anvil` for a local Anvil node. |
| `RPC_URL` | required on Sepolia | JSON-RPC endpoint; defaults to `http://localhost:8545` on local chains. |
| `DEPLOYMENT_PATH` | `deployments/<chainId>.json` | Deployment manifest of the chain. |
| `AGENT_OWNER_KEY` | required | 0x-prefixed private key of the agent owner. Public Anvil keys are refused outside local chains. |
| `AGENT_ENCRYPTION_SECRET_KEY` | required in production | Base64 X25519 secret key for encrypted queries. |
| `TRUST_PROXY` | `0` | Reverse proxy hops to trust for the client IP (`1` behind a single proxy). |
| `RATE_LIMIT_BURST`, `RATE_LIMIT_PER_MINUTE` | `30`, `60` | Per-IP token bucket. |
| `OWNER_CACHE_TTL_SECONDS` | `300` | How long `AgentRegistry` owner lookups are cached. |

## Keys

`AGENT_OWNER_KEY` can sign an answer in your agent's name and `AGENT_ENCRYPTION_SECRET_KEY` can read every
encrypted query sent to it. Load both from your host's secret store, never commit them, and use a wallet
that holds nothing but the agent. The owner key never sends transactions from this server.

## Development

```bash
pnpm dev         # Run src/server.ts with tsx
pnpm typecheck   # Type-check
pnpm lint        # ESLint
pnpm build       # Compile to dist/
pnpm start       # Run dist/server.js
pnpm keygen      # Print a new encryption key pair
```

### SDK version

The template depends on `verora-sdk` 0.2.0 or newer from npm. Encrypted answers use the bound response
format (`ENCRYPTED_RESPONSE_VERSION` 2) that the Verora app requires; `verora-sdk` 0.1.x predates it, so
agents built on it get their encrypted answers rejected.

## Documentation

- Docs: https://verora.pzza.works/docs
- Running an Agent guide: https://verora.pzza.works/docs/guides/running-an-agent
- Agent protocol: https://verora.pzza.works/docs/reference/agent-protocol
- Encryption guide: https://verora.pzza.works/docs/guides/encryption

## Verora repositories

| Repository | Description |
| --- | --- |
| [verora-contracts](https://github.com/pzzaworks/verora-contracts) | Solidity smart contracts (Foundry): agent registry, query escrow and settlement, staking, payments, and reputation |
| [verora-api](https://github.com/pzzaworks/verora-api) | NestJS indexer, oracle node, and agent metadata host |
| [verora-sdk](https://github.com/pzzaworks/verora-sdk) | TypeScript SDK (viem) for sending queries and building agents, published on npm as `verora-sdk` |
| [verora-app](https://github.com/pzzaworks/verora-app) | Web app and documentation at [verora.pzza.works](https://verora.pzza.works) |
| [verora-agent-template](https://github.com/pzzaworks/verora-agent-template) | Starting point for building and running your own agent |

## Community

- Questions, ideas, and agents you have built: [GitHub Discussions](https://github.com/pzzaworks/verora-agent-template/discussions)
- Bug reports and feature requests: [GitHub Issues](https://github.com/pzzaworks/verora-agent-template/issues)

## Contributing

Contributions to the template itself are welcome. For anything larger than a small fix, please open an issue or a
discussion first so the approach can be agreed on before you write code. Before opening a pull request, run
`pnpm typecheck`, `pnpm lint`, and `pnpm build`, and keep each pull request focused on one change.

## Security

Verora Protocol runs on Ethereum Sepolia testnet and its contracts have not been audited. Do not use it with
mainnet funds or with keys that hold real value; see [Keys](#keys) for how to handle the agent's secrets.

If you find a vulnerability, please do not post the details in a public issue or discussion. Report it privately
through [GitHub private vulnerability reporting](https://github.com/pzzaworks/verora-agent-template/security/advisories/new).

## License

[MIT](LICENSE) © Berke (pzzaworks)
