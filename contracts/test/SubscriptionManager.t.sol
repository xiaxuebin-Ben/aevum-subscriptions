// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SubscriptionManager} from "../src/SubscriptionManager.sol";
import {MockUSD8} from "../src/mocks/MockUSD8.sol";
import {Signing} from "./Signing.sol";

/// @notice Unit tests for SubscriptionManager against the local MockUSD8.
///         Run with: make test   (or: forge test --no-match-path 'test/fork/*')
contract SubscriptionManagerTest is Test {
    MockUSD8 internal token;
    SubscriptionManager internal mgr;

    address internal merchant = makeAddr("merchant");
    address internal subscriber = makeAddr("subscriber");
    uint256 internal subKey;
    address internal keeper = makeAddr("keeper");

    uint256 internal constant PRICE = 10e6; // 10 tUSD8
    uint64 internal constant PERIOD = 30 days;
    uint64 internal constant TRIAL = 7 days;

    event PlanCreated(
        uint256 indexed planId,
        address indexed merchant,
        uint256 price,
        uint64 period,
        uint64 trial,
        string name
    );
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

    function setUp() public {
        token = new MockUSD8();
        mgr = new SubscriptionManager(IERC20(address(token)));
        (subscriber, subKey) = makeAddrAndKey("subscriber-key");
        token.mint(subscriber, 1_000e6);
        token.mint(merchant, 0);
    }

    // ---- helpers ----

    function _plan(uint256 price, uint64 period, uint64 trial) internal returns (uint256 planId) {
        vm.prank(merchant);
        planId = mgr.createPlan("Pro", price, period, trial);
    }

    function _planDefault() internal returns (uint256) {
        return _plan(PRICE, PERIOD, 0);
    }

    /// @dev Subscribe the standard way, paying the first period.
    function _subscribe(uint256 planId, uint256 approveAmount) internal returns (uint256 subId) {
        vm.startPrank(subscriber);
        token.approve(address(mgr), approveAmount);
        subId = mgr.subscribe(planId);
        vm.stopPrank();
    }

    /// @dev Sign an EIP-3009 authorization for `periodIndex` of `planId`, window 1h.
    function _sign(
        uint256 planId,
        uint32 periodIndex,
        uint256 validBefore
    ) internal view returns (uint8 v, bytes32 r, bytes32 s, uint256 validAfter) {
        validAfter = 0;
        bytes32 nonce = mgr.authorizationNonce(subscriber, planId, periodIndex);
        Signing.Auth memory a = Signing.Auth({
            from: subscriber,
            to: address(mgr),
            value: PRICE,
            validAfter: validAfter,
            validBefore: validBefore,
            nonce: nonce
        });
        (v, r, s) = Signing.signReceive(vm, subKey, token.DOMAIN_SEPARATOR(), a);
    }

    // ---- plan creation ----

    function test_createPlan_storesFields() public {
        vm.prank(merchant);
        uint256 planId = mgr.createPlan("Pro", PRICE, PERIOD, TRIAL);
        SubscriptionManager.Plan memory p = mgr.planOf(planId);
        assertEq(p.merchant, merchant);
        assertEq(p.price, PRICE);
        assertEq(p.period, PERIOD);
        assertEq(p.trial, TRIAL);
        assertTrue(p.active);
        assertEq(p.name, "Pro");
        assertEq(mgr.nextPlanId(), 1);
    }

    function test_createPlan_rejectsZeroPrice() public {
        vm.prank(merchant);
        vm.expectRevert(SubscriptionManager.ZeroPrice.selector);
        mgr.createPlan("Free", 0, PERIOD, 0);
    }

    function test_createPlan_rejectsBadPeriod() public {
        vm.prank(merchant);
        vm.expectRevert(SubscriptionManager.InvalidPeriod.selector);
        mgr.createPlan("TooShort", PRICE, 10 minutes, 0);
        vm.prank(merchant);
        vm.expectRevert(SubscriptionManager.InvalidPeriod.selector);
        mgr.createPlan("TooLong", PRICE, 366 days, 0);
    }

    function test_createPlan_rejectsTrialNotShorterThanPeriod() public {
        vm.prank(merchant);
        vm.expectRevert(SubscriptionManager.InvalidTrial.selector);
        mgr.createPlan("Bad", PRICE, PERIOD, PERIOD);
    }

    function test_setPlanActive_onlyMerchant() public {
        uint256 planId = _planDefault();
        address stranger = makeAddr("stranger");
        vm.prank(stranger);
        vm.expectRevert(SubscriptionManager.NotMerchant.selector);
        mgr.setPlanActive(planId, false);
        vm.prank(merchant);
        mgr.setPlanActive(planId, false);
        assertFalse(mgr.planOf(planId).active);
    }

    function test_setPlanActive_unknownPlan() public {
        vm.prank(merchant);
        vm.expectRevert(SubscriptionManager.PlanNotFound.selector);
        mgr.setPlanActive(999, false);
    }

    // ---- subscribe (standard) ----

    function test_subscribe_chargesFirstPeriod() public {
        uint256 planId = _planDefault();
        uint256 merchantBefore = token.balanceOf(merchant);
        uint256 subId = _subscribe(planId, PRICE);

        SubscriptionManager.Subscription memory s = mgr.subscriptionOf(subId);
        assertEq(s.subscriber, subscriber);
        assertEq(s.planId, planId);
        assertEq(s.paidPeriods, 1);
        assertEq(s.paidUntil, block.timestamp + PERIOD);
        assertEq(s.nextDue, block.timestamp + PERIOD);
        assertFalse(s.cancelled);
        assertEq(token.balanceOf(subscriber), 1_000e6 - PRICE);
        assertEq(mgr.merchantBalance(merchant), PRICE - 0); // credited, not yet paid out
        assertEq(token.balanceOf(merchant), merchantBefore); // withdraw is separate
        assertEq(mgr.planRevenue(planId), PRICE);
    }

    function test_subscribe_trialIsFree() public {
        uint256 planId = _plan(PRICE, PERIOD, TRIAL);
        uint256 subId = _subscribe(planId, 0);
        SubscriptionManager.Subscription memory s = mgr.subscriptionOf(subId);
        assertEq(s.paidPeriods, 0);
        assertEq(s.paidUntil, block.timestamp + TRIAL);
        assertEq(s.nextDue, block.timestamp + TRIAL);
        assertEq(token.balanceOf(subscriber), 1_000e6);
        assertEq(mgr.merchantBalance(merchant), 0);
    }

    function test_subscribe_rejectsInactivePlan() public {
        uint256 planId = _planDefault();
        vm.prank(merchant);
        mgr.setPlanActive(planId, false);
        vm.prank(subscriber);
        vm.expectRevert(SubscriptionManager.PlanInactive.selector);
        mgr.subscribe(planId);
    }

    function test_subscribe_rejectsUnknownPlan() public {
        vm.prank(subscriber);
        vm.expectRevert(SubscriptionManager.PlanNotFound.selector);
        mgr.subscribe(999);
    }

    function test_subscribe_needsAllowance() public {
        uint256 planId = _planDefault();
        vm.prank(subscriber);
        vm.expectRevert(); // SafeERC20: ERC20InsufficientAllowance
        mgr.subscribe(planId);
    }

    function test_subscribe_exactAllowanceOnly() public {
        // Approving exactly one period must be enough for subscribe, and the
        // contract must not pull more than `price`.
        uint256 planId = _planDefault();
        uint256 subId = _subscribe(planId, PRICE);
        assertEq(token.allowance(subscriber, address(mgr)), 0);
        assertEq(mgr.subscriptionOf(subId).paidPeriods, 1);
    }

    // ---- subscribe (gasless) ----

    function test_subscribeWithAuthorization_gaslessFirstPeriod() public {
        uint256 planId = _planDefault();
        (uint8 v, bytes32 r, bytes32 s, uint256 validAfter) =
            _sign(planId, 0, block.timestamp + 1 hours);
        vm.prank(keeper); // anyone may relay; subscriber pays no gas
        uint256 subId = mgr.subscribeWithAuthorization(planId, subscriber, validAfter, block.timestamp + 1 hours, v, r, s);
        SubscriptionManager.Subscription memory sub = mgr.subscriptionOf(subId);
        assertEq(sub.paidPeriods, 1);
        assertEq(sub.subscriber, subscriber);
        assertEq(token.balanceOf(subscriber), 1_000e6 - PRICE);
        assertEq(mgr.merchantBalance(merchant), PRICE);
        assertTrue(token.authorizationState(subscriber, mgr.authorizationNonce(subscriber, planId, 0)));
    }

    function test_subscribeWithAuthorization_rejectsTrialPlan() public {
        uint256 planId = _plan(PRICE, PERIOD, TRIAL);
        (uint8 v, bytes32 r, bytes32 s, uint256 validAfter) =
            _sign(planId, 0, block.timestamp + 1 hours);
        vm.prank(keeper);
        vm.expectRevert(SubscriptionManager.TrialPlanUseStandardSubscribe.selector);
        mgr.subscribeWithAuthorization(planId, subscriber, validAfter, block.timestamp + 1 hours, v, r, s);
    }

    function test_subscribeWithAuthorization_rejectsLongWindow() public {
        uint256 planId = _planDefault();
        (uint8 v, bytes32 r, bytes32 s, uint256 validAfter) =
            _sign(planId, 0, block.timestamp + 2 hours);
        vm.prank(keeper);
        vm.expectRevert(SubscriptionManager.SignatureWindowTooLong.selector);
        mgr.subscribeWithAuthorization(planId, subscriber, validAfter, block.timestamp + 2 hours, v, r, s);
    }

    function test_subscribeWithAuthorization_rejectsWrongNonce() public {
        // Signature bound to period 0 must not pay for a different plan.
        uint256 planId = _planDefault();
        uint256 otherPlan = _plan(PRICE, PERIOD, 0);
        (uint8 v, bytes32 r, bytes32 s, uint256 validAfter) =
            _sign(planId, 0, block.timestamp + 1 hours);
        vm.prank(keeper);
        vm.expectRevert(); // token: invalid signature for otherPlan's nonce
        mgr.subscribeWithAuthorization(otherPlan, subscriber, validAfter, block.timestamp + 1 hours, v, r, s);
    }

    // ---- charge (standard) ----

    function test_charge_collectsNextPeriod() public {
        uint256 planId = _planDefault();
        // Approve 3 periods up front (bounded, not unlimited).
        uint256 subId = _subscribe(planId, PRICE * 3);
        vm.warp(block.timestamp + PERIOD);
        vm.prank(keeper);
        vm.expectEmit(true, true, true, true);
        emit Charged(subId, subscriber, planId, 1, PRICE, uint64(block.timestamp) + PERIOD);
        mgr.charge(subId);
        SubscriptionManager.Subscription memory s = mgr.subscriptionOf(subId);
        assertEq(s.paidPeriods, 2);
        assertEq(s.paidUntil, block.timestamp + PERIOD);
        assertEq(s.nextDue, block.timestamp + PERIOD);
        assertEq(mgr.merchantBalance(merchant), PRICE * 2);
        assertEq(token.allowance(subscriber, address(mgr)), PRICE); // one period left
    }

    function test_charge_rejectsTooEarly() public {
        uint256 planId = _planDefault();
        uint256 subId = _subscribe(planId, PRICE * 3);
        vm.prank(keeper);
        vm.expectRevert(abi.encodeWithSelector(SubscriptionManager.NotDue.selector, block.timestamp + PERIOD));
        mgr.charge(subId);
    }

    function test_charge_rejectsTwiceSamePeriod() public {
        uint256 planId = _planDefault();
        uint256 subId = _subscribe(planId, PRICE * 3);
        vm.warp(block.timestamp + PERIOD);
        vm.prank(keeper);
        mgr.charge(subId);
        vm.prank(keeper);
        vm.expectRevert(abi.encodeWithSelector(SubscriptionManager.NotDue.selector, block.timestamp + PERIOD));
        mgr.charge(subId);
    }

    function test_charge_rejectsPastGrace() public {
        uint256 planId = _planDefault();
        uint256 subId = _subscribe(planId, PRICE * 3);
        uint64 due = mgr.subscriptionOf(subId).nextDue;
        vm.warp(block.timestamp + PERIOD + 7 days + 1);
        assertTrue(mgr.isLapsed(subId));
        vm.prank(keeper);
        vm.expectRevert(
            abi.encodeWithSelector(SubscriptionManager.PastGrace.selector, due + 7 days)
        );
        mgr.charge(subId);
    }

    function test_charge_lastDayOfGraceWorks() public {
        uint256 planId = _planDefault();
        uint256 subId = _subscribe(planId, PRICE * 3);
        vm.warp(block.timestamp + PERIOD + 7 days);
        assertTrue(mgr.isDue(subId));
        vm.prank(keeper);
        mgr.charge(subId);
        assertEq(mgr.subscriptionOf(subId).paidPeriods, 2);
    }

    function test_charge_rejectsInactivePlan() public {
        uint256 planId = _planDefault();
        uint256 subId = _subscribe(planId, PRICE * 3);
        vm.prank(merchant);
        mgr.setPlanActive(planId, false);
        vm.warp(block.timestamp + PERIOD);
        vm.prank(keeper);
        vm.expectRevert(SubscriptionManager.PlanInactive.selector);
        mgr.charge(subId);
    }

    function test_charge_needsAllowance() public {
        uint256 planId = _planDefault();
        uint256 subId = _subscribe(planId, PRICE); // allowance spent on period 1
        vm.warp(block.timestamp + PERIOD);
        vm.prank(keeper);
        vm.expectRevert(); // ERC20InsufficientAllowance
        mgr.charge(subId);
        assertEq(mgr.subscriptionOf(subId).paidPeriods, 1);
    }

    // ---- charge (gasless) ----

    function test_chargeWithAuthorization_gaslessRenewal() public {
        uint256 planId = _planDefault();
        uint256 subId = _subscribe(planId, PRICE);
        vm.warp(block.timestamp + PERIOD);
        uint256 deadline = block.timestamp + 1 hours;
        (uint8 v, bytes32 r, bytes32 s, uint256 validAfter) = _sign(planId, 1, deadline);
        vm.prank(keeper);
        mgr.chargeWithAuthorization(subId, validAfter, deadline, v, r, s);
        assertEq(mgr.subscriptionOf(subId).paidPeriods, 2);
        assertEq(mgr.merchantBalance(merchant), PRICE * 2);
        assertEq(token.balanceOf(subscriber), 1_000e6 - PRICE * 2);
    }

    function test_chargeWithAuthorization_signatureBoundToPeriod() public {
        // A signature for period 1 cannot pay period 2.
        uint256 planId = _planDefault();
        uint256 subId = _subscribe(planId, PRICE * 3);
        vm.warp(block.timestamp + PERIOD);
        vm.prank(keeper);
        mgr.charge(subId); // pays period 1, now period 2 is next
        vm.warp(block.timestamp + PERIOD);
        uint256 deadline = block.timestamp + 1 hours;
        (uint8 v, bytes32 r, bytes32 s, uint256 validAfter) = _sign(planId, 1, deadline); // stale: period 1
        vm.prank(keeper);
        vm.expectRevert(); // token: invalid signature for period 2's nonce
        mgr.chargeWithAuthorization(subId, validAfter, deadline, v, r, s);
    }

    function test_chargeWithAuthorization_cannotReplay() public {
        uint256 planId = _planDefault();
        uint256 subId = _subscribe(planId, PRICE);
        vm.warp(block.timestamp + PERIOD);
        uint256 deadline = block.timestamp + 1 hours;
        (uint8 v, bytes32 r, bytes32 s, uint256 validAfter) = _sign(planId, 1, deadline);
        vm.prank(keeper);
        mgr.chargeWithAuthorization(subId, validAfter, deadline, v, r, s);
        // Same signature again: the token marks the nonce used, and the period moved on.
        vm.warp(block.timestamp + PERIOD);
        (v, r, s, validAfter) = _sign(planId, 1, block.timestamp + 1 hours);
        vm.prank(keeper);
        vm.expectRevert();
        mgr.chargeWithAuthorization(subId, validAfter, block.timestamp + 1 hours, v, r, s);
    }

    function test_chargeWithAuthorization_rejectsLongWindow() public {
        uint256 planId = _planDefault();
        uint256 subId = _subscribe(planId, PRICE);
        vm.warp(block.timestamp + PERIOD);
        (uint8 v, bytes32 r, bytes32 s, uint256 validAfter) = _sign(planId, 1, block.timestamp + 2 hours);
        vm.prank(keeper);
        vm.expectRevert(SubscriptionManager.SignatureWindowTooLong.selector);
        mgr.chargeWithAuthorization(subId, validAfter, block.timestamp + 2 hours, v, r, s);
    }

    // ---- cancel / withdraw ----

    function test_cancel_stopsFutureCharges() public {
        uint256 planId = _planDefault();
        uint256 subId = _subscribe(planId, PRICE * 3);
        vm.prank(subscriber);
        vm.expectEmit(true, true, true, true);
        emit Cancelled(subId, subscriber, planId);
        mgr.cancel(subId);
        assertTrue(mgr.subscriptionOf(subId).cancelled);
        vm.warp(block.timestamp + PERIOD);
        vm.prank(keeper);
        vm.expectRevert(SubscriptionManager.AlreadyCancelled.selector);
        mgr.charge(subId);
    }

    function test_cancel_onlySubscriber() public {
        uint256 planId = _planDefault();
        uint256 subId = _subscribe(planId, PRICE);
        vm.prank(merchant);
        vm.expectRevert(SubscriptionManager.NotSubscriber.selector);
        mgr.cancel(subId);
    }

    function test_cancel_twiceReverts() public {
        uint256 planId = _planDefault();
        uint256 subId = _subscribe(planId, PRICE);
        vm.prank(subscriber);
        mgr.cancel(subId);
        vm.prank(subscriber);
        vm.expectRevert(SubscriptionManager.AlreadyCancelled.selector);
        mgr.cancel(subId);
    }

    function test_withdraw_fullFlow() public {
        uint256 planId = _planDefault();
        uint256 subId = _subscribe(planId, PRICE * 3);
        vm.warp(block.timestamp + PERIOD);
        vm.prank(keeper);
        mgr.charge(subId);
        uint256 before = token.balanceOf(merchant);
        vm.prank(merchant);
        vm.expectEmit(true, false, false, true);
        emit Withdrawn(merchant, PRICE * 2);
        mgr.withdraw();
        assertEq(token.balanceOf(merchant), before + PRICE * 2);
        assertEq(mgr.merchantBalance(merchant), 0);
    }

    function test_withdraw_rejectsEmpty() public {
        vm.prank(merchant);
        vm.expectRevert(SubscriptionManager.NothingToWithdraw.selector);
        mgr.withdraw();
    }

    function test_withdraw_onlyOwnBalance() public {
        // A second merchant cannot withdraw the first merchant's earnings.
        address merchant2 = makeAddr("merchant2");
        uint256 planId = _planDefault();
        _subscribe(planId, PRICE);
        vm.prank(merchant2);
        vm.expectRevert(SubscriptionManager.NothingToWithdraw.selector);
        mgr.withdraw();
        assertEq(mgr.merchantBalance(merchant), PRICE);
    }

    // ---- views ----

    function test_views_dueAndLapsed() public {
        uint256 planId = _planDefault();
        uint256 subId = _subscribe(planId, PRICE);
        assertFalse(mgr.isDue(subId));
        assertFalse(mgr.isLapsed(subId));
        vm.warp(block.timestamp + PERIOD);
        assertTrue(mgr.isDue(subId));
        assertFalse(mgr.isLapsed(subId));
        vm.warp(block.timestamp + 7 days + 1);
        assertFalse(mgr.isDue(subId));
        assertTrue(mgr.isLapsed(subId));
    }

    function test_authorizationNonce_differsByPeriodAndPlan() public {
        bytes32 n0 = mgr.authorizationNonce(subscriber, 0, 0);
        bytes32 n1 = mgr.authorizationNonce(subscriber, 0, 1);
        bytes32 nOther = mgr.authorizationNonce(subscriber, 1, 0);
        assertTrue(n0 != n1);
        assertTrue(n0 != nOther);
    }

    // ---- trial end-to-end ----

    function test_trialThenFirstPaidCharge() public {
        uint256 planId = _plan(PRICE, PERIOD, TRIAL);
        uint256 subId = _subscribe(planId, 0); // free trial, no allowance needed
        vm.warp(block.timestamp + TRIAL);
        assertTrue(mgr.isDue(subId));
        // Subscriber approves one period, keeper collects it.
        vm.prank(subscriber);
        token.approve(address(mgr), PRICE);
        vm.prank(keeper);
        mgr.charge(subId);
        SubscriptionManager.Subscription memory s = mgr.subscriptionOf(subId);
        assertEq(s.paidPeriods, 1);
        assertEq(s.paidUntil, block.timestamp + PERIOD);
        assertEq(mgr.merchantBalance(merchant), PRICE);
    }
}
