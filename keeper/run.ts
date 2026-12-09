/**
 * Aevum Subscriptions keeper.
 *
 * A tiny off-chain bot that collects due subscription payments. Run it on a
 * schedule (cron, every hour) or once by hand:
 *
 *   MANAGER_ADDRESS=0x... KEEPER_PRIVATE_KEY=0x... RPC_URL=https://rpc-test.qday.info pnpm start
 *   MANAGER_ADDRESS=0x... RPC_URL=http://127.0.0.1:8555 pnpm dry-run   # list only, send nothing
 *
 * Safety rails — the keeper can only do what the contract already enforces, and it
 * checks everything before it sends:
 *   1. Only YOUR SubscriptionManager (MANAGER_ADDRESS). It never calls another contract.
 *   2. Only `charge(subscriptionId)` — never subscribe/cancel/withdraw on anyone's behalf.
 *   3. Only the plan's stored price, exactly once per period: it reads the
 *      subscription on-chain and skips anything not due, already paid, cancelled,
 *      lapsed, or on a paused plan.
 *   4. It checks the subscriber's allowance first and skips subscriptions that
 *      cannot pay (allowance < price or balance < price) instead of burning gas.
 *   5. Every charge is SIMULATED first; a simulation failure is logged and skipped.
 *   6. Legacy (type 0) transactions, 1 gwei gas price (Aevum convention).
 *   7. A subscription being charged right now is skipped: the keeper re-reads state
 *      just before sending, and the contract itself rejects a second charge for the
 *      same period, so a double-charge is impossible even if two keepers race.
 *
 * The keeper key only needs a little tQDAY for gas. It never holds tUSD8 and cannot
 * move anyone's funds except through the contract's `charge`, which pays the
 * MERCHANT — never the keeper. Use a fresh wallet; never a wallet that holds value.
 */
import {
  createPublicClient,
  createWalletClient,
  formatUnits,
  http,
  type Address,
  type Hex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import {
  aevumFork,
  aevumTestnet,
  erc20Abi,
  subscriptionAbi,
  TUSD8_ADDRESS,
  TUSD8_DECIMALS,
} from "@aevum-kit/aevum";

const manager = mustAddress("MANAGER_ADDRESS");
const rpcUrl = process.env.RPC_URL ?? "https://rpc-test.qday.info";
const dryRun = process.argv.includes("--dry-run");

function mustAddress(name: string): Address {
  const v = process.env[name]?.trim();
  if (!v || !/^0x[0-9a-fA-F]{40}$/.test(v)) throw new Error(`Set ${name} to a 0x address`);
  return v as Address;
}

function mustKey(name: string): Hex {
  const v = process.env[name]?.trim();
  if (!v || !/^0x[0-9a-fA-F]{64}$/.test(v)) throw new Error(`Set ${name} to a 0x private key`);
  return v as Hex;
}

const publicClient = createPublicClient({ transport: http(rpcUrl) });

const chainId = await publicClient.getChainId();
const chain = chainId === aevumTestnet.id ? aevumTestnet : chainId === aevumFork.id ? aevumFork : aevumTestnet;
const client = createPublicClient({ chain, transport: http(rpcUrl) });

const account = dryRun ? undefined : privateKeyToAccount(mustKey("KEEPER_PRIVATE_KEY"));
const wallet = account
  ? createWalletClient({ account, chain, transport: http(rpcUrl) })
  : undefined;

const token = (await client.readContract({
  address: manager,
  abi: subscriptionAbi,
  functionName: "token",
})) as Address;
if (token.toLowerCase() !== TUSD8_ADDRESS.toLowerCase()) {
  console.log(`NOTE: manager token is ${token}, expected tUSD8 ${TUSD8_ADDRESS} (fork/local may differ)`);
}

// Chain time, not wall-clock time: the chain is the source of truth for due dates
// (and on a local fork the two can differ by days after a time warp).
const latest = await client.getBlock();
const now = Number(latest.timestamp);
const total = await client.readContract({
  address: manager,
  abi: subscriptionAbi,
  functionName: "nextSubscriptionId",
});
console.log(`Keeper: manager ${manager} chain ${chainId} — ${total} subscription(s) exist.`);

// Subscriptions are numbered 0..total-1, so discovery is just reading each id.
// (No event scan needed — and no eth_getLogs range limits to worry about.)

let due = 0;
let charged = 0;
let skipped = 0;
for (let id = 0n; id < total; id++) {
  const sub = await client.readContract({
    address: manager,
    abi: subscriptionAbi,
    functionName: "subscriptionOf",
    args: [id],
  });
  // viem returns structs as objects with named fields.
  const { subscriber, planId, nextDue, paidUntil, paidPeriods, cancelled } = sub;
  if (subscriber === "0x0000000000000000000000000000000000000000") continue;
  const plan = await client.readContract({
    address: manager,
    abi: subscriptionAbi,
    functionName: "planOf",
    args: [planId],
  });
  const { merchant, price, period, trial, active } = plan;
  const nowBig = BigInt(now);
  const status = cancelled
    ? "cancelled"
    : !active
      ? "plan-paused"
      : nowBig < nextDue
        ? `not-due (due ${new Date(Number(nextDue) * 1000).toISOString()})`
        : nowBig > nextDue + 7n * 24n * 3600n
          ? "lapsed (past 7-day grace)"
          : "DUE";
  if (status !== "DUE") {
    console.log(`  #${id} plan ${planId} sub ${subscriber.slice(0, 10)}… — ${status}; skip`);
    skipped++;
    continue;
  }
  due++;
  const allowance = await client.readContract({
    address: token,
    abi: erc20Abi,
    functionName: "allowance",
    args: [subscriber, manager],
  });
  const balance = await client.readContract({
    address: token,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: [subscriber],
  });
  if ((allowance as bigint) < price || (balance as bigint) < price) {
    console.log(
      `  #${id} plan ${planId} DUE ${formatUnits(price, TUSD8_DECIMALS)} tUSD8 but allowance ${formatUnits(allowance as bigint, TUSD8_DECIMALS)} / balance ${formatUnits(balance as bigint, TUSD8_DECIMALS)} — skip (subscriber must top up)`,
    );
    skipped++;
    continue;
  }
  console.log(
    `  #${id} plan ${planId} DUE: charge ${formatUnits(price, TUSD8_DECIMALS)} tUSD8 (period ${paidPeriods} → ${paidPeriods + 1}, merchant ${merchant.slice(0, 10)}…)`,
  );
  if (dryRun) continue;
  const call = {
    account: account!,
    address: manager,
    abi: subscriptionAbi,
    functionName: "charge",
    args: [id],
  } as const;
  try {
    await client.simulateContract(call);
  } catch (err) {
    console.log(`    simulate failed — skip: ${(err as Error).message.split("\n")[0]}`);
    skipped++;
    continue;
  }
  // Re-read just before sending: skip if another keeper already charged it.
  const fresh = await client.readContract({
    address: manager,
    abi: subscriptionAbi,
    functionName: "subscriptionOf",
    args: [id],
  });
  if (fresh.cancelled || fresh.nextDue !== nextDue) {
    console.log(`    state changed since the check (cancelled or already charged) — skip`);
    skipped++;
    continue;
  }
  const hash = await wallet!.writeContract({ ...call, type: "legacy", gasPrice: 1_000_000_000n });
  const receipt = await client.waitForTransactionReceipt({ hash });
  console.log(`    charged: ${hash} status=${receipt.status} block=${receipt.blockNumber}`);
  charged++;
}

console.log(
  `Done: ${due} due, ${charged} charged, ${skipped} skipped${dryRun ? " (dry run — nothing sent)" : ""}.`,
);
