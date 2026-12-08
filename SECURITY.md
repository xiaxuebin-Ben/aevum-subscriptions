# Security — Aevum Subscriptions

Threat model, mitigations, and known limitations. The contract is `contracts/src/SubscriptionManager.sol`; the off-chain parts are `web/src/app/api/relay/route.ts` (relayer) and `keeper/run.ts` (keeper).

## What the contract guarantees

| Guarantee | How |
|---|---|
| Only the exact plan price is ever charged | `charge` / `chargeWithAuthorization` transfer exactly `plan.price`, read from storage. No amount comes from the caller. |
| At most one charge per period | `paidPeriods` increments per charge; `nextDue` advances by exactly `period`; charging before `nextDue` reverts `NotDue`. |
| Charges only inside the payment window | `nextDue` … `nextDue + 7 days` grace. Outside it: `NotDue` / `PastGrace`. |
| A signature pays one period, once | EIP-3009 nonce = `keccak256(contract, subscriber, planId, periodIndex)`; the token marks the nonce used, so replay reverts. |
| Signatures die quickly | The contract requires `validBefore` within 1 hour of submission (`SignatureWindowTooLong`); the token enforces `validAfter < now < validBefore`. A leaked signature is useful for at most an hour, for one period. |
| No unlimited approvals | The UI approves `price × N` periods (N = 1–12, user's choice). The contract never requests or needs an unlimited allowance. (A user *could* approve more manually — that is their choice, and the contract still only pulls one period's price per period.) |
| Merchants can't take subscribers' money | Funds flow subscriber → contract → merchant's *own* balance. `withdraw()` only pays `merchantBalance[msg.sender]`. No admin, no owner, no pause that freezes withdrawals. |
| Keeper can't steal or redirect | `charge` is permissionless, but it can only move exactly `price` from the subscriber to the merchant's balance. A malicious keeper gains nothing — it pays gas to give the merchant money they are owed. |
| Reentrancy | `nonReentrant` on `subscribe`, `subscribeWithAuthorization`, `charge`, `chargeWithAuthorization`, `withdraw`; `SafeERC20` throughout; state is settled before the token call returns to the caller. |
| Price can't change under a subscriber | Plan `price` / `period` are immutable once created. A merchant who wants a new price creates a new plan. Existing signatures and approvals are bound to the old plan. |

## What the relayer guarantees

`web/src/app/api/relay/route.ts` only ever submits `subscribeWithAuthorization` and `chargeWithAuthorization` to *your* SubscriptionManager. Before submitting it:

1. Reads the plan and the subscription **from the contract** — the price comes from chain state, never from the request.
2. Refuses trial plans (they need no payment), paused plans, cancelled subscriptions, and subscriptions that aren't due.
3. Refuses amounts that don't equal the plan price, and signature windows longer than 1 hour.
4. Simulates the call — a bad, expired or already-used signature fails before any gas is spent.
5. De-duplicates in-flight submissions per subscription and rate-limits per IP and per subscriber, with a daily cap.

The relayer key only needs a little tQDAY for gas. It never holds tUSD8. Use a fresh wallet; never a wallet that holds value. Anvil's default keys are public — the relayer refuses them on any network except local chains.

## What the keeper guarantees

`keeper/run.ts` only calls `charge()` on the manager address it was given. It skips anything not due, cancelled, lapsed or on a paused plan; checks allowance + balance before sending; simulates each charge; re-reads the subscription just before sending, so two keepers racing can't double-charge (and the contract would reject the second charge anyway). It sends legacy transactions at 1 gwei.

## Known limitations (honest)

1. **Lapsed subscriptions don't auto-resume.** If a renewal isn't collected inside the 7-day grace window, the subscription lapses permanently — there is no "pay the missed period late" path. The subscriber must subscribe again (a new subscription id). This is deliberate (no surprise back-charges), but it means a lapsed customer is lost unless they re-subscribe. A future version could add an explicit `resume` that charges the missed period with the subscriber's consent.
2. **No pro-rata refunds.** Cancelling ends future charges; the current period is not refunded. This is standard SaaS behavior and is stated in the UI.
3. **The keeper is a single bot, not a network.** If it stops running, renewals stop until it restarts (subscribers can still pay manually on the My subscriptions page). `charge` is permissionless, so anyone can run a keeper — there is no exclusivity to lose.
4. **The relayer's rate limits are in-memory.** On serverless hosts each instance has its own counters and loses them on cold start. Before relying on them in production, move the counters to a shared store (noted in the code).
5. **Trial + gasless don't mix.** A trial plan needs no payment, so there is nothing to sign — gasless subscribe is refused for trial plans and the UI routes them to Standard mode. (The first *paid* charge after a trial can still be gasless.)
6. **Explorer verification is unavailable.** Contract verification on explorer-test.qday.info isn't available yet, so verification rests on the repo + the exact deployment (address, deploy block, transaction hashes in `docs/verification.md`).
7. **tUSD8 is a test token.** None of this is real money; the token, the faucet and the network are all test infrastructure.

## Out of scope / not trusted

- The web UI is a demo client: it trusts the RPC it is pointed at. Always check the contract address in the Setup page before paying.
- `MockUSD8` (`contracts/src/mocks/`) is local-only: anyone can mint. It is never deployed outside an empty local chain.
- Anvil default accounts and keys are public. They are used only on local chains (fork / anvil) in this repo's examples and demo env; never on Aevum testnet.
