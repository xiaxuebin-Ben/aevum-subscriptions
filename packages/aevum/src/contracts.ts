import { parseAbi, type Address } from "viem";

/** tUSD8 on Aevum testnet: a USDC-style token (FiatTokenV2) with 6 decimals, EIP-2612 and EIP-3009. */
export const TUSD8_ADDRESS: Address = "0x456569838f1d43009A91ebA4263147Afd7233483";
export const TUSD8_DECIMALS = 6;

/** EIP-712 domain of tUSD8. MockUSD8 (local) uses the same name and version. */
export function tusd8Domain(chainId: number, verifyingContract: Address) {
  return { name: "tUSD8", version: "2", chainId, verifyingContract } as const;
}

export const erc20Abi = parseAbi([
  "function name() view returns (string)",
  "function symbol() view returns (string)",
  "function decimals() view returns (uint8)",
  "function balanceOf(address) view returns (uint256)",
  "function allowance(address owner, address spender) view returns (uint256)",
  "function approve(address spender, uint256 amount) returns (bool)",
  "function transfer(address to, uint256 amount) returns (bool)",
  "event Transfer(address indexed from, address indexed to, uint256 value)",
]);

export const eip3009Abi = parseAbi([
  "function authorizationState(address authorizer, bytes32 nonce) view returns (bool)",
  "function transferWithAuthorization(address from, address to, uint256 value, uint256 validAfter, uint256 validBefore, bytes32 nonce, uint8 v, bytes32 r, bytes32 s)",
  "function receiveWithAuthorization(address from, address to, uint256 value, uint256 validAfter, uint256 validBefore, bytes32 nonce, uint8 v, bytes32 r, bytes32 s)",
]);

/** ABI of contracts/src/SubscriptionManager.sol. */
export const subscriptionAbi = parseAbi([
  "function token() view returns (address)",
  "function nextPlanId() view returns (uint256)",
  "function nextSubscriptionId() view returns (uint256)",
  "function createPlan(string name, uint256 price, uint64 period, uint64 trial) returns (uint256 planId)",
  "function setPlanActive(uint256 planId, bool active)",
  "function subscribe(uint256 planId) returns (uint256 subscriptionId)",
  "function subscribeWithAuthorization(uint256 planId, address subscriber, uint256 validAfter, uint256 validBefore, uint8 v, bytes32 r, bytes32 s) returns (uint256 subscriptionId)",
  "function charge(uint256 subscriptionId)",
  "function chargeWithAuthorization(uint256 subscriptionId, uint256 validAfter, uint256 validBefore, uint8 v, bytes32 r, bytes32 s)",
  "function cancel(uint256 subscriptionId)",
  "function withdraw()",
  "function authorizationNonce(address subscriber, uint256 planId, uint32 periodIndex) view returns (bytes32)",
  "function isDue(uint256 subscriptionId) view returns (bool)",
  "function isLapsed(uint256 subscriptionId) view returns (bool)",
  "function planOf(uint256 planId) view returns ((address merchant, uint256 price, uint64 period, uint64 trial, bool active, string name))",
  "function subscriptionOf(uint256 subscriptionId) view returns ((address subscriber, uint256 planId, uint64 nextDue, uint64 paidUntil, uint32 paidPeriods, bool cancelled))",
  "function merchantBalance(address merchant) view returns (uint256)",
  "function planRevenue(uint256 planId) view returns (uint256)",
  "event PlanCreated(uint256 indexed planId, address indexed merchant, uint256 price, uint64 period, uint64 trial, string name)",
  "event PlanActiveChanged(uint256 indexed planId, bool active)",
  "event Subscribed(uint256 indexed subscriptionId, address indexed subscriber, uint256 indexed planId, uint64 paidUntil, uint256 amountPaid)",
  "event Charged(uint256 indexed subscriptionId, address indexed subscriber, uint256 indexed planId, uint32 periodIndex, uint256 amount, uint64 paidUntil)",
  "event Cancelled(uint256 indexed subscriptionId, address indexed subscriber, uint256 indexed planId)",
  "event Withdrawn(address indexed merchant, uint256 amount)",
  "error ZeroPrice()",
  "error InvalidPeriod()",
  "error InvalidTrial()",
  "error PlanNotFound()",
  "error PlanInactive()",
  "error NotSubscriber()",
  "error NotMerchant()",
  "error AlreadyCancelled()",
  "error NotDue(uint64 nextDue)",
  "error PastGrace(uint64 graceEnds)",
  "error NothingToWithdraw()",
  "error SignatureWindowTooLong()",
  "error TrialPlanUseStandardSubscribe()",
  "error ZeroAddress()",
]);

/** Backwards-compatibility alias (the starter kit called this `checkoutAbi`). */
export const checkoutAbi = subscriptionAbi;
