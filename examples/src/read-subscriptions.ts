/**
 * Reads every Subscribed + Charged event from your SubscriptionManager,
 * 1,000 blocks at a time (Aevum's eth_getLogs limit).
 *   FROM_BLOCK=2970000 pnpm example read-subscriptions
 *   ADDRESS=0x… pnpm example read-subscriptions   # only this subscriber
 */
import { formatUnits, getAbiItem, isAddress, type Address } from "viem";
import { erc20Abi, getLogsChunked, subscriptionAbi } from "@aevum-kit/aevum";
import { connect, requiredAddress } from "./env";

const { client } = await connect();
const manager = requiredAddress("MANAGER_ADDRESS");
const subscriber = process.env.ADDRESS && isAddress(process.env.ADDRESS) ? (process.env.ADDRESS as Address) : undefined;

const head = await client.getBlockNumber();
const fromBlock = process.env.FROM_BLOCK ? BigInt(process.env.FROM_BLOCK) : head > 5000n ? head - 5000n : 0n;
const token = await client.readContract({ address: manager, abi: subscriptionAbi, functionName: "token" });
const decimals = await client.readContract({ address: token, abi: erc20Abi, functionName: "decimals" });

const subs = await getLogsChunked(client, {
  address: manager,
  event: getAbiItem({ abi: subscriptionAbi, name: "Subscribed" }),
  args: subscriber ? { subscriber } : undefined,
  fromBlock,
  toBlock: head,
  onProgress: (done, total) => process.stderr.write(`\rscanned ${done}/${total} blocks (subscriptions)`),
});
const charges = await getLogsChunked(client, {
  address: manager,
  event: getAbiItem({ abi: subscriptionAbi, name: "Charged" }),
  args: subscriber ? { subscriber } : undefined,
  fromBlock,
  toBlock: head,
  onProgress: (done, total) => process.stderr.write(`\rscanned ${done}/${total} blocks (charges)`),
});
process.stderr.write("\n");

for (const log of subs) {
  console.log(`block ${log.blockNumber}  SUBSCRIBED sub #${log.args.subscriptionId} plan #${log.args.planId} ${log.args.subscriber} paid ${formatUnits(log.args.amountPaid ?? 0n, decimals)}`);
}
for (const log of charges) {
  console.log(`block ${log.blockNumber}  CHARGED sub #${log.args.subscriptionId} plan #${log.args.planId} ${log.args.subscriber} period ${Number(log.args.periodIndex ?? 0n) + 1} ${formatUnits(log.args.amount ?? 0n, decimals)}`);
}
console.log(`${subs.length} subscription(s), ${charges.length} charge(s) between blocks ${fromBlock} and ${head}.`);
