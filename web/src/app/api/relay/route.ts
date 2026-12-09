import { NextResponse } from "next/server";
import {
  BaseError,
  createPublicClient,
  createWalletClient,
  http,
  isAddress,
  isHex,
  parseSignature,
  type Hex,
} from "viem";
import { nonceManager, privateKeyToAccount, type PrivateKeyAccount } from "viem/accounts";
import { aevumFork, isAnvilAccount, localAnvil, subscriptionAbi } from "@aevum-kit/aevum";
import { defaultNetwork, networkByChainId, type Network } from "@/lib/env";
import { explain } from "@/lib/errors";

/**
 * The relayer behind "Gasless" subscriptions. The subscriber only signs an EIP-3009
 * authorization; this route submits `subscribeWithAuthorization` (first period) or
 * `chargeWithAuthorization` (a renewal) and pays the gas from RELAYER_PRIVATE_KEY.
 *
 * Anyone on the internet can call this route, and every transaction it sends costs YOUR gas.
 * The rails, in the order they run:
 *  1. Only YOUR SubscriptionManager, only those two functions. It never forwards arbitrary calls.
 *  2. Only the plan's stored price, read from the contract — never a price from the request.
 *     A signature for any other amount is refused before simulation.
 *  3. The signature must be for the exact nonce the contract expects
 *     (`authorizationNonce(subscriber, planId, periodIndex)`), so it can't be replayed for
 *     another plan or another period. And its window must expire within 1 hour.
 *  4. Not already subscribed / not already charged for this period, and not already being submitted.
 *  5. Simulated first, so a bad or expired signature costs nothing.
 *  6. Rate limits per IP and per subscriber, and a daily cap on transactions.
 *
 * The limits below live in this process's memory. That's fine for `next start` on one server.
 * On serverless (Vercel, Netlify…) every instance has its own copy and loses it on a cold start:
 * move them to a shared store (Redis, Upstash, your database) before you rely on them.
 */
export const runtime = "nodejs";

const MAX_WINDOW_SECONDS = 3600n;
const PER_IP_PER_MINUTE = 10;
const PER_PAYER_PER_MINUTE = 3;
const DAILY_TX_LIMIT = Number(process.env.RELAYER_DAILY_TX_LIMIT ?? 500);
const IN_FLIGHT_MS = 120_000;
const LOCAL_CHAINS = new Set<number>([localAnvil.id, aevumFork.id]);
const isDev = process.env.NODE_ENV !== "production";

// One account for the whole process, so viem's nonce manager can hand out nonces to
// concurrent requests without two transactions colliding.
let cachedAccount: PrivateKeyAccount | null | undefined;
function relayer(): PrivateKeyAccount | undefined {
  if (cachedAccount !== undefined) return cachedAccount ?? undefined;
  const raw = process.env.RELAYER_PRIVATE_KEY?.trim();
  const key = (raw?.startsWith("0x") ? raw : `0x${raw ?? ""}`) as Hex;
  cachedAccount = raw && isHex(key) && key.length === 66 ? privateKeyToAccount(key, { nonceManager }) : null;
  return cachedAccount ?? undefined;
}

/** anvil's default keys are public. On a real network, bots would empty that relayer in seconds. */
function usable(account: PrivateKeyAccount | undefined, net: Network): PrivateKeyAccount | undefined {
  if (!account) return undefined;
  if (isAnvilAccount(account.address) && !LOCAL_CHAINS.has(net.chain.id)) return undefined;
  return account;
}

// ---- in-memory limits (see the note at the top) ----
const hits = new Map<string, number[]>();
function limited(bucket: string, max: number): boolean {
  const now = Date.now();
  const recent = (hits.get(bucket) ?? []).filter((t) => now - t < 60_000);
  recent.push(now);
  hits.set(bucket, recent);
  if (hits.size > 10_000) {
    for (const [k, times] of hits) if (times.every((t) => now - t >= 60_000)) hits.delete(k);
  }
  return recent.length > max;
}

let day = "";
let sentToday = 0;
function overDailyLimit(): boolean {
  const today = new Date().toISOString().slice(0, 10);
  if (today !== day) {
    day = today;
    sentToday = 0;
  }
  return sentToday >= DAILY_TX_LIMIT;
}

const inFlight = new Map<string, number>();
function claimInFlight(key: string): boolean {
  const now = Date.now();
  for (const [k, t] of inFlight) if (now - t > IN_FLIGHT_MS) inFlight.delete(k);
  if (inFlight.has(key)) return false;
  inFlight.set(key, now);
  return true;
}

/**
 * The caller's IP. Clients can write any X-Forwarded-For they like, so never trust its first entry.
 * Set TRUSTED_IP_HEADER to the header your host sets itself (Vercel: x-vercel-forwarded-for,
 * Cloudflare: cf-connecting-ip). Otherwise this takes the entry your own proxy appended last.
 */
function clientIp(req: Request): string {
  const trusted = process.env.TRUSTED_IP_HEADER?.trim().toLowerCase();
  if (trusted) return req.headers.get(trusted)?.split(",")[0]?.trim() || "unknown";
  const xff = req.headers.get("x-forwarded-for");
  if (xff) return xff.split(",").at(-1)?.trim() || "unknown";
  return req.headers.get("x-real-ip")?.trim() || "unknown";
}

const isUint = (v: unknown): v is string => typeof v === "string" && /^\d{1,78}$/.test(v);
const fail = (error: string, status = 400) => NextResponse.json({ error }, { status });

/** The configured network a request is for. No chainId means the default network. */
function networkFor(chainId: unknown): Network | undefined {
  if (chainId === undefined || chainId === null || chainId === "") return defaultNetwork;
  return networkByChainId(Number(chainId));
}

/** GET /api/relay?chainId=… tells the app whether gasless mode is available on that network. */
export async function GET(req: Request) {
  const net = networkFor(new URL(req.url).searchParams.get("chainId"));
  const account = net ? usable(relayer(), net) : undefined;
  return NextResponse.json({ enabled: Boolean(account && net?.subscription), relayer: account?.address ?? null });
}

export async function POST(req: Request) {
  if (limited(`ip:${clientIp(req)}`, PER_IP_PER_MINUTE)) return fail("Too many requests. Wait a minute.", 429);

  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return fail("Invalid JSON.");
  }

  // Only networks the app is configured for, and only their SubscriptionManager.
  const net = networkFor(body.chainId);
  if (!net) return fail("This network isn't enabled in the app.");
  const account = usable(relayer(), net);
  const manager = net.subscription;
  if (!account || !manager) {
    // Which settings are missing is useful while you build, and nobody else's business once deployed.
    return fail(
      isDev
        ? `Gasless mode is off on ${net.label}. Set RELAYER_PRIVATE_KEY (not an anvil key, except on local chains) and NEXT_PUBLIC_SUBSCRIPTION_${net.key.toUpperCase()} in web/.env.local.`
        : "Gasless mode isn't available right now. Use Standard mode.",
      503,
    );
  }

  const { type, planId, subscriptionId, from, amount, validAfter, validBefore, signature } = body;
  if (
    !(type === "subscribe" || type === "charge") ||
    !(typeof from === "string" && isAddress(from)) ||
    !isUint(amount) ||
    !isUint(validAfter) ||
    !isUint(validBefore) ||
    !(typeof signature === "string" && isHex(signature))
  ) {
    return fail("Malformed subscription request.");
  }
  if (type === "subscribe" && !isUint(planId)) return fail("Malformed subscription request.");
  if (type === "charge" && !isUint(subscriptionId)) return fail("Malformed subscription request.");

  const now = BigInt(Math.floor(Date.now() / 1000));
  if (BigInt(validBefore) > now + MAX_WINDOW_SECONDS) return fail("Signature window is too long (max 1 hour).");
  if (limited(`payer:${from.toLowerCase()}`, PER_PAYER_PER_MINUTE)) return fail("Too many requests from this address. Wait a minute.", 429);

  let v: bigint | undefined, r: Hex, s: Hex, yParity: number | undefined;
  try {
    ({ v, r, s, yParity } = parseSignature(signature));
  } catch {
    return fail("Invalid signature.");
  }
  const vNum = v !== undefined ? Number(v) : 27 + (yParity ?? 0);

  const transport = http();
  const client = createPublicClient({ chain: net.chain, transport });
  const wallet = createWalletClient({ account, chain: net.chain, transport });

  // ---- resolve the plan + the exact price, from the contract, never from the request ----
  let plan: { price: bigint; period: bigint; trial: bigint; active: boolean; merchant: string };
  let flightKey: string;
  if (type === "subscribe") {
    const p = (await client.readContract({
      address: manager,
      abi: subscriptionAbi,
      functionName: "planOf",
      args: [BigInt(planId as string)],
    })) as unknown as typeof plan;
    if (p.merchant === "0x0000000000000000000000000000000000000000") return fail("That plan doesn't exist.");
    if (!p.active) return fail("That plan is paused.");
    if (p.trial > 0n) return fail("Trial plans need no payment — subscribe in Standard mode.");
    plan = p;
    flightKey = `${net.chain.id}:sub:${(from as string).toLowerCase()}:${planId}`;
  } else {
    const sub = (await client.readContract({
      address: manager,
      abi: subscriptionAbi,
      functionName: "subscriptionOf",
      args: [BigInt(subscriptionId as string)],
    })) as unknown as {
      subscriber: string;
      planId: bigint;
      nextDue: bigint;
      paidUntil: bigint;
      paidPeriods: number;
      cancelled: boolean;
    };
    if (sub.subscriber === "0x0000000000000000000000000000000000000000") return fail("That subscription doesn't exist.");
    if (sub.subscriber.toLowerCase() !== (from as string).toLowerCase()) return fail("Only the subscriber can pay for this subscription.");
    if (sub.cancelled) return fail("This subscription is cancelled.");
    const p = (await client.readContract({
      address: manager,
      abi: subscriptionAbi,
      functionName: "planOf",
      args: [sub.planId],
    })) as unknown as typeof plan;
    if (!p.active) return fail("That plan is paused.");
    plan = p;
    flightKey = `${net.chain.id}:charge:${subscriptionId}`;
  }

  // The amount must be exactly the plan's stored price.
  if (BigInt(amount as string) !== plan.price) return fail("The amount doesn't match this plan's price.");

  if (!claimInFlight(flightKey)) return fail("This payment is already being submitted.", 409);
  try {
    if (overDailyLimit()) {
      inFlight.delete(flightKey);
      return fail("The relayer reached its daily limit. Use Standard mode.", 503);
    }

    const call =
      type === "subscribe"
        ? {
            account,
            address: manager,
            abi: subscriptionAbi,
            functionName: "subscribeWithAuthorization",
            args: [BigInt(planId as string), from as Hex, BigInt(validAfter as string), BigInt(validBefore as string), vNum, r, s],
          }
        : {
            account,
            address: manager,
            abi: subscriptionAbi,
            functionName: "chargeWithAuthorization",
            args: [BigInt(subscriptionId as string), BigInt(validAfter as string), BigInt(validBefore as string), vNum, r, s],
          };
    // Simulate first: a bad, expired or already-used signature fails here, costing nothing.
    // The simulation also enforces the contract's own checks (nonce binding, 1-hour window,
    // payment due, not cancelled) before any gas is spent.
    await client.simulateContract(call as never);
    const hash = await wallet.writeContract({ ...call, type: "legacy" } as never);
    sentToday++;

    // For a subscribe, report the new subscription id (the next Subscribed event's topic).
    let subscriptionIdOut: string | undefined;
    if (type === "subscribe") {
      const receipt = await client.waitForTransactionReceipt({ hash });
      const subLog = receipt.logs.find((l) => l.address.toLowerCase() === manager.toLowerCase());
      if (subLog && subLog.topics[1]) subscriptionIdOut = BigInt(subLog.topics[1]).toString();
    }
    return NextResponse.json({ hash, ...(subscriptionIdOut ? { subscriptionId: subscriptionIdOut } : {}) });
  } catch (e) {
    inFlight.delete(flightKey);
    // Out of gas here means the RELAYER is out of gas, not the subscriber.
    if (e instanceof BaseError && /insufficient funds/i.test(e.message)) {
      console.error("[relay] relayer is out of gas", account.address);
      return fail("The relayer is out of gas. Use Standard mode for now.", 503);
    }
    return fail(explain(e));
  }
}
