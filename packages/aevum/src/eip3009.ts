import type { Address, Hex } from "viem";
import { tusd8Domain } from "./contracts";

/** EIP-712 types for the message a subscriber signs to pay via EIP-3009. */
export const receiveWithAuthorizationTypes = {
  ReceiveWithAuthorization: [
    { name: "from", type: "address" },
    { name: "to", type: "address" },
    { name: "value", type: "uint256" },
    { name: "validAfter", type: "uint256" },
    { name: "validBefore", type: "uint256" },
    { name: "nonce", type: "bytes32" },
  ],
} as const;

export interface SubscriptionAuthorization {
  from: Address;
  /** Must be the SubscriptionManager contract. */
  to: Address;
  value: bigint;
  validAfter: bigint;
  validBefore: bigint;
  /** Must be `SubscriptionManager.authorizationNonce(subscriber, planId, periodIndex)`. */
  nonce: Hex;
}

/** Backwards-compatibility alias (the starter kit called this `CheckoutAuthorization`). */
export type CheckoutAuthorization = SubscriptionAuthorization;

/**
 * Typed data for `signTypedData` (viem / wagmi). Pass the result straight to the wallet.
 *
 *   const sig = await walletClient.signTypedData({ account, ...subscriptionTypedData(...) })
 */
export function subscriptionTypedData(
  chainId: number,
  token: Address,
  message: SubscriptionAuthorization,
) {
  return {
    domain: tusd8Domain(chainId, token),
    types: receiveWithAuthorizationTypes,
    primaryType: "ReceiveWithAuthorization" as const,
    message,
  };
}

/** Backwards-compatibility alias (the starter kit called this `checkoutTypedData`). */
export const checkoutTypedData = subscriptionTypedData;

/**
 * A signature window that is valid at once (validAfter = 0, so clock drift can't reject it)
 * and lasts `seconds`. The contract caps the window at 1 hour (3600s).
 */
export function authorizationWindow(seconds = 600, nowMs = Date.now()) {
  const now = BigInt(Math.floor(nowMs / 1000));
  return { validAfter: 0n, validBefore: now + BigInt(seconds) };
}
