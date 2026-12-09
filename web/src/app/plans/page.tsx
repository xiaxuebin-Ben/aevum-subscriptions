"use client";

import { authorizationWindow, erc20Abi, subscriptionAbi, subscriptionTypedData, txUrl } from "@aevum-kit/aevum";
import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useState } from "react";
import { formatUnits, parseUnits, type Hash } from "viem";
import { useAccount, useConfig, useReadContract, useReadContracts } from "wagmi";
import { readContract, signTypedData, simulateContract, waitForTransactionReceipt, writeContract } from "wagmi/actions";
import { CheckIcon } from "@/components/Icons";
import { useToken } from "@/components/useToken";
import { useNetwork } from "@/lib/network";
import { explain } from "@/lib/errors";
import { formatPeriod, formatPrice, short } from "@/lib/order";

type Mode = "gasless" | "standard";
type Phase = "idle" | "working" | "done" | "error";

interface PlanView {
  id: bigint;
  merchant: string;
  price: bigint;
  period: number;
  trial: number;
  active: boolean;
  name: string;
  revenue: bigint;
}

const PERIOD_CHOICES = [
  { label: "7 days", seconds: 7 * 86400 },
  { label: "30 days", seconds: 30 * 86400 },
  { label: "90 days", seconds: 90 * 86400 },
  { label: "365 days", seconds: 365 * 86400 },
];

const TRIAL_CHOICES = [
  { label: "No trial", seconds: 0 },
  { label: "7 days free", seconds: 7 * 86400 },
  { label: "14 days free", seconds: 14 * 86400 },
];

export default function PlansPage() {
  const { net } = useNetwork();
  const appChain = net.chain;
  const manager = net.subscription;
  const hasExplorer = net.hasExplorer;
  const config = useConfig();
  const { address, isConnected, chainId } = useAccount();
  const onChain = isConnected && chainId === appChain.id;
  const token = useToken();

  // ---- plans: count, then read them all in one multicall ----
  const count = useReadContract({
    address: manager,
    abi: subscriptionAbi,
    functionName: "nextPlanId",
    chainId: appChain.id,
    query: { enabled: Boolean(manager) },
  });
  const planCount = count.data ?? 0n;
  const ids = Array.from({ length: Number(planCount) }, (_, i) => BigInt(i));
  const planReads = useReadContracts({
    contracts: ids.flatMap((id) => [
      { address: manager!, abi: subscriptionAbi, functionName: "planOf", args: [id], chainId: appChain.id },
      { address: manager!, abi: subscriptionAbi, functionName: "planRevenue", args: [id], chainId: appChain.id },
    ]),
    query: { enabled: Boolean(manager) && planCount > 0n },
  });
  const plans: PlanView[] = ids
    .map((id, i) => {
      const raw = planReads.data?.[i * 2]?.result as
        | { merchant: string; price: bigint; period: bigint; trial: bigint; active: boolean; name: string }
        | undefined;
      const p = raw ? { ...raw, period: Number(raw.period), trial: Number(raw.trial) } : undefined;
      const revenue = (planReads.data?.[i * 2 + 1]?.result as bigint | undefined) ?? 0n;
      if (!p) return null;
      return { id, merchant: p.merchant, price: p.price, period: p.period, trial: p.trial, active: p.active, name: p.name, revenue };
    })
    .filter((p): p is PlanView => p !== null);

  // ---- create plan ----
  const [planName, setPlanName] = useState("");
  const [planPrice, setPlanPrice] = useState("5");
  const [planPeriod, setPlanPeriod] = useState(30 * 86400);
  const [planTrial, setPlanTrial] = useState(0);
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const [createdPlan, setCreatedPlan] = useState<bigint | null>(null);

  async function onCreatePlan() {
    if (!address || !manager) return;
    setCreateError(null);
    setCreating(true);
    try {
      const price = parseUnits(planPrice || "0", token.decimals);
      if (price <= 0n) throw new Error("The price must be more than zero.");
      if (planTrial >= planPeriod) throw new Error("The trial must be shorter than the billing period.");
      const { request } = await simulateContract(config, {
        account: address,
        address: manager,
        abi: subscriptionAbi,
        functionName: "createPlan",
        args: [planName.trim() || "Untitled plan", price, BigInt(planPeriod), BigInt(planTrial)],
        chainId: appChain.id,
      });
      const hash = await writeContract(config, request);
      const receipt = await waitForTransactionReceipt(config, { hash, chainId: appChain.id });
      if (receipt.status !== "success") throw new Error("The transaction reverted on chain.");
      setCreatedPlan(planCount);
      setPlanName("");
      count.refetch();
      planReads.refetch();
    } catch (e) {
      setCreateError(explain(e));
    } finally {
      setCreating(false);
    }
  }

  return (
    <main className="shell">
      <div className="page-head">
        <div>
          <p className="eyebrow">Subscriptions · tUSD8 on Aevum</p>
          <h1>Subscription plans</h1>
          <p className="lede">
            Merchants sell a plan — a price per period, an optional free trial. Subscribers pay the first period, then get
            charged exactly the plan price once per period until they cancel.
          </p>
        </div>
        {plans.length > 0 && (
          <div className="score">
            <span className="score-num">{plans.length}</span>
            <span className="fine">plan{plans.length === 1 ? "" : "s"} on this network</span>
          </div>
        )}
      </div>

      {!manager ? (
        <div className="card empty">
          No SubscriptionManager configured for {net.label}. Set <code>NEXT_PUBLIC_SUBSCRIPTION_{net.key.toUpperCase()}</code> in{" "}
          <code>web/.env.local</code>.
        </div>
      ) : (
        <div className="row">
          <section className="stack" style={{ flex: "1.6 1 520px" }} aria-label="Plans">
            {planReads.isLoading || count.isLoading ? (
              <div className="card empty">Loading plans…</div>
            ) : plans.length === 0 ? (
              <div className="card empty">
                No plans yet on {net.label}. Create the first one — it takes one transaction.
              </div>
            ) : (
              plans.map((p) => <PlanCard key={p.id.toString()} plan={p} />)
            )}
          </section>

          <section className="card stack" style={{ flex: "1 1 340px" }} aria-label="Create a plan">
            <div>
              <h2>Create a plan</h2>
              <p className="sub">You become the merchant. Earnings accrue in the contract; withdraw them on My subscriptions.</p>
            </div>
            <label className="field">
              <span>Plan name</span>
              <input value={planName} onChange={(e) => setPlanName(e.target.value)} placeholder="Pro monthly" maxLength={64} />
            </label>
            <label className="field">
              <span>Price per period ({token.symbol})</span>
              <input value={planPrice} onChange={(e) => setPlanPrice(e.target.value)} inputMode="decimal" placeholder="5.00" />
            </label>
            <label className="field">
              <span>Billing period</span>
              <select value={planPeriod} onChange={(e) => setPlanPeriod(Number(e.target.value))}>
                {PERIOD_CHOICES.map((c) => (
                  <option key={c.seconds} value={c.seconds}>
                    Every {c.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              <span>Free trial</span>
              <select value={planTrial} onChange={(e) => setPlanTrial(Number(e.target.value))}>
                {TRIAL_CHOICES.filter((c) => c.seconds < planPeriod).map((c) => (
                  <option key={c.seconds} value={c.seconds}>
                    {c.label}
                  </option>
                ))}
              </select>
            </label>
            {createError && (
              <div className="notice bad" role="alert">
                <strong>Couldn&apos;t create the plan</strong>
                <span>{createError}</span>
              </div>
            )}
            {createdPlan !== null && !createError && (
              <div className="notice good" role="status">
                <strong>Plan #{createdPlan.toString()} created.</strong>
                <span>
                  It&apos;s live now — <Link href="/subscriptions">see your merchant panel</Link>.
                </span>
              </div>
            )}
            <button
              type="button"
              className="btn big block"
              disabled={!onChain || creating || !planPrice}
              onClick={onCreatePlan}
            >
              {!isConnected ? "Connect a wallet to create a plan" : !onChain ? "Switch network to create a plan" : creating ? "Check your wallet…" : "Create plan"}
            </button>
            <p className="fine">One transaction, paid in tQDAY. The plan can be paused later; pausing stops new sign-ups and renewals.</p>
          </section>
        </div>
      )}
    </main>
  );
}

function PlanCard({ plan }: { plan: PlanView }) {
  const { net } = useNetwork();
  const appChain = net.chain;
  const manager = net.subscription;
  const hasExplorer = net.hasExplorer;
  const config = useConfig();
  const { address, isConnected, chainId } = useAccount();
  const onChain = isConnected && chainId === appChain.id;
  const token = useToken();

  const [mode, setMode] = useState<Mode>("gasless");
  const [periods, setPeriods] = useState(1); // standard mode: how many periods to pre-authorize
  const [step, setStep] = useState(0);
  const [phase, setPhase] = useState<Phase>("idle");
  const [error, setError] = useState<string | null>(null);
  const [txHash, setTxHash] = useState<Hash | null>(null);
  const [subId, setSubId] = useState<bigint | null>(null);

  const relay = useQuery({
    queryKey: ["relay-status", appChain.id],
    queryFn: async () =>
      (await fetch(`/api/relay?chainId=${appChain.id}`)).json() as Promise<{ enabled: boolean; relayer: string | null }>,
  });
  const gaslessAvailable = relay.data?.enabled ?? false;
  const isTrial = plan.trial > 0;
  // Gasless subscribe only works for plans without a trial (a trial needs no payment).
  const effectiveMode: Mode = isTrial ? "standard" : mode;

  const balance = useReadContract({
    address: token.address,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: address ? [address] : undefined,
    chainId: appChain.id,
    query: { enabled: onChain && Boolean(token.address) },
  });
  const enoughBalance = isTrial || balance.data === undefined || balance.data >= plan.price;
  const busy = phase === "working";

  function reset(nextMode = mode) {
    setMode(nextMode);
    setStep(0);
    setPhase("idle");
    setError(null);
    setTxHash(null);
    setSubId(null);
  }

  async function subscribeGasless() {
    if (!address || !manager || !token.address) return;
    const nonce = await readContract(config, {
      address: manager,
      abi: subscriptionAbi,
      functionName: "authorizationNonce",
      args: [address, plan.id, 0],
      chainId: appChain.id,
    });
    const { validAfter, validBefore } = authorizationWindow(600);
    const signature = await signTypedData(config, {
      account: address,
      ...subscriptionTypedData(appChain.id, token.address, {
        from: address,
        to: manager,
        value: plan.price,
        validAfter,
        validBefore,
        nonce,
      }),
    });
    setStep(1);
    const res = await fetch("/api/relay", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        type: "subscribe",
        chainId: appChain.id,
        planId: plan.id.toString(),
        from: address,
        amount: plan.price.toString(),
        validAfter: validAfter.toString(),
        validBefore: validBefore.toString(),
        signature,
      }),
    });
    const data = (await res.json()) as { hash?: Hash; subscriptionId?: string; error?: string };
    if (!res.ok || !data.hash) throw new Error(data.error ?? "The relayer didn't accept the subscription.");
    setTxHash(data.hash);
    if (data.subscriptionId !== undefined) setSubId(BigInt(data.subscriptionId));
    setStep(2);
    return data.hash;
  }

  async function subscribeStandard() {
    if (!address || !manager || !token.address) return;
    if (!isTrial) {
      // Approve exactly what we intend to spend: price × periods to auto-renew. Never unlimited.
      const approveAmount = plan.price * BigInt(periods);
      const allowance = await readContract(config, {
        address: token.address!,
        abi: erc20Abi,
        functionName: "allowance",
        args: [address, manager],
        chainId: appChain.id,
      });
      if (allowance < approveAmount) {
        const approveHash = await writeContract(config, {
          address: token.address!,
          abi: erc20Abi,
          functionName: "approve",
          args: [manager, approveAmount],
          chainId: appChain.id,
        });
        await waitForTransactionReceipt(config, { hash: approveHash, chainId: appChain.id });
      }
    }
    setStep(1);
    const { request } = await simulateContract(config, {
      account: address,
      address: manager,
      abi: subscriptionAbi,
      functionName: "subscribe",
      args: [plan.id],
      chainId: appChain.id,
    });
    const hash = await writeContract(config, request);
    setTxHash(hash);
    setStep(2);
    return hash;
  }

  async function onSubscribe() {
    if (phase === "done") {
      reset();
      return;
    }
    setError(null);
    setPhase("working");
    setStep(0);
    try {
      const hash = effectiveMode === "gasless" ? await subscribeGasless() : await subscribeStandard();
      if (!hash) throw new Error("Connect your wallet first.");
      const receipt = await waitForTransactionReceipt(config, { hash, chainId: appChain.id });
      if (receipt.status !== "success") throw new Error("The transaction reverted on chain. Nothing was charged.");
      // The Subscribed event carries the subscription id; read it from the receipt logs.
      const sub = receipt.logs.find((l) => l.address.toLowerCase() === manager!.toLowerCase());
      if (sub && sub.topics[1]) setSubId(BigInt(sub.topics[1]));
      setStep(3);
      setPhase("done");
      balance.refetch();
    } catch (e) {
      setError(explain(e));
      setPhase("error");
    }
  }

  const steps: { title: string; who: string }[] =
    effectiveMode === "gasless"
      ? [
          { title: "Sign first-payment authorization", who: "EIP-3009 · your wallet signs, no gas" },
          { title: "Relayer submits transaction", who: "subscribeWithAuthorization · the relayer pays gas" },
          { title: "Confirmed on Aevum", who: "The Subscribed event is your receipt" },
        ]
      : isTrial
        ? [
            { title: "Start free trial", who: "subscribe() · no payment, no approval" },
            { title: "Confirmed on Aevum", who: "The Subscribed event is your receipt" },
          ]
        : [
            { title: `Approve ${formatPrice(plan.price * BigInt(periods))} ${token.symbol}`, who: `approve(Manager, price × ${periods}) · you pay gas` },
            { title: "Subscribe", who: "subscribe() · first period is charged now" },
            { title: "Confirmed on Aevum", who: "The Subscribed event is your receipt" },
          ];

  const cta = (() => {
    if (!isConnected) return "Connect a wallet to subscribe";
    if (!onChain) return "Switch network to subscribe";
    if (!plan.active) return "This plan is paused";
    if (phase === "done") return "Subscribe to another plan";
    if (phase === "error") return effectiveMode === "gasless" ? "Sign again" : "Try again";
    if (busy) return ["Check your wallet…", "Waiting for relayer…", "Confirming…"][step] ?? "Working…";
    if (isTrial) return `Start ${formatPeriod(plan.trial)} free trial`;
    return effectiveMode === "gasless"
      ? `Sign & subscribe · ${formatPrice(plan.price)} ${token.symbol}/${formatPeriod(plan.period)}`
      : `Approve & subscribe · ${formatPrice(plan.price)} ${token.symbol}/${formatPeriod(plan.period)}`;
  })();
  const ctaDisabled = !onChain || !plan.active || busy || (!enoughBalance && phase !== "done");

  return (
    <article className="card stack">
      <div className="check-top" style={{ alignItems: "baseline" }}>
        <h2>
          {plan.name} <span className="mono" style={{ color: "var(--text-muted)", fontSize: 13 }}>#{plan.id.toString()}</span>
        </h2>
        <span className={`pill`}>
          <span className={`dot ${plan.active ? "" : "bad"}`} />
          {plan.active ? "Active" : "Paused"}
        </span>
      </div>
      <div className="lines">
        <div className="line">
          <span>Price</span>
          <span className="num">
            {formatPrice(plan.price)} {token.symbol} / {formatPeriod(plan.period)}
          </span>
        </div>
        <div className="line muted">
          <span>Trial</span>
          <span className="num">{plan.trial > 0 ? `${formatPeriod(plan.trial)} free` : "None"}</span>
        </div>
        <div className="line muted">
          <span>Merchant</span>
          <span className="mono">{short(plan.merchant)}</span>
        </div>
        <div className="line muted">
          <span>Earned so far</span>
          <span className="num">
            {formatPrice(plan.revenue)} {token.symbol}
          </span>
        </div>
      </div>

      <div className="modes" role="radiogroup" aria-label="Payment mode">
        {(
          [
            { id: "gasless", title: "Gasless", tag: "EIP-3009", desc: isTrial ? "Not needed: a trial needs no payment." : gaslessAvailable ? "Sign once. A relayer submits it. You need no tQDAY." : "Off: set RELAYER_PRIVATE_KEY in web/.env.local to enable." },
            { id: "standard", title: "Standard", tag: "approve + subscribe", desc: isTrial ? "One transaction, no approval, no payment." : "Approve price × periods, then subscribe. You pay gas." },
          ] as const
        ).map((m) => (
          <button
            key={m.id}
            type="button"
            role="radio"
            className="mode"
            aria-checked={effectiveMode === m.id}
            disabled={busy || (m.id === "gasless" && (!gaslessAvailable || isTrial))}
            onClick={() => reset(m.id)}
          >
            <span className="mode-top">
              {m.title}
              <span className="tag">{m.tag}</span>
            </span>
            <span className="mode-desc">{m.desc}</span>
          </button>
        ))}
      </div>

      {effectiveMode === "standard" && !isTrial && (
        <label className="field">
          <span>Auto-renew: pre-authorize how many periods? (bounded — never unlimited)</span>
          <select value={periods} onChange={(e) => setPeriods(Number(e.target.value))}>
            {[1, 2, 3, 6, 12].map((n) => (
              <option key={n} value={n}>
                {n} period{n === 1 ? "" : "s"} · {formatPrice(plan.price * BigInt(n))} {token.symbol} total
              </option>
            ))}
          </select>
        </label>
      )}

      <ol className="steps">
        {steps.map((s, i) => {
          const done = step > i;
          const active = busy && step === i;
          return (
            <li key={s.title} className={`step ${done ? "done" : active ? "active" : ""}`}>
              <div className="step-dot">{done ? <CheckIcon /> : i + 1}</div>
              <div className="step-body">
                <div className="step-top">
                  <span className="step-title">{s.title}</span>
                  <span className="step-state">{done ? "Done" : active ? "In progress…" : "Waiting"}</span>
                </div>
                <p className="step-who">{s.who}</p>
              </div>
            </li>
          );
        })}
      </ol>

      {!enoughBalance && phase !== "done" && (
        <div className="notice warn" role="status">
          <strong>Not enough {token.symbol}</strong>
          <span>
            The first period needs {formatPrice(plan.price)} {token.symbol}. See the <Link href="/">Setup</Link> page for how to get test
            tokens.
          </span>
        </div>
      )}

      {error && (
        <div className="notice bad" role="alert">
          <strong>Subscription didn&apos;t go through</strong>
          <span>{error}</span>
        </div>
      )}

      {phase === "done" && txHash && (
        <div className="notice good" role="status">
          <div className="row-between">
            <strong>
              Subscribed{subId !== null ? ` · #${subId.toString()}` : ""} — first period paid
              {isTrial ? " (trial, nothing charged)" : ""}
            </strong>
            <span style={{ display: "flex", gap: 16 }}>
              {hasExplorer && (
                <a href={txUrl(txHash)} target="_blank" rel="noreferrer">
                  Explorer
                </a>
              )}
              <Link href="/subscriptions">My subscriptions</Link>
            </span>
          </div>
        </div>
      )}

      <button type="button" className="btn big block" disabled={ctaDisabled} onClick={onSubscribe}>
        {cta}
      </button>
      <p className="fine">
        {effectiveMode === "gasless"
          ? "The signature is valid for 10 minutes, for exactly one period's price, and only for this plan."
          : isTrial
            ? "The trial is free. The first payment is due when the trial ends — the keeper collects it if you approved it."
            : "The approval is bounded to the periods you chose — never unlimited. Cancel any time on My subscriptions."}
      </p>
    </article>
  );
}
