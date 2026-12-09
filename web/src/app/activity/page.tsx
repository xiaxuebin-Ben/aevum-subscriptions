"use client";

import { getLogsChunked, subscriptionAbi, txUrl } from "@aevum-kit/aevum";
import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useState } from "react";
import { getAbiItem, type PublicClient } from "viem";
import { useAccount, usePublicClient } from "wagmi";
import { useToken } from "@/components/useToken";
import { useNetwork } from "@/lib/network";
import { formatPrice, short } from "@/lib/order";

const WINDOWS = [
  { blocks: 1_000n, label: "Last 1k blocks" },
  { blocks: 5_000n, label: "Last 5k blocks" },
  { blocks: 20_000n, label: "Last 20k blocks" },
];

export default function ActivityPage() {
  const { net } = useNetwork();
  const appChain = net.chain;
  const manager = net.subscription;
  const deployBlock = net.deployBlock;
  const hasExplorer = net.hasExplorer;
  const client = usePublicClient({ chainId: appChain.id }) as PublicClient | undefined;
  const { address } = useAccount();
  const token = useToken();
  const [windowSize, setWindowSize] = useState(5_000n);
  const [onlyMine, setOnlyMine] = useState(false);
  const [progress, setProgress] = useState(0);

  const logs = useQuery({
    queryKey: ["sub-logs", appChain.id, manager, windowSize.toString(), onlyMine ? address : null],
    enabled: Boolean(client && manager),
    queryFn: async () => {
      const head = await client!.getBlockNumber();
      let from = head > windowSize ? head - windowSize + 1n : 0n;
      if (deployBlock !== undefined && deployBlock > from) from = deployBlock;
      setProgress(0);
      const charged = await getLogsChunked(client!, {
        address: manager!,
        event: getAbiItem({ abi: subscriptionAbi, name: "Charged" }),
        args: onlyMine && address ? { subscriber: address } : undefined,
        fromBlock: from,
        toBlock: head,
        onProgress: (done, total) => setProgress(total ? Number((done * 50n) / total) : 50),
      });
      const subscribed = await getLogsChunked(client!, {
        address: manager!,
        event: getAbiItem({ abi: subscriptionAbi, name: "Subscribed" }),
        args: onlyMine && address ? { subscriber: address } : undefined,
        fromBlock: from,
        toBlock: head,
        onProgress: (done, total) => setProgress(50 + (total ? Number((done * 50n) / total) : 50)),
      });
      const items = [
        ...charged.map((l) => ({ kind: "Charged" as const, log: l })),
        ...subscribed.map((l) => ({ kind: "Subscribed" as const, log: l })),
      ].sort((a, b) => Number((b.log.blockNumber ?? 0n) - (a.log.blockNumber ?? 0n)));
      return { from, head, items };
    },
  });

  const total =
    logs.data?.items.reduce(
      (sum, i) => sum + (i.kind === "Charged" ? (i.log.args.amount ?? 0n) : (i.log.args.amountPaid ?? 0n)),
      0n,
    ) ?? 0n;

  return (
    <main className="shell">
      <div className="page-head">
        <div>
          <p className="eyebrow">On-chain receipts</p>
          <h1>Payment activity</h1>
          <p className="lede">
            Every <code>Subscribed</code> and <code>Charged</code> event from your SubscriptionManager. Aevum serves at most 1,000 blocks
            per <code>eth_getLogs</code> call, so the app reads in chunks.
          </p>
        </div>
        {logs.data && (
          <div className="score">
            <span className="score-num">{logs.data.items.length}</span>
            <span className="fine">
              events · {formatPrice(total, token.decimals)} {token.symbol} collected
            </span>
          </div>
        )}
      </div>

      {!manager ? (
        <div className="card empty">
          No SubscriptionManager configured for {net.label}. Set <code>NEXT_PUBLIC_SUBSCRIPTION_{net.key.toUpperCase()}</code> in{" "}
          <code>web/.env.local</code>.
        </div>
      ) : (
        <section className="card flush">
          <div style={{ display: "flex", flexWrap: "wrap", gap: 10, alignItems: "center", padding: "16px 20px", borderBottom: "1px solid var(--line)" }}>
            {WINDOWS.map((w) => (
              <button
                key={w.label}
                type="button"
                className={`btn small ${windowSize === w.blocks ? "" : "secondary"}`}
                aria-pressed={windowSize === w.blocks}
                onClick={() => setWindowSize(w.blocks)}
              >
                {w.label}
              </button>
            ))}
            <label style={{ display: "inline-flex", gap: 8, alignItems: "center", marginLeft: "auto", fontSize: 14, color: "var(--text-muted)" }}>
              <input type="checkbox" checked={onlyMine} disabled={!address} onChange={(e) => setOnlyMine(e.target.checked)} />
              Only my subscriptions
            </label>
          </div>

          {logs.isFetching && (
            <div style={{ padding: "16px 20px" }} aria-live="polite">
              <div className="progress" role="progressbar" aria-valuenow={progress} aria-valuemin={0} aria-valuemax={100}>
                <span style={{ width: `${progress}%` }} />
              </div>
              <p className="fine" style={{ marginTop: 8 }}>
                Scanning {windowSize.toLocaleString("en-US")} blocks, 1,000 at a time… {progress}%
              </p>
            </div>
          )}

          {logs.error && <p className="empty">Couldn&apos;t read events: {(logs.error as Error).message}</p>}

          {logs.data && logs.data.items.length === 0 && !logs.isFetching && (
            <p className="empty">
              No subscription events in blocks {logs.data.from.toString()}–{logs.data.head.toString()}. <Link href="/plans">Subscribe to a plan</Link>.
            </p>
          )}

          {logs.data && logs.data.items.length > 0 && (
            <div className="table-wrap">
              <table className="data">
                <thead>
                  <tr>
                    <th>Event</th>
                    <th>Subscription</th>
                    <th>Subscriber</th>
                    <th className="right">Amount</th>
                    <th className="right">Block</th>
                    <th>Links</th>
                  </tr>
                </thead>
                <tbody>
                  {logs.data.items.map(({ kind, log: l }) => (
                    <tr key={`${l.transactionHash}-${l.logIndex}`}>
                      <td>{kind}</td>
                      <td className="mono">#{l.args.subscriptionId?.toString() ?? "—"}</td>
                      <td className="mono">{short(l.args.subscriber ?? "")}</td>
                      <td className="right num">
                        {formatPrice(kind === "Charged" ? (l.args.amount ?? 0n) : (l.args.amountPaid ?? 0n), token.decimals)} {token.symbol}
                        {kind === "Charged" && l.args.periodIndex !== undefined ? ` · period ${Number(l.args.periodIndex) + 1}` : ""}
                      </td>
                      <td className="right num">{l.blockNumber?.toString()}</td>
                      <td style={{ display: "flex", gap: 14 }}>
                        {hasExplorer && l.transactionHash && (
                          <a href={txUrl(l.transactionHash)} target="_blank" rel="noreferrer">
                            Tx
                          </a>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}
    </main>
  );
}
