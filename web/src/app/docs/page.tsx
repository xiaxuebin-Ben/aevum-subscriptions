import type { Metadata } from "next";
import { links, TUSD8_ADDRESS } from "@aevum-kit/aevum";
import { GitHubIcon } from "@/components/Icons";
import { repoUrl } from "@/lib/env";

export const metadata: Metadata = { title: "Docs" };

const HACKATHON_URL = "https://dorahacks.io/hackathon/qday/detail";
const DISCORD_URL = "https://discord.gg/bYPhjmrSfK";

const sections = [
  { id: "challenge", label: "The challenge" },
  { id: "quickstart", label: "Quickstart" },
  { id: "how-it-works", label: "How subscriptions work" },
  { id: "network", label: "Network details" },
  { id: "tokens", label: "Get test tokens" },
  { id: "deploy", label: "Deploy to Aevum" },
  { id: "keeper", label: "The keeper" },
  { id: "differences", label: "Differences from Ethereum" },
  { id: "commands", label: "Commands" },
  { id: "submitting", label: "Submitting your project" },
  { id: "faq", label: "FAQ" },
];

function Code({ children }: { children: string }) {
  return (
    <pre className="code">
      <code>{children.trim()}</code>
    </pre>
  );
}

export default function DocsPage() {
  return (
    <main className="shell">
      <div className="page-head">
        <div>
          <p className="eyebrow">Docs</p>
          <h1>Aevum Subscriptions</h1>
          <p className="lede">
            Recurring tUSD8 payments on QDay Aevum testnet: merchants sell subscription plans, subscribers pay once per
            period, a keeper collects renewals, and merchants withdraw what they earned.
          </p>
        </div>
        {repoUrl && (
          <a className="btn secondary" href={repoUrl} target="_blank" rel="noreferrer">
            <GitHubIcon />
            View the code on GitHub
          </a>
        )}
      </div>

      <div className="notice warn">
        <strong>Judging counts activity on Aevum.</strong>
        <span>Contracts, payments and transfers must happen on Aevum testnet. Settling only on another chain doesn&apos;t count.</span>
      </div>

      <div className="docs">
        <nav className="docs-toc" aria-label="On this page">
          <p className="docs-toc-title">On this page</p>
          {sections.map((s) => (
            <a key={s.id} href={`#${s.id}`}>
              {s.label}
            </a>
          ))}
        </nav>

        <div className="docs-body">
          <section id="challenge">
            <h2>Aevum Builder Challenge #1</h2>
            <p>
              Build a complete stablecoin payment flow on Aevum testnet using tUSD8. This project answers it with the most
              ordinary payment flow there is — a subscription. SaaS, newsletters, memberships and creators all bill the
              same way: a price, a period, a renewal, a cancel button. Invoices, escrow and spending caps were the crowded
              answers; recurring billing was not.
            </p>
            <dl className="kv">
              <dt>Deadline</dt>
              <dd>December 11, 2026, 16:00 Beijing time (08:00 UTC)</dd>
              <dt>Judging</dt>
              <dd>December 12–14, 2026; Demo Day December 15, 14:00 Beijing time (Top 5 present live)</dd>
              <dt>Prizes</dt>
              <dd>$1,500 USDT — 1st $800, 2nd $500, 3rd $200</dd>
              <dt>Hackathon</dt>
              <dd>
                <a href={HACKATHON_URL} target="_blank" rel="noreferrer">
                  DoraHacks
                </a>
              </dd>
            </dl>
          </section>

          <section id="quickstart">
            <h2>Quickstart</h2>
            <p>No funds needed: run the whole app against a local copy of Aevum, with the real tUSD8 and free test balances.</p>
            <Code>{`# terminal 1: local copy of Aevum testnet on 127.0.0.1:8555 (chain 440050)
make fork

# terminal 2: deploy SubscriptionManager and give yourself test money
make deploy-fork                      # prints the SubscriptionManager address
make deal TO=<your wallet address>    # 100 tUSD8 + 10 tQDAY, on the fork only

cp web/.env.example web/.env.local
#   NEXT_PUBLIC_NETWORKS=fork,aevum
#   NEXT_PUBLIC_SUBSCRIPTION_FORK=<address from deploy-fork>
#   RELAYER_PRIVATE_KEY=<a test key>   (optional: enables gasless mode)
make dev                              # http://localhost:3000`}</Code>
            <p>
              Use the <strong>Local fork / Aevum testnet</strong> switcher in the header. The first time you pick the fork, your
              wallet offers to add “Aevum fork (local)” as a new network; after that, switching is one click and your real
              testnet network stays untouched.
            </p>
          </section>

          <section id="how-it-works">
            <h2>How subscriptions work</h2>
            <p>
              <code>SubscriptionManager</code> holds no merchant funds in a shared pool: every payment is credited to the plan
              merchant&apos;s own withdrawable balance, and only that merchant can withdraw it.
            </p>
            <h3>The lifecycle</h3>
            <ol>
              <li>
                <strong>Merchant creates a plan</strong> — <code>createPlan(name, price, period, trial)</code>. Price is per period in
                tUSD8 (6 decimals); period is 1 hour to 365 days; trial, if any, must be shorter than the period.
              </li>
              <li>
                <strong>Subscriber subscribes</strong> — the first period is charged now, or the free trial starts (no payment, no
                approval). The subscription records <code>nextDue</code>, <code>paidUntil</code> and the number of paid periods.
              </li>
              <li>
                <strong>Renewal</strong> — once per period, inside a 7-day grace window, exactly the plan price is collected. The
                keeper bot does it automatically when the subscriber pre-approved enough periods; the subscriber can also pay
                on the My subscriptions page.
              </li>
              <li>
                <strong>Cancel any time</strong> — no further charges; already-paid time runs to the end of the period. No refunds of
                the current period.
              </li>
              <li>
                <strong>Merchant withdraws</strong> — <code>withdraw()</code> pays out everything the merchant earned, across all
                their plans.
              </li>
            </ol>
            <h3>Two ways to pay every period</h3>
            <Code>{`subscriber → approve(Manager, price × N) → subscribe()        # standard, you pay gas
subscriber → sign EIP-3009 → relayer → subscribeWithAuthorization  # gasless, you pay no gas
keeper     → charge(subscriptionId)                               # renewal from allowance
relayer    → chargeWithAuthorization(...)                         # gasless renewal`}</Code>
            <p>
              <strong>Standard.</strong> The subscriber approves a <em>bounded</em> amount — the price times the number of periods
              they want to auto-renew (1, 2, 3, 6 or 12 in the UI). Never an unlimited allowance. The keeper then pulls
              exactly one period&apos;s price per period from that allowance.
            </p>
            <p>
              <strong>Gasless (EIP-3009).</strong> The subscriber signs a <code>ReceiveWithAuthorization</code> off-chain and a
              relayer submits it, paying the gas. The signed nonce is{" "}
              <code>authorizationNonce(subscriber, planId, periodIndex)</code> — it binds the signature to one subscriber, one
              plan and one exact period, so it can&apos;t be replayed for another period or plan. The contract enforces a signature
              window of at most 1 hour: the authorization must expire within an hour of submission.
            </p>
            <p>
              The relayer (<code>web/src/app/api/relay/route.ts</code>) only ever submits <code>subscribeWithAuthorization</code>{" "}
              and <code>chargeWithAuthorization</code> to your SubscriptionManager, only for the plan&apos;s stored price read from
              the contract, only if the subscription is due and not cancelled, and only after simulating the call. It rate-limits
              per IP and per subscriber and caps itself daily.
            </p>
          </section>

          <section id="network">
            <h2>Network details</h2>
            <dl className="kv">
              <dt>Chain</dt>
              <dd>QDay Aevum Testnet · chain ID 44005</dd>
              <dt>RPC</dt>
              <dd>https://rpc-test.qday.info (HTTPS only, no WebSocket)</dd>
              <dt>Explorer</dt>
              <dd>https://explorer-test.qday.info</dd>
              <dt>Gas token</dt>
              <dd>tQDAY · about 1 gwei; use legacy (type 0) transactions</dd>
              <dt>tUSD8</dt>
              <dd>
                <code>{TUSD8_ADDRESS}</code> · 6 decimals · EIP-2612 permit + EIP-3009 · EIP-712 domain name “tUSD8”, version “2”
              </dd>
              <dt>EVM</dt>
              <dd>Shanghai — compile with <code>evm_version = &quot;shanghai&quot;</code></dd>
            </dl>
          </section>

          <section id="tokens">
            <h2>Get test tokens</h2>
            <p>Two faucets, both test-only tokens:</p>
            <ul>
              <li>
                <strong>Web faucet</strong> — <a href={links.faucetWeb} target="_blank" rel="noreferrer">faucet.qday.info</a>: 5
                tQDAY every 24 hours. It asks that the receiving address hold about 0.0001 ETH or 1 USDT/USDC on Ethereum
                mainnet.
              </li>
              <li>
                <strong>Discord faucet</strong> — join the <a href={DISCORD_URL} target="_blank" rel="noreferrer">QDay Discord</a>,
                verify, then run <code>/faucet &lt;your address&gt;</code>: 1 tQDAY + 5 tUSD8. No mainnet balance needed.
              </li>
            </ul>
            <p>1 tQDAY is plenty: deploying SubscriptionManager costs well under 0.01 tQDAY, and a subscription costs a fraction of that.</p>
          </section>

          <section id="deploy">
            <h2>Deploy to Aevum testnet</h2>
            <Code>{`# fresh test-only wallet, encrypted keystore (never commit it)
cast wallet new ~/.foundry/keystores aevum-deployer

# deploy with the keystore (legacy transactions)
make deploy-aevum ACCOUNT=aevum-deployer

# point the web app at it
# NEXT_PUBLIC_SUBSCRIPTION_AEVUM=<address from deploy-aevum>
# NEXT_PUBLIC_DEPLOY_BLOCK_AEVUM=<block number, speeds up the Activity page>`}</Code>
          </section>

          <section id="keeper">
            <h2>The keeper</h2>
            <p>
              The keeper (<code>keeper/run.ts</code>, Node + viem) collects due renewals. It reads every subscription on-chain,
              skips anything not due, cancelled, lapsed or on a paused plan, checks the subscriber&apos;s allowance and balance
              before sending, simulates each charge, re-reads state just before sending (so two keepers can&apos;t double-charge),
              and sends legacy transactions at 1 gwei. Run it on a schedule — once an hour is plenty for daily or monthly
              billing.
            </p>
            <Code>{`# dry run: list what would be charged, send nothing
make keeper-dry MANAGER=0x...

# one run: charge everything due
make keeper MANAGER=0x... KEEPER_KEY=0x... RPC_URL=https://rpc-test.qday.info`}</Code>
            <p>
              The keeper key only needs a little tQDAY for gas. It never holds tUSD8 and cannot move anyone&apos;s funds except
              through the contract&apos;s <code>charge</code>, which pays the merchant — never the keeper.
            </p>
          </section>

          <section id="differences">
            <h2>Differences from Ethereum</h2>
            <ul>
              <li>
                <strong>Shanghai EVM.</strong> No MCOPY, TSTORE/TLOAD or blob opcodes. Compile with{" "}
                <code>evm_version = &quot;shanghai&quot;</code> or contracts that pass tests will fail on chain with{" "}
                <em>invalid opcode</em>.
              </li>
              <li>
                <strong>1,000-block log limit.</strong> <code>eth_getLogs</code> accepts at most 1,000 blocks per call. Use{" "}
                <code>getLogsChunked</code> from <code>@aevum-kit/aevum</code> (the Activity page does).
              </li>
              <li>
                <strong>No WebSocket RPC.</strong> Poll over HTTPS.
              </li>
              <li>
                <strong>Legacy transactions.</strong> Type 0 is the safest choice for scripts on this network.
              </li>
              <li>
                <strong>Explorer verification unavailable.</strong> Contract verification on the explorer isn&apos;t available yet.
                Link the repo and the exact deployment commit in your submission instead.
              </li>
            </ul>
          </section>

          <section id="commands">
            <h2>Commands</h2>
            <Code>{`make install       Fetch Solidity libs and JS packages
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
make dev           Start the web app on http://localhost:3000`}</Code>
          </section>

          <section id="submitting">
            <h2>Submitting your project</h2>
            <p>The DoraHacks submission asks for:</p>
            <ul>
              <li>A public GitHub repository link (clean, readable code, built during the build period).</li>
              <li>Aevum integration evidence: the deployed contract address on Aevum testnet, with transactions on the explorer.</li>
              <li>A working demo: the deployed web app, or a local run with the steps above.</li>
              <li>Project documentation: the problem, the architecture, the core flow and the tech stack — see README.md, JUDGING.md and SECURITY.md in the repo.</li>
            </ul>
          </section>

          <section id="faq">
            <h2>FAQ</h2>
            <dl className="faq">
              <dt>Why not unlimited approval for auto-renew?</dt>
              <dd>
                An unlimited approval lets a compromised contract drain a wallet. This contract only ever pulls exactly one
                period&apos;s price, once per period — but the approval itself is the user&apos;s: the UI approves price × the number
                of periods they chose, and nothing more.
              </dd>
              <dt>What if the keeper misses the 7-day grace window?</dt>
              <dd>
                The subscription lapses: no more charges. The subscriber can still pay the missed period manually on the My
                subscriptions page while it shows “Payment due” — after the grace window it shows “Lapsed” and the merchant
                can&apos;t collect that period.
              </dd>
              <dt>Can a merchant change the price of a plan?</dt>
              <dd>
                No — a plan&apos;s price and period are immutable once created. A merchant who wants a new price creates a new plan.
                Subscribers&apos; signed authorizations and approvals are bound to the plan they joined, so a price can never change
                under them.
              </dd>
              <dt>Do subscribers need tQDAY?</dt>
              <dd>
                Only for Standard mode (approve + subscribe). Gasless mode needs no tQDAY at all: the subscriber signs, the
                relayer pays the gas. The keeper&apos;s renewals need no subscriber gas either.
              </dd>
            </dl>
          </section>
        </div>
      </div>
    </main>
  );
}
