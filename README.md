# Aevum Subscriptions

Recurring subscription payments in **tUSD8** on **QDay Aevum testnet** (chain `44005`) — built for **Aevum Builder Challenge #1** (QDay × DoraHacks).

A merchant creates a plan (price per period, billing period, optional free trial). A subscriber pays the first period, then gets charged exactly the plan price once per period until they cancel. A keeper bot collects renewals automatically; the merchant withdraws what they earned. Every payment settles on Aevum testnet, in tUSD8.

**Status (2026-12-06):** contracts + web app + keeper are built and verified end-to-end on a local fork of Aevum with the real tUSD8. Testnet deployment is ready to run — it needs test tokens first (see [Get test tokens](#get-test-tokens)).

## Why subscriptions

The crowded answers in this challenge are invoices (~74 public repos), escrow (~44) and spending caps / session keys (~40). Recurring billing is the payment flow the real world actually runs on — SaaS, newsletters, memberships, creators — and it exercises everything the challenge asks for: a real tUSD8 payment flow, gasless signing, a keeper, and trust controls (bounded approvals, per-period caps, signed nonces).

## Quickstart (5 minutes, no funds needed)

You need [Node 22+](https://nodejs.org), [pnpm](https://pnpm.io/installation) and [Foundry](https://book.getfoundry.sh/getting-started/installation) (`foundryup`).

```bash
git clone <this repo>
cd aevum-subscriptions
make install          # Solidity libs + JS packages
make check            # build, Shanghai opcode check, unit tests, fork tests, typecheck
```

Run the whole app against a **local copy of Aevum**, with the real tUSD8 and free test balances:

```bash
# terminal 1: local copy of Aevum testnet on 127.0.0.1:8555 (chain 440050)
make fork

# terminal 2: deploy SubscriptionManager and give yourself test money
make deploy-fork                      # prints the SubscriptionManager address
make deal TO=<your wallet address>    # 100 tUSD8 + 10 tQDAY, on the fork only

cp web/.env.example web/.env.local
#   NEXT_PUBLIC_NETWORKS=fork,aevum
#   NEXT_PUBLIC_SUBSCRIPTION_FORK=<address from deploy-fork>
#   RELAYER_PRIVATE_KEY=<a test key>   (optional: enables gasless mode)
make dev                              # http://localhost:3000
```

Use the **Local fork / Aevum testnet** switcher in the app's header. The first time you pick the fork, your wallet offers to add "Aevum fork (local)" as a new network; after that, switching is one click and your real testnet network stays untouched.

## How it works

```
merchant ── createPlan(name, price, period, trial) ──► SubscriptionManager
subscriber ── subscribe(planId) ──► first period charged (or free trial starts)
keeper / relayer ── charge(subscriptionId) ──► exactly `price`, once per period
subscriber ── cancel(subscriptionId) ──► no further charges
merchant ── withdraw() ──► everything earned, across all plans
```

**Two ways to pay every period:**

| | Standard | Gasless (EIP-3009) |
|---|---|---|
| First period | `approve(manager, price × N)` + `subscribe()` | Sign, relayer submits `subscribeWithAuthorization()` |
| Renewal | Keeper calls `charge()` from the allowance | Sign, relayer submits `chargeWithAuthorization()` |
| Subscriber gas | Yes (tQDAY) | No — the relayer pays |
| Approval | Bounded: price × 1–12 periods, never unlimited | No approval at all |

The signed nonce is `authorizationNonce(subscriber, planId, periodIndex)` — it binds the signature to one subscriber, one plan and one exact period. The contract enforces a signature window of at most 1 hour (the authorization must expire within an hour of submission). See [SECURITY.md](SECURITY.md).

**Renewal rules:** a charge is only possible inside the payment window (`nextDue` … `nextDue + 7 days` grace). Past the grace window the subscription lapses — no more charges; the subscriber re-subscribes to restart. Pausing a plan stops new sign-ups and renewals.

## Layout

```
contracts/
  src/SubscriptionManager.sol   # the contract
  src/mocks/MockUSD8.sol        # local stand-in for tUSD8 (anvil only)
  test/SubscriptionManager.t.sol# 36 unit tests
  test/fork/AevumFork.t.sol     # 4 tests against the real tUSD8 on a fork
  script/Deploy.s.sol           # deploys to anvil / fork / Aevum testnet
packages/aevum/                 # chain config, ABIs, EIP-3009 + chunked-log helpers
web/                            # Next.js app: Plans, My subscriptions, Activity, Docs
keeper/                         # keeper bot (Node + viem): collects due renewals
examples/                       # gasless subscribe + event reading scripts
```

## Network details

| | |
|---|---|
| Chain | QDay Aevum Testnet, chain ID **44005** |
| RPC | https://rpc-test.qday.info (HTTPS only, no WebSocket) |
| Explorer | https://explorer-test.qday.info |
| Gas token | tQDAY, ~1 gwei; use legacy (type 0) transactions |
| tUSD8 | `0x456569838f1d43009A91ebA4263147Afd7233483`, 6 decimals, EIP-2612 + EIP-3009, EIP-712 domain name "tUSD8" version "2" |
| EVM | Shanghai — compile with `evm_version = "shanghai"` |

Things that differ from Ethereum: Shanghai EVM (no Cancun opcodes), `eth_getLogs` caps at 1,000 blocks per call (use `getLogsChunked`), no WebSocket RPC, and explorer contract verification is currently unavailable — link the repo and the exact deployment instead.

## Deploy to Aevum testnet

```bash
# fresh test-only wallet, encrypted keystore (never commit it)
cast wallet new ~/.foundry/keystores aevum-deployer

# deploy with the keystore (legacy transactions)
make deploy-aevum ACCOUNT=aevum-deployer

# point the web app at it
# NEXT_PUBLIC_SUBSCRIPTION_AEVUM=<address from deploy-aevum>
# NEXT_PUBLIC_DEPLOY_BLOCK_AEVUM=<block number, speeds up the Activity page>
```

### Get test tokens

- **Web faucet** — https://faucet.qday.info: 5 tQDAY every 24h. It asks that the receiving address hold ~0.0001 ETH or 1 USDT/USDC on Ethereum mainnet.
- **Discord faucet** — join the QDay Discord, verify, then run `/faucet <your address>`: 1 tQDAY + 5 tUSD8. No mainnet balance needed.

## The keeper

```bash
# dry run: list what would be charged, send nothing
make keeper-dry MANAGER=0x...

# one run: charge everything due (cron it hourly)
make keeper MANAGER=0x... KEEPER_KEY=0x... RPC_URL=https://rpc-test.qday.info
```

The keeper only calls `charge()` on your manager, only for due subscriptions, checks allowance + balance first, simulates before sending, re-reads state just before sending (two keepers can't double-charge), and sends legacy transactions at 1 gwei. Its key only needs a little tQDAY for gas.

## Commands

```
make install       Fetch Solidity libs and JS packages
make build         Compile contracts and check they are Shanghai-safe
make test          Unit tests (local, no network)
make test-fork     Tests against the real tUSD8 on a local fork of Aevum
make check         build + test + test-fork + typecheck
make fork          Local copy of Aevum testnet on 127.0.0.1:8555 (chain 440050)
make deploy-fork   Deploy SubscriptionManager (real tUSD8) to the fork
make deploy-aevum  Deploy to Aevum testnet (ACCOUNT=<keystore>)
make deal TO=0x..  Give an address 100 tUSD8 + 10 tQDAY (fork only)
make keeper-dry    Keeper dry run (MANAGER=0x...)
make keeper        Keeper run (MANAGER=0x... KEEPER_KEY=0x...)
make dev           Start the web app on http://localhost:3000
```

## Tests

- **Unit** (`make test`): 36 tests — plan validation, subscribe (paid + trial), charge timing (too early / twice / past grace / last grace day), gasless subscribe + charge (nonce binding, replay, 1-hour window), cancel, withdraw (only own balance), views.
- **Fork** (`make test-fork`): 4 tests against the real tUSD8 on a local fork — domain separator, subscribe + keeper charge + withdraw, gasless subscribe + gasless renewal, trial then first paid charge.
- **End-to-end on the fork** (verified 2026-12-06): plan creation, standard + gasless subscribe, keeper renewal, cancel, merchant withdraw — see [docs/verification](docs/verification.md) if present, or the transaction list below.

## Deployments

| Network | SubscriptionManager | Deployed | Notes |
|---|---|---|---|
| Aevum testnet (44005) | `0x88FD40467dbb6484659572B0F5ecAe8581581F1f` | 2026-12-08, block 5198172 | [Deploy tx](https://explorer-test.qday.info/tx/0xaed0b8e5034d7cb2763c6e2124ac83f717d9ca0fd3d42049f8d72948b4fd059c) · live end-to-end charge verified — see [docs/verification.md](docs/verification.md) |
| Local fork (440050) | `0x47097dE514493aB3065C9b13785C495349a5A505` | 2026-12-06, block 4996810 | Demo deployment; fork-only, restart the fork to reset |

Deploy wallet (test-only, for the Discord faucet): `0x35294a454d2505cdc2eb1d1cfbfae5ef63f807cd` — keystore `aevum-deployer` on the build machine, never in this repo.

## Submitting

- **Challenge:** Aevum Builder Challenge #1, deadline **2026-12-11 16:00 Beijing time**. Judging Dec 12–14; Demo Day Dec 15 14:00 Beijing time (Top 5 present live, 3–5 min, no recordings).
- **Submission needs:** public GitHub repo link + Aevum integration evidence (contract address + explorer tx links) + working demo + docs (problem, architecture, core flow, tech stack). See [JUDGING.md](JUDGING.md) for how each judging criterion maps to this project, and [SECURITY.md](SECURITY.md) for risks and mitigations.

## License

MIT. Built from the [Aevum Starter Kit](https://github.com/qday-io/aevum-starter-kit) (MIT) — see [NOTICE.md](NOTICE.md).
