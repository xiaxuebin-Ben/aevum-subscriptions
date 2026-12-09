"use client";

import { authorizationWindow, erc20Abi, subscriptionAbi, subscriptionTypedData, txUrl } from "@aevum-kit/aevum";
import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useState } from "react";
import { type Hash } from "viem";
import { useAccount, useConfig, useReadContract, useReadContracts } from "wagmi";
import { readContract, signTypedData, simulateContract, waitForTransactionReceipt, writeContract } from "wagmi/actions";
import { useToken } from "@/components/useToken";
import { useNetwork } from "@/lib/network";
import { explain } from "@/lib/errors";
import { formatDate, formatDueIn, formatPeriod, formatPrice, short } from "@/lib/order";

type SubView = {
  id: bigint;
  subscriber: string;
  planId: bigint;
  nextDue: number;
  paidUntil: number;
  paidPeriods: number;
  cancelled: boolean;
};

type PlanView = {
  merchant: string;
  price: bigint;
  period: number;
  trial: number;
  active: boolean;
  name: string;
};

export default function SubscriptionsPage() {
  const { net } = useNetwork();
  const appChain = net.chain;
  const manager = net.subscription;
  const hasExplorer = net.hasExplorer;
  const config = useConfig();
  const { address, isConnected, chainId } = useAccount();
  const onChain = isConnected && chainId === appChain.id;
  const token = useToken();
  const nowSeconds = Math.floor(Date.now() / 1000);

  const count = useReadContract({
    address: manager,
    abi: subscriptionAbi,
    functionName: "nextSubscriptionId",
    chainId: appChain.id,
    query: { enabled: Boolean(manager) },
  });
  const subCount = count.data ?? 0n;
  const subIds = Array.from({ length: Number(subCount) }, (_, i) => BigInt(i));
  const subReads = useReadContracts({
    contracts: subIds.map((id) => ({
      address: manager!,
      abi: subscriptionAbi,
      functionName: "subscriptionOf",
      args: [id],
      chainId: appChain.id,
    })),
    query: { enabled: Boolean(manager) && subCount > 0n },
  });
  const allSubs: SubView[] = subIds
    .map((id, i) => {
      const s = subReads.data?.[i]?.result as
        | { subscriber: string; planId: bigint; nextDue: number; paidUntil: number; paidPeriods: number; cancelled: boolean }
        | undefined;
      if (!s || s.subscriber === "0x0000000000000000000000000000000000000000") return null;
      return { id, ...s };
    })
    .filter((s): s is SubView => s !== null);

  const mySubs = address ? allSubs.filter((s) => s.subscriber.toLowerCase() === address.toLowerCase()) : [];
  const myPlanIds = [...new Set(mySubs.map((s) => s.planId.toString()))];
  const planReads = useReadContracts({
    contracts: myPlanIds.map((id) => ({
      address: manager!,
      abi: subscriptionAbi,
      functionName: "planOf",
      args: [BigInt(id)],
      chainId: appChain.id,
    })),
    query: { enabled: Boolean(manager) && myPlanIds.length > 0 },
  });
  const plansById = new Map<string, PlanView>();
  myPlanIds.forEach((id, i) => {
    const raw = planReads.data?.[i]?.result as
      | { merchant: string; price: bigint; period: bigint; trial: bigint; active: boolean; name: string }
      | undefined;
    if (raw) plansById.set(id, { ...raw, period: Number(raw.period), trial: Number(raw.trial) });
  });

  // ---- merchant panel: my plans + withdrawable balance ----
  const planCount = useReadContract({
    address: manager,
    abi: subscriptionAbi,
    functionName: "nextPlanId",
    chainId: appChain.id,
    query: { enabled: Boolean(manager) },
  });
  const myMerchantBalance = useReadContract({
    address: manager,
    abi: subscriptionAbi,
    functionName: "merchantBalance",
    args: address ? [address] : undefined,
    chainId: appChain.id,
    query: { enabled: Boolean(manager) && Boolean(address) },
  });
  const [withdrawing, setWithdrawing] = useState(false);
  const [withdrawMsg, setWithdrawMsg] = useState<{ kind: "ok" | "err"; text: string; hash?: Hash } | null>(null);

  async function onWithdraw() {
    if (!address || !manager) return;
    setWithdrawMsg(null);
    setWithdrawing(true);
    try {
      const { request } = await simulateContract(config, {
        account: address,
        address: manager,
        abi: subscriptionAbi,
        functionName: "withdraw",
        chainId: appChain.id,
      });
      const hash = await writeContract(config, request);
      const receipt = await waitForTransactionReceipt(config, { hash, chainId: appChain.id });
      if (receipt.status !== "success") throw new Error("The transaction reverted on chain.");
      setWithdrawMsg({ kind: "ok", text: "Withdrawn to your wallet.", hash });
      myMerchantBalance.refetch();
    } catch (e) {
      setWithdrawMsg({ kind: "err", text: explain(e) });
    } finally {
      setWithdrawing(false);
    }
  }

  const refetchAll = () => {
    count.refetch();
    subReads.refetch();
    planReads.refetch();
  };

  return (
    <main className="shell">
      <div className="page-head">
        <div>
          <p className="eyebrow">Your subscriptions</p>
          <h1>My subscriptions</h1>
          <p className="lede">
            Everything you&apos;re subscribed to, when the next payment is due, and what the keeper will collect. Cancel any time —
            paid time still runs to the end of the period.
          </p>
        </div>
      </div>

      {!manager ? (
        <div className="card empty">
          No SubscriptionManager configured for {net.label}. Set <code>NEXT_PUBLIC_SUBSCRIPTION_{net.key.toUpperCase()}</code> in{" "}
          <code>web/.env.local</code>.
        </div>
      ) : !isConnected ? (
        <div className="card empty">Connect your wallet to see your subscriptions.</div>
      ) : subReads.isLoading ? (
        <div className="card empty">Loading subscriptions…</div>
      ) : mySubs.length === 0 ? (
        <div className="card empty">
          You have no subscriptions on {net.label} yet. <Link href="/plans">Browse plans</Link>.
        </div>
      ) : (
        <div className="grid-2">
          {mySubs.map((s) => (
            <SubscriptionCard
              key={s.id.toString()}
              sub={s}
              plan={plansById.get(s.planId.toString())}
              nowSeconds={nowSeconds}
              onChanged={refetchAll}
            />
          ))}
        </div>
      )}

      {isConnected && address && (
        <section className="card stack" style={{ marginTop: 24 }} aria-label="Merchant panel">
          <div>
            <h2>Merchant panel</h2>
            <p className="sub">
              Earnings from all your plans accrue in the contract. Withdraw them to your wallet whenever you like.
            </p>
          </div>
          <dl className="kv" style={{ fontSize: 14 }}>
            <dt>Withdrawable balance</dt>
            <dd>
              {myMerchantBalance.data !== undefined
                ? `${formatPrice(myMerchantBalance.data)} ${token.symbol}`
                : "—"}
            </dd>
            <dt>Plans on this network</dt>
            <dd>{planCount.data !== undefined ? planCount.data.toString() : "—"}</dd>
          </dl>
          {withdrawMsg && (
            <div className={`notice ${withdrawMsg.kind === "ok" ? "good" : "bad"}`} role="status">
              <strong>{withdrawMsg.kind === "ok" ? "Done" : "Withdrawal didn't go through"}</strong>
              <span>
                {withdrawMsg.text}{" "}
                {withdrawMsg.hash && hasExplorer && (
                  <a href={txUrl(withdrawMsg.hash)} target="_blank" rel="noreferrer">
                    Explorer
                  </a>
                )}
              </span>
            </div>
          )}
          <div>
            <button
              type="button"
              className="btn big"
              disabled={!onChain || withdrawing || !myMerchantBalance.data || myMerchantBalance.data === 0n}
              onClick={onWithdraw}
            >
              {withdrawing ? "Check your wallet…" : "Withdraw earnings"}
            </button>
          </div>
          <p className="fine">The keeper that collects renewals never touches this balance — only the merchant can withdraw it.</p>
        </section>
      )}
    </main>
  );
}

function statusOf(s: SubView, nowSeconds: number): { label: string; good: boolean } {
  if (s.cancelled) return { label: "Cancelled", good: false };
  if (nowSeconds > s.nextDue + 7 * 86400) return { label: "Lapsed", good: false };
  if (nowSeconds >= s.nextDue) return { label: "Payment due", good: false };
  return { label: "Active", good: true };
}

function SubscriptionCard({
  sub,
  plan,
  nowSeconds,
  onChanged,
}: {
  sub: SubView;
  plan: PlanView | undefined;
  nowSeconds: number;
  onChanged: () => void;
}) {
  const { net } = useNetwork();
  const appChain = net.chain;
  const manager = net.subscription;
  const hasExplorer = net.hasExplorer;
  const config = useConfig();
  const { address, chainId } = useAccount();
  const onChain = Boolean(address) && chainId === appChain.id;
  const token = useToken();

  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ kind: "ok" | "err"; text: string; hash?: Hash } | null>(null);

  const relay = useQuery({
    queryKey: ["relay-status", appChain.id],
    queryFn: async () =>
      (await fetch(`/api/relay?chainId=${appChain.id}`)).json() as Promise<{ enabled: boolean; relayer: string | null }>,
  });
  const gaslessAvailable = relay.data?.enabled ?? false;

  const status = statusOf(sub, nowSeconds);
  const isDue = !sub.cancelled && nowSeconds >= sub.nextDue && nowSeconds <= sub.nextDue + 7 * 86400;
  const allowance = useReadContract({
    address: token.address,
    abi: erc20Abi,
    functionName: "allowance",
    args: address && manager ? [address, manager] : undefined,
    chainId: appChain.id,
    query: { enabled: Boolean(address) && Boolean(manager) && Boolean(token.address) },
  });
  const allowancePeriods =
    plan && allowance.data !== undefined ? Number(allowance.data / plan.price) : null;

  async function run(label: string, fn: () => Promise<Hash>) {
    setMsg(null);
    setBusy(label);
    try {
      const hash = await fn();
      const receipt = await waitForTransactionReceipt(config, { hash, chainId: appChain.id });
      if (receipt.status !== "success") throw new Error("The transaction reverted on chain. Nothing was charged.");
      setMsg({ kind: "ok", text: "Confirmed on chain.", hash });
      allowance.refetch();
      onChanged();
    } catch (e) {
      setMsg({ kind: "err", text: explain(e) });
    } finally {
      setBusy(null);
    }
  }

  async function payNowStandard() {
    if (!address || !manager || !token.address || !plan) throw new Error("Connect your wallet first.");
    // Top the allowance up to exactly one period if needed.
    if ((allowance.data ?? 0n) < plan.price) {
      const approveHash = await writeContract(config, {
        address: token.address,
        abi: erc20Abi,
        functionName: "approve",
        args: [manager, plan.price],
        chainId: appChain.id,
      });
      await waitForTransactionReceipt(config, { hash: approveHash, chainId: appChain.id });
    }
    const { request } = await simulateContract(config, {
      account: address,
      address: manager,
      abi: subscriptionAbi,
      functionName: "charge",
      args: [sub.id],
      chainId: appChain.id,
    });
    return writeContract(config, request);
  }

  async function payNowGasless() {
    if (!address || !manager || !token.address || !plan) throw new Error("Connect your wallet first.");
    const nonce = await readContract(config, {
      address: manager,
      abi: subscriptionAbi,
      functionName: "authorizationNonce",
      args: [address, sub.planId, sub.paidPeriods],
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
    const res = await fetch("/api/relay", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        type: "charge",
        chainId: appChain.id,
        subscriptionId: sub.id.toString(),
        from: address,
        amount: plan.price.toString(),
        validAfter: validAfter.toString(),
        validBefore: validBefore.toString(),
        signature,
      }),
    });
    const data = (await res.json()) as { hash?: Hash; error?: string };
    if (!res.ok || !data.hash) throw new Error(data.error ?? "The relayer didn't accept the payment.");
    return data.hash;
  }

  async function onCancel() {
    if (!address || !manager) return;
    await run("cancel", async () => {
      const { request } = await simulateContract(config, {
        account: address,
        address: manager,
        abi: subscriptionAbi,
        functionName: "cancel",
        args: [sub.id],
        chainId: appChain.id,
      });
      return writeContract(config, request);
    });
  }

  return (
    <article className="card stack">
      <div className="check-top" style={{ alignItems: "baseline" }}>
        <h2>
          {plan?.name ?? `Plan #${sub.planId.toString()}`}{" "}
          <span className="mono" style={{ color: "var(--text-muted)", fontSize: 13 }}>sub #{sub.id.toString()}</span>
        </h2>
        <span className="pill">
          <span className={`dot ${status.good ? "" : "bad"}`} />
          {status.label}
        </span>
      </div>
      <dl className="kv" style={{ fontSize: 14 }}>
        <dt>Price</dt>
        <dd>
          {plan ? `${formatPrice(plan.price)} ${token.symbol} / ${formatPeriod(plan.period)}` : "—"}
        </dd>
        <dt>Paid through</dt>
        <dd>{formatDate(sub.paidUntil)}</dd>
        <dt>Next payment</dt>
        <dd>
          {formatDate(sub.nextDue)} · {formatDueIn(sub.nextDue, nowSeconds)}
        </dd>
        <dt>Periods paid</dt>
        <dd>{sub.paidPeriods}</dd>
        <dt>Auto-renew allowance left</dt>
        <dd>
          {allowancePeriods === null ? "—" : allowancePeriods === 0 ? "None — the keeper can't collect until you approve or sign" : `${allowancePeriods} period${allowancePeriods === 1 ? "" : "s"}`}
        </dd>
        <dt>Merchant</dt>
        <dd>{plan ? short(plan.merchant) : "—"}</dd>
      </dl>

      {msg && (
        <div className={`notice ${msg.kind === "ok" ? "good" : "bad"}`} role="status">
          <strong>{msg.kind === "ok" ? "Done" : "That didn't go through"}</strong>
          <span>
            {msg.text}{" "}
            {msg.hash && hasExplorer && (
              <a href={txUrl(msg.hash)} target="_blank" rel="noreferrer">
                Explorer
              </a>
            )}
          </span>
        </div>
      )}

      <div style={{ display: "flex", flexWrap: "wrap", gap: 10 }}>
        {isDue && (
          <>
            <button
              type="button"
              className="btn"
              disabled={!onChain || busy !== null}
              onClick={() => run("pay-standard", payNowStandard)}
            >
              {busy === "pay-standard" ? "Check your wallet…" : "Pay now (standard)"}
            </button>
            <button
              type="button"
              className="btn secondary"
              disabled={!onChain || busy !== null || !gaslessAvailable}
              onClick={() => run("pay-gasless", payNowGasless)}
              title={gaslessAvailable ? "Sign; the relayer pays the gas" : "Gasless mode is off (no relayer configured)"}
            >
              {busy === "pay-gasless" ? "Waiting for relayer…" : "Pay now (gasless)"}
            </button>
          </>
        )}
        {!sub.cancelled && (
          <button type="button" className="btn ghost" disabled={!onChain || busy !== null} onClick={onCancel}>
            {busy === "cancel" ? "Check your wallet…" : "Cancel subscription"}
          </button>
        )}
      </div>
      <p className="fine">
        {isDue
          ? "This period is due. The keeper collects it automatically if you pre-approved enough periods; otherwise pay here."
          : sub.cancelled
            ? "Cancelled. No further charges; service runs to the end of the paid period."
            : "The keeper collects the next period automatically when it's due, if your approval covers it."}
      </p>
      <p className="fine">
        <Link href="/activity">See payment history</Link>
      </p>
    </article>
  );
}
