// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

/// @notice EIP-3009 (USDC-style) signed transfers. tUSD8 on Aevum implements this.
interface IERC3009 {
    function receiveWithAuthorization(
        address from,
        address to,
        uint256 value,
        uint256 validAfter,
        uint256 validBefore,
        bytes32 nonce,
        uint8 v,
        bytes32 r,
        bytes32 s
    ) external;
}

/// @title Aevum Subscriptions
/// @notice Recurring subscription payments in tUSD8 on Aevum testnet.
///         A merchant creates a plan (price per period, period length, optional free trial).
///         A subscriber pays the first period (or starts a free trial) and is then charged
///         exactly `price` once per period until they cancel. Merchants withdraw what they
///         have earned; money never sits in a shared pool that anyone else can touch.
///
/// @dev Two ways to pay every period:
///      1. Standard: the subscriber approves this contract for a BOUNDED amount
///         (e.g. `price` x 12 periods — never an unlimited allowance) and anyone
///         (a keeper bot, the merchant, the subscriber) can call `charge`.
///         Each call pulls exactly one period's `price`, once, and only inside the
///         payment window (`nextDue` .. `nextDue + GRACE_PERIOD`).
///      2. Gasless (EIP-3009): the subscriber signs a `ReceiveWithAuthorization`
///         off-chain and anyone submits it via `chargeWithAuthorization` /
///         `subscribeWithAuthorization`. The subscriber needs no tQDAY.
///         The signed nonce is `authorizationNonce(subscriber, planId, periodIndex)`,
///         so a signature is bound to one subscriber, one plan and one exact period,
///         and the contract enforces a signature window of at most 1 hour.
///
///      The contract never decides the price: it always charges the plan's stored
///      `price`. A signature or an allowance for any other amount cannot move money.
contract SubscriptionManager is ReentrancyGuard {
    using SafeERC20 for IERC20;

    /// @notice Max lifetime of a signed (EIP-3009) authorization. Enforced on-chain.
    uint256 public constant MAX_SIGNATURE_WINDOW = 1 hours;
    /// @notice After a payment is due, the keeper has this long to collect it.
    ///         Past this, the subscription lapses (no more charges) until the
    ///         subscriber pays the missed period manually via `charge`.
    uint256 public constant GRACE_PERIOD = 7 days;
    /// @notice Shortest / longest billing period a plan may use.
    uint64 public constant MIN_PERIOD = 1 hours;
    uint64 public constant MAX_PERIOD = 365 days;

    struct Plan {
        address merchant;
        uint256 price; // tUSD8 smallest units (6 decimals)
        uint64 period; // seconds between charges
        uint64 trial; // free trial seconds, 0 = none (must be < period)
        bool active;
        string name;
    }

    struct Subscription {
        address subscriber;
        uint256 planId;
        uint64 nextDue; // timestamp the next period payment is due
        uint64 paidUntil; // service is paid through this timestamp
        uint32 paidPeriods; // paid periods so far; also the next period's index
        bool cancelled;
    }

    IERC20 public immutable token;
    uint256 public nextPlanId;
    uint256 public nextSubscriptionId;

    mapping(uint256 planId => Plan) public plans;
    mapping(uint256 subscriptionId => Subscription) public subscriptions;
    /// @notice Earned but not yet withdrawn, per merchant (across all their plans).
    mapping(address merchant => uint256) public merchantBalance;
    /// @notice Lifetime gross revenue per plan, for display only.
    mapping(uint256 planId => uint256) public planRevenue;

    event PlanCreated(
        uint256 indexed planId,
        address indexed merchant,
        uint256 price,
        uint64 period,
        uint64 trial,
        string name
    );
    event PlanActiveChanged(uint256 indexed planId, bool active);
    event Subscribed(
        uint256 indexed subscriptionId,
        address indexed subscriber,
        uint256 indexed planId,
        uint64 paidUntil,
        uint256 amountPaid
    );
    event Charged(
        uint256 indexed subscriptionId,
        address indexed subscriber,
        uint256 indexed planId,
        uint32 periodIndex,
        uint256 amount,
        uint64 paidUntil
    );
    event Cancelled(
        uint256 indexed subscriptionId, address indexed subscriber, uint256 indexed planId
    );
    event Withdrawn(address indexed merchant, uint256 amount);

    error ZeroPrice();
    error InvalidPeriod();
    error InvalidTrial();
    error PlanNotFound();
    error PlanInactive();
    error NotSubscriber();
    error NotMerchant();
    error AlreadyCancelled();
    error NotDue(uint64 nextDue);
    error PastGrace(uint64 graceEnds);
    error NothingToWithdraw();
    error SignatureWindowTooLong();
    error TrialPlanUseStandardSubscribe();
    error ZeroAddress();

    constructor(IERC20 token_) {
        if (address(token_) == address(0)) revert ZeroAddress();
        token = token_;
    }

    // ---- merchants: plans ----

    /// @notice Create a subscription plan. `price` is per period, in tUSD8 base units.
    /// @dev `trial` must be shorter than `period` (a trial is a free first period, not
    ///      free service forever).
    function createPlan(string calldata name, uint256 price, uint64 period, uint64 trial)
        external
        returns (uint256 planId)
    {
        if (price == 0) revert ZeroPrice();
        if (period < MIN_PERIOD || period > MAX_PERIOD) revert InvalidPeriod();
        if (trial >= period) revert InvalidTrial();
        planId = nextPlanId++;
        plans[planId] = Plan({
            merchant: msg.sender,
            price: price,
            period: period,
            trial: trial,
            active: true,
            name: name
        });
        emit PlanCreated(planId, msg.sender, price, period, trial, name);
    }

    /// @notice Pause / resume a plan. Pausing stops NEW subscriptions and stops
    ///         renewals; it never takes money and never cancels existing subscribers
    ///         (they can still cancel themselves, and paid time still runs).
    function setPlanActive(uint256 planId, bool active) external {
        Plan storage plan = plans[planId];
        if (plan.merchant == address(0)) revert PlanNotFound();
        if (plan.merchant != msg.sender) revert NotMerchant();
        plan.active = active;
        emit PlanActiveChanged(planId, active);
    }

    // ---- subscribers: subscribe ----

    /// @notice Subscribe and pay the first period now (standard approve + transferFrom).
    ///         For a trial plan, no payment is taken: the trial runs first.
    /// @dev The subscriber must have approved at least `price` to this contract first
    ///      (unless the plan has a trial). Approve only what you intend to spend:
    ///      `price` for one period, or `price * N` for N auto-renewed periods.
    function subscribe(uint256 planId) external nonReentrant returns (uint256 subscriptionId) {
        Plan storage plan = plans[planId];
        if (plan.merchant == address(0)) revert PlanNotFound();
        if (!plan.active) revert PlanInactive();

        subscriptionId = nextSubscriptionId++;
        uint256 amountPaid;
        uint64 paidUntil;
        uint64 nextDue;
        uint32 paidPeriods;
        if (plan.trial > 0) {
            paidUntil = uint64(block.timestamp) + plan.trial;
            nextDue = paidUntil;
            paidPeriods = 0;
        } else {
            amountPaid = plan.price;
            paidUntil = uint64(block.timestamp) + plan.period;
            nextDue = paidUntil;
            paidPeriods = 1;
            token.safeTransferFrom(msg.sender, address(this), plan.price);
            _credit(planId, plan.price);
        }
        subscriptions[subscriptionId] = Subscription({
            subscriber: msg.sender,
            planId: planId,
            nextDue: nextDue,
            paidUntil: paidUntil,
            paidPeriods: paidPeriods,
            cancelled: false
        });
        emit Subscribed(subscriptionId, msg.sender, planId, paidUntil, amountPaid);
    }

    /// @notice Gasless first period: `subscriber` signed an EIP-3009 authorization for
    ///         exactly `price`, and anyone (a relayer) submits it. The subscriber pays no gas.
    /// @dev Only for plans without a trial (a trial needs no payment — use `subscribe`).
    ///      The signed nonce must be `authorizationNonce(subscriber, planId, 0)` and the
    ///      signature window at most 1 hour; the token contract enforces the rest.
    function subscribeWithAuthorization(
        uint256 planId,
        address subscriber,
        uint256 validAfter,
        uint256 validBefore,
        uint8 v,
        bytes32 r,
        bytes32 s
    ) external nonReentrant returns (uint256 subscriptionId) {
        Plan storage plan = plans[planId];
        if (plan.merchant == address(0)) revert PlanNotFound();
        if (!plan.active) revert PlanInactive();
        if (plan.trial > 0) revert TrialPlanUseStandardSubscribe();
        _checkWindow(validAfter, validBefore);
        _receive(
            subscriber, plan.price, validAfter, validBefore,
            authorizationNonce(subscriber, planId, 0), v, r, s
        );
        _credit(planId, plan.price);

        subscriptionId = nextSubscriptionId++;
        uint64 paidUntil = uint64(block.timestamp) + plan.period;
        subscriptions[subscriptionId] = Subscription({
            subscriber: subscriber,
            planId: planId,
            nextDue: paidUntil,
            paidUntil: paidUntil,
            paidPeriods: 1,
            cancelled: false
        });
        emit Subscribed(subscriptionId, subscriber, planId, paidUntil, plan.price);
    }

    // ---- renewals: one exact charge per period ----

    /// @notice Collect the next period's payment from the subscriber's allowance.
    ///         Permissionless (any keeper may call it): it can only move exactly
    ///         `price`, only once per period, only inside the payment window, and
    ///         only into the merchant's withdrawable balance.
    function charge(uint256 subscriptionId) external nonReentrant {
        Subscription storage sub = subscriptions[subscriptionId];
        Plan storage plan = plans[sub.planId];
        uint32 periodIndex = _checkChargeable(sub, plan);
        token.safeTransferFrom(sub.subscriber, address(this), plan.price);
        _settle(sub, plan, subscriptionId, periodIndex);
    }

    /// @notice Gasless renewal: the subscriber signed an EIP-3009 authorization for
    ///         exactly `price` for this period; anyone submits it. Subscriber pays no gas.
    function chargeWithAuthorization(
        uint256 subscriptionId,
        uint256 validAfter,
        uint256 validBefore,
        uint8 v,
        bytes32 r,
        bytes32 s
    ) external nonReentrant {
        Subscription storage sub = subscriptions[subscriptionId];
        Plan storage plan = plans[sub.planId];
        uint32 periodIndex = _checkChargeable(sub, plan);
        _checkWindow(validAfter, validBefore);
        _receive(
            sub.subscriber, plan.price, validAfter, validBefore,
            authorizationNonce(sub.subscriber, sub.planId, periodIndex), v, r, s
        );
        _settle(sub, plan, subscriptionId, periodIndex);
    }

    /// @notice Cancel any time. Already-paid time still runs to `paidUntil`; no further
    ///         charges are possible and there is no refund of the current period.
    function cancel(uint256 subscriptionId) external {
        Subscription storage sub = subscriptions[subscriptionId];
        if (sub.subscriber == address(0)) revert PlanNotFound();
        if (sub.subscriber != msg.sender) revert NotSubscriber();
        if (sub.cancelled) revert AlreadyCancelled();
        sub.cancelled = true;
        emit Cancelled(subscriptionId, msg.sender, sub.planId);
    }

    // ---- merchants: withdraw ----

    /// @notice Withdraw everything this merchant has earned (across all their plans).
    function withdraw() external nonReentrant {
        uint256 amount = merchantBalance[msg.sender];
        if (amount == 0) revert NothingToWithdraw();
        merchantBalance[msg.sender] = 0;
        token.safeTransfer(msg.sender, amount);
        emit Withdrawn(msg.sender, amount);
    }

    // ---- views ----

    /// @notice The EIP-3009 nonce a subscriber must sign for `periodIndex` of a plan.
    ///         Binds the signature to this contract, the subscriber, the plan and the
    ///         exact period — it cannot be replayed for another period or another plan.
    function authorizationNonce(address subscriber, uint256 planId, uint32 periodIndex)
        public
        view
        returns (bytes32)
    {
        return keccak256(abi.encode(address(this), subscriber, planId, periodIndex));
    }

    /// @notice True when a renewal can be collected right now.
    function isDue(uint256 subscriptionId) external view returns (bool) {
        Subscription storage sub = subscriptions[subscriptionId];
        if (sub.subscriber == address(0) || sub.cancelled) return false;
        return block.timestamp >= sub.nextDue && block.timestamp <= sub.nextDue + GRACE_PERIOD;
    }

    /// @notice True when the payment window has passed without payment.
    function isLapsed(uint256 subscriptionId) external view returns (bool) {
        Subscription storage sub = subscriptions[subscriptionId];
        if (sub.subscriber == address(0) || sub.cancelled) return false;
        return block.timestamp > sub.nextDue + GRACE_PERIOD;
    }

    function planOf(uint256 planId) external view returns (Plan memory) {
        return plans[planId];
    }

    function subscriptionOf(uint256 subscriptionId) external view returns (Subscription memory) {
        return subscriptions[subscriptionId];
    }

    // ---- internals ----

    function _checkChargeable(Subscription storage sub, Plan storage plan)
        private
        view
        returns (uint32 periodIndex)
    {
        if (sub.subscriber == address(0)) revert PlanNotFound();
        if (sub.cancelled) revert AlreadyCancelled();
        if (!plan.active) revert PlanInactive();
        if (block.timestamp < sub.nextDue) revert NotDue(sub.nextDue);
        if (block.timestamp > sub.nextDue + GRACE_PERIOD) {
            revert PastGrace(uint64(sub.nextDue + GRACE_PERIOD));
        }
        return sub.paidPeriods;
    }

    /// @notice A signed authorization must expire within 1 hour of submission, so a
    ///         leaked signature is only useful briefly. The token itself enforces
    ///         `validAfter < now < validBefore`; this adds the 1-hour lifetime cap.
    ///         (A signature for a FUTURE period — `validAfter` = that period's due
    ///         time — still works: it is submitted once the period is due, and then
    ///         `validBefore` is within an hour of submission.)
    function _checkWindow(uint256, uint256 validBefore) private view {
        if (validBefore <= block.timestamp || validBefore > block.timestamp + MAX_SIGNATURE_WINDOW) {
            revert SignatureWindowTooLong();
        }
    }

    /// @dev Pull `amount` from `from` into this contract via a signed EIP-3009 authorization.
    function _receive(
        address from,
        uint256 amount,
        uint256 validAfter,
        uint256 validBefore,
        bytes32 nonce,
        uint8 v,
        bytes32 r,
        bytes32 s
    ) private {
        IERC3009(address(token)).receiveWithAuthorization(
            from, address(this), amount, validAfter, validBefore, nonce, v, r, s
        );
    }

    function _credit(uint256 planId, uint256 amount) private {
        merchantBalance[plans[planId].merchant] += amount;
        planRevenue[planId] += amount;
    }

    function _settle(
        Subscription storage sub,
        Plan storage plan,
        uint256 subscriptionId,
        uint32 periodIndex
    ) private {
        _credit(sub.planId, plan.price);
        sub.paidPeriods = periodIndex + 1;
        sub.paidUntil = sub.nextDue + plan.period;
        sub.nextDue = sub.nextDue + plan.period;
        emit Charged(subscriptionId, sub.subscriber, sub.planId, periodIndex, plan.price, sub.paidUntil);
    }
}
