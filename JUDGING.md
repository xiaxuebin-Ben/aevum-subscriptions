# How Aevum Subscriptions maps to the judging criteria

Challenge: **Aevum Builder Challenge #1** — total 100 points. Deadline 2026-12-11 16:00 Beijing time. Judging Dec 12–14; Demo Day Dec 15 14:00 Beijing time (Top 5 present live, 3–5 min, no recording).

## 1. User experience & presentation — 15

- **One flow, no jargon.** Plans page: browse plans, pick Gasless or Standard, subscribe. My subscriptions page: status, next payment, cancel. Activity page: every payment as a receipt row. The Setup page checks wallet / network / balances / contract and tells the user exactly what to fix.
- **Gasless by default when available.** The UI picks Gasless mode automatically if the relayer is configured; the subscriber signs once and pays no tQDAY. Standard mode is always there as the fallback.
- **Honest states.** Trial plans show "no payment, no approval"; paused plans show "Paused"; lapsed subscriptions show "Lapsed" with what it means. Errors are translated into plain language (`web/src/lib/errors.ts`), not revert hex.
- **Demo story (3 minutes).** Merchant creates a plan → subscriber subscribes gasless → keeper collects the renewal → merchant withdraws. All four steps are visible on-chain and in the UI.

## 2. Demo clarity — 10

- The demo is the product, not a slide: create a plan, subscribe, watch the keeper charge, withdraw — each step produces a transaction the judges can open.
- `README.md` has a 5-minute quickstart with no funds needed (`make fork` + `make deploy-fork` + `make deal`), so a judge can reproduce the whole flow locally.
- The keeper has a `--dry-run` mode that narrates exactly what it would charge and why it skips the rest.

## 3. Documentation — 10

- `README.md` — problem, quickstart, how it works, network details, deploy, keeper, commands, tests, deployments.
- `JUDGING.md` (this file) — criteria mapped to the project.
- `SECURITY.md` — threat model, mitigations, known limitations.
- `NOTICE.md` — starter-kit provenance and licenses.
- In-app Docs page (`/docs`) — the same story inside the product.
- Every contract function is documented with NatSpec; every test names the rule it covers.

## 4. Innovation & originality — 20

- **The crowded answers were avoided on purpose.** Public repos in this challenge: ~74 invoice, ~44 escrow, ~40 spending-cap / session-key, ~6 x402. This project does none of those: it does recurring billing, the payment flow the real economy runs on.
- **Pre-signed renewals with period-bound nonces.** A subscriber can authorize exactly one future period, with a signature that is useless for any other plan or period and expires within an hour of submission. That is the gasless primitive subscriptions actually need, and it falls out of EIP-3009 + a nonce scheme (`authorizationNonce(subscriber, planId, periodIndex)`), not a new token standard.
- **Bounded auto-renew instead of unlimited approval.** The UI approves price × the number of periods the user chose (1–12) — the anti-pattern (infinite allowance) is the thing most subscription demos get wrong, and this one refuses to do it.

## 5. Technical quality & platform integration — 15

- **Real tUSD8 on the real chain.** The contract uses the deployed tUSD8 (`0x4565…3483`) with its EIP-3009 + EIP-2612 surface; fork tests run against the real token, including its real EIP-712 domain separator. Nothing settles on another chain.
- **Aevum's constraints are handled, not ignored.** Shanghai EVM (`evm_version = "shanghai"`, verified by `tools/check-shanghai.mjs`); 1,000-block `eth_getLogs` cap (chunked reads in the Activity page and examples); HTTPS-only polling (no WebSocket); legacy (type 0) transactions at ~1 gwei.
- **Tests:** 36 unit tests + 4 fork tests, all passing (`make check`). Coverage is by rule, not by line count: every revert, every timing edge (too early / twice / last grace day / past grace), every signature misuse (wrong period, wrong plan, replay, long window).
- **Architecture is boring in the right places.** One contract, one token, one keeper, one relayer route. No proxy, no oracle, no off-chain database the demo depends on.

## 6. Real-world utility — 15

- **A real commercial need.** SaaS, newsletters, memberships, creator subscriptions — every one of them bills this way. The contract models the actual business object (plan → subscription → renewal → payout), not a toy payment.
- **Merchant-side economics work.** Earnings accrue per merchant and are withdrawable at any time; plan revenue is tracked per plan; pausing a plan stops billing without touching existing subscribers' paid time.
- **Trial + grace period are the real SaaS semantics.** Free trial with no payment and no approval; a 7-day grace window so a failed renewal doesn't instantly kill a customer; cancel-anytime with paid time honored.

## 7. Security & trust controls — 15

See [SECURITY.md](SECURITY.md) for the full treatment. The headline controls:

- **Exact-price charging.** The contract only ever moves the plan's stored `price`, once per period, inside the payment window. A signature or allowance for any other amount cannot move money.
- **No unlimited approvals.** The UI approves price × N periods; the contract never asks for more.
- **Period-bound, 1-hour signatures.** EIP-3009 nonces bind subscriber + plan + period; the contract caps signature lifetime at 1 hour; the token marks each nonce used.
- **Permissionless but powerless keeper.** Anyone may call `charge`, but it can only pay the merchant, only the exact price, only once per period — so a malicious keeper can do nothing except pay a merchant what they are owed.
- **Merchant funds are segregated.** Earnings sit in a per-merchant balance; only that merchant's `withdraw()` can move them. No shared pool, no admin key, no owner.
- **Reentrancy + checks-effects-interactions.** `nonReentrant` on all money-moving functions, `SafeERC20` throughout, state updated before external calls where it matters.
