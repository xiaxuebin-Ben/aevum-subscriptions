# Verification — live Aevum testnet end-to-end run (2026-12-08)

Full recurring-payment loop verified on the **real Aevum testnet** (chain 44005)
against the deployed contract — plan → subscribe → keeper renewal charge →
cancel → merchant withdraw. Every transaction succeeded (`status 0x1`).

## Deployment

| | |
|---|---|
| SubscriptionManager | `0x88FD40467dbb6484659572B0F5ecAe8581581F1f` |
| Deploy tx | [`0xaed0b8e5034d7cb2763c6e2124ac83f717d9ca0fd3d42049f8d72948b4fd059c`](https://explorer-test.qday.info/tx/0xaed0b8e5034d7cb2763c6e2124ac83f717d9ca0fd3d42049f8d72948b4fd059c) |
| Deploy block | 5198172 |
| Token | tUSD8 `0x456569838f1d43009A91ebA4263147Afd7233483` (real) |
| Deployer / merchant | `0x35294a454d2505cdc2eb1d1cfbfae5ef63f807cd` |

## Transactions (in order)

| Step | Tx hash | Result |
|---|---|---|
| Create plan 0 "Hourly demo" — 1 tUSD8 / 1 hour | `0xffe87cd655ec53f18927501009da32f8f38e0f3598fa48d200777ceb016b9538` | success |
| Approve 3 tUSD8 | `0xc19775abf2467b04b91c56ba5c706125b909a86fe5aad06c45413a4f3d359170` | success |
| Subscribe plan 0 (period 1 charged) | `0x1b9c1a54beb86f3adde820a567a5d84fe01450e917c51227c7e669db2a906a84` | success |
| Keeper charge, subscription 0 (period 2, after 1h) | `0x3c17f02adf1c4ecc393d98b9d39550d5060d07e506c6366af1c9815a741dd02b` | success; `nextDue` advanced exactly 3600s, period index 2 |
| Cancel subscription 0 | `0xd28a05ba6426b42d1b342a7b7b7dbc741ce791e4828e6bf8417b7b83cbf3e531` | success; cancelled flag set |
| Merchant withdraw (2 tUSD8) | `0xd7b174a474c4d0aa704158ad51108bbb7e2f2619672b3b80a50afae65fd04612` | success |

Final balances: deployer back to **5 tUSD8** (5 − 1 subscribe − 1 charge + 2 withdraw), manager **0 tUSD8**.

# Verification — fork end-to-end run (2026-12-06)

Full user flow verified against the **real tUSD8** on a local fork of Aevum testnet
(`make fork`, chain 440050). The fork has no explorer, so transactions are listed by
hash; replay them with `make fork` + `make deploy-fork` and the steps in `README.md`.

## Deployment

| | |
|---|---|
| SubscriptionManager | `0x47097dE514493aB3065C9b13785C495349a5A505` |
| Deploy tx | `0x8a55b396674bd095864d21dea56cd325e784f8de687da843d454df28eda49287` |
| Deploy block | 4996810 |
| Token | tUSD8 `0x456569838f1d43009A91ebA4263147Afd7233483` (real, forked state) |

## Transactions (in order)

| Step | Tx hash | Result |
|---|---|---|
| Create plan 0 "Pro monthly" — 5 tUSD8 / 30 days | `0x0ec493d8d6d2c63c1ca0d092a337af333875c395a5aa9b606592a1ac6de7e099` | success |
| Create plan 1 "Hourly demo" — 1 tUSD8 / 1 hour | `0x309c993695eef7c23bdc25d993387d5fec1fb74b3c417397446855fdefc5e521` | success |
| Gasless subscribe, plan 0 (EIP-3009, relayer submits) | `0x5526560255c42221fb9a944f6218512f0cc6e791e9957754a9c731a3d23c24c7` | success, block 4996815, subscription #0 |
| Gasless subscribe via web relayer (`POST /api/relay`), plan 0 | `0x53051f1b0ba679fdcc9ddd130cfba6e85bc662d5d37d02f28da9bdf80b689456` | success, subscription #1 |
| Standard subscribe, plan 1 (approve 3× + subscribe) | `0x42dcd1d2d34d97df7f698fb0595b9a40e9c2418831294e8c090b9e12767c6405` | success, subscription #2 |
| Keeper renewal, sub #2 period 2 (after 1h time warp) | `0x17c0005fddcaea51125386fd30cb196dadadda979e165198ed1067a93f737f98` | success, block 4996822; keeper skipped #0/#1 (not due) |
| Cancel subscription #2 | `0xabf9f9cc7175106a22c46456762de3cfd18c604d8376c974d2e4091d8a0f1a9b` | success |
| Merchant withdraw (12 tUSD8: 5 + 5 + 1 + 1) | `0xb92e766bebd54d3f9e73c9ab36e2bbfe0857fa86a19521bb7a59b04359dfad0e` | success; merchant balance 0 after |

## Automated tests (same day)

- `make test`: **36 passed, 0 failed** (unit tests, MockUSD8).
- `make test-fork`: **4 passed, 0 failed** (real tUSD8: domain, subscribe + charge + withdraw,
  gasless subscribe + gasless renewal, trial then first paid charge).
- `make check` (build + Shanghai check + tests + typecheck): pass.
- `pnpm build` (web production build): pass; routes `/`, `/plans`, `/subscriptions`,
  `/activity`, `/docs`, `/api/relay` all return 200 on `next start`.
- Keeper dry-run + live run verified above; second live run correctly skips the
  already-charged subscription.

## Earlier fork run (superseded)

A first fork deployment (`0x723815101D60C0FD2A12A598842FfaF3F3005F6a`) verified the same
flow with a 30-day plan: keeper charge `0x74c67b6fedeea20941f5dde54bfcd423ae420e3762a5818d6a708dc6814ed18f`,
withdraws `0x0b86764579948a00c26fc404d9dfee2e27264140dcad1c0da94209048c2261f3` (5 tUSD8)
and `0x0e4331898b97bd3acc7fb1db6e1a20dbf646da378bbd363af34961f3f46f349b` (5 tUSD8).
The fork was then restarted for a clean demo state; those transactions exist only on
that (discarded) fork, not on Aevum testnet.
