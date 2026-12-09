import { BaseError, ContractFunctionRevertedError, UserRejectedRequestError } from "viem";

/** Turns wallet / RPC / revert errors into one sentence a user can act on. */
export function explain(error: unknown): string {
  if (!(error instanceof Error)) return "Something went wrong. Try again.";
  // MetaMask won't add a network whose RPC URL another saved network already uses.
  const dup = /same RPC endpoint as existing network for chain \w+ \('([^']*)'\)/.exec(fullMessage(error));
  if (dup) return `Your wallet already has a network ("${dup[1]}") using the same RPC address. Edit or remove that network in your wallet, then try again.`;
  if (error instanceof BaseError) {
    if (error.walk((e) => e instanceof UserRejectedRequestError)) return "You cancelled the request in your wallet. Nothing was sent.";
    const revert = error.walk((e) => e instanceof ContractFunctionRevertedError);
    if (revert instanceof ContractFunctionRevertedError) {
      const name = revert.data?.errorName;
      if (name === "AlreadyCancelled") return "This subscription is already cancelled.";
      if (name === "NotDue") return "The next payment isn't due yet.";
      if (name === "PastGrace") return "The 7-day grace period has passed. This subscription has lapsed.";
      if (name === "PlanInactive") return "This plan is paused by its merchant.";
      if (name === "PlanNotFound") return "That plan or subscription doesn't exist.";
      if (name === "NotSubscriber") return "Only the subscriber can do that.";
      if (name === "NotMerchant") return "Only the plan's merchant can do that.";
      if (name === "NothingToWithdraw") return "There's nothing to withdraw yet.";
      if (name === "SignatureWindowTooLong") return "That signature is valid for too long (max 1 hour). Sign again.";
      if (name === "ZeroPrice") return "The price must be more than zero.";
      if (name === "InvalidPeriod") return "The billing period must be between 1 hour and 365 days.";
      if (name === "InvalidTrial") return "The trial must be shorter than the billing period.";
      const reason = revert.reason ?? "";
      if (/invalid signature/i.test(reason)) return "The signature doesn't match this order or amount. Sign again.";
      if (/expired/i.test(reason)) return "Your signature expired before it was submitted. Nothing was charged. Sign again.";
      if (/exceeds balance|insufficient/i.test(reason)) return "Not enough tUSD8 in your wallet for this payment.";
      if (/allowance/i.test(reason)) return "The approval is lower than the price. Approve again — for the exact price, or price × the number of periods to auto-renew.";
      if (reason) return reason;
    }
    if (/insufficient funds/i.test(error.message)) return "Not enough tQDAY for gas. Get some from the faucet, or use Gasless mode.";
    return error.shortMessage;
  }
  return error.message;
}

/** Wallet errors often hide the real reason in `cause` or `data.cause`. */
function fullMessage(error: unknown, depth = 0): string {
  if (!error || typeof error !== "object" || depth > 5) return "";
  const e = error as { message?: unknown; details?: unknown; cause?: unknown; data?: { cause?: unknown; message?: unknown } };
  return [e.message, e.details, e.data?.message, fullMessage(e.cause, depth + 1), fullMessage(e.data?.cause, depth + 1)]
    .filter((m) => typeof m === "string" && m)
    .join(" | ");
}
