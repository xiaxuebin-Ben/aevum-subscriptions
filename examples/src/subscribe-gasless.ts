/**
 * Gasless subscription, end to end, the way a real app does it:
 *   1. SUBSCRIBER signs an EIP-3009 ReceiveWithAuthorization (off-chain, free).
 *      The nonce binds the signature to this subscriber, this plan and period 0.
 *   2. RELAYER (your backend) submits SubscriptionManager.subscribeWithAuthorization
 *      and pays the gas. The subscriber needs no tQDAY.
 *
 *   pnpm example subscribe-gasless           # subscribes to plan 0, first period 5 tUSD8
 *   PLAN_ID=1 AMOUNT=2.5 pnpm example subscribe-gasless
 */
import { createWalletClient, formatUnits, http, parseSignature, parseUnits } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { aevumTestnet, authorizationWindow, erc20Abi, subscriptionAbi, subscriptionTypedData, txUrl } from "@aevum-kit/aevum";
import { connect, requiredAddress, requiredKey } from "./env";

const { client, chain, rpcUrl } = await connect();
const manager = requiredAddress("MANAGER_ADDRESS");
const subscriber = privateKeyToAccount(requiredKey("SUBSCRIBER_KEY"));
const relayer = createWalletClient({ account: privateKeyToAccount(requiredKey("RELAYER_KEY")), chain, transport: http(rpcUrl) });

const token = await client.readContract({ address: manager, abi: subscriptionAbi, functionName: "token" });
const decimals = await client.readContract({ address: token, abi: erc20Abi, functionName: "decimals" });
const planId = BigInt(process.env.PLAN_ID ?? "0");
const plan = (await client.readContract({ address: manager, abi: subscriptionAbi, functionName: "planOf", args: [planId] })) as unknown as {
  merchant: string; price: bigint; period: bigint; trial: bigint; active: boolean; name: string;
};
if (plan.trial > 0n) throw new Error("This plan has a free trial — subscribe in Standard mode, no payment needed.");
const amount = process.env.AMOUNT ? parseUnits(process.env.AMOUNT, decimals) : plan.price;
if (amount !== plan.price) throw new Error(`Amount must be exactly the plan price (${formatUnits(plan.price, decimals)}).`);

// 1. Subscriber signs. The nonce ties the signature to this subscriber, plan and period 0.
const nonce = await client.readContract({ address: manager, abi: subscriptionAbi, functionName: "authorizationNonce", args: [subscriber.address, planId, 0] });
const { validAfter, validBefore } = authorizationWindow(600);
const signature = await subscriber.signTypedData(
  subscriptionTypedData(chain.id, token, { from: subscriber.address, to: manager, value: amount, validAfter, validBefore, nonce }),
);
const { v, r, s, yParity } = parseSignature(signature);
console.log(`Subscriber ${subscriber.address} signed ${formatUnits(amount, decimals)} for plan ${planId} (${plan.name})`);

// 2. Relayer submits. Simulate first so a bad signature fails here, not on chain.
const call = {
  account: relayer.account,
  address: manager,
  abi: subscriptionAbi,
  functionName: "subscribeWithAuthorization",
  args: [planId, subscriber.address, validAfter, validBefore, v !== undefined ? Number(v) : 27 + (yParity ?? 0), r, s],
} as const;
await client.simulateContract(call);
const hash = await relayer.writeContract({ ...call, type: "legacy" });
const receipt = await client.waitForTransactionReceipt({ hash });

console.log(`Relayer ${relayer.account.address} submitted: ${receipt.status} in block ${receipt.blockNumber}`);
console.log(chain.id === aevumTestnet.id ? txUrl(hash) : `tx ${hash}`);
