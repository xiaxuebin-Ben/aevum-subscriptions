// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SubscriptionManager} from "../../src/SubscriptionManager.sol";
import {Signing} from "../Signing.sol";

interface ITUSD8 is IERC20 {
    function DOMAIN_SEPARATOR() external view returns (bytes32);
    function authorizationState(address, bytes32) external view returns (bool);
}

/// @notice Runs SubscriptionManager against the REAL tUSD8 on a local fork of Aevum
///         testnet. No funds needed: `deal` writes a balance into the fork only.
///         Run with: make test-fork   (or: forge test --match-path 'test/fork/*' --fork-url aevum --evm-version shanghai)
contract AevumForkTest is Test {
    ITUSD8 constant TUSD8 = ITUSD8(0x456569838f1d43009A91ebA4263147Afd7233483);

    uint256 constant PRICE = 5e6; // 5 tUSD8
    uint64 constant PERIOD = 30 days;

    function test_realTusd8_domain() public view {
        assertEq(block.chainid, 44005, "run with --fork-url aevum");
        bytes32 expected = keccak256(
            abi.encode(
                keccak256(
                    "EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"
                ),
                keccak256("tUSD8"),
                keccak256("2"),
                uint256(44005),
                address(TUSD8)
            )
        );
        assertEq(TUSD8.DOMAIN_SEPARATOR(), expected);
    }

    function test_realTusd8_subscribeAndCharge() public {
        address merchant = makeAddr("merchant");
        address subscriber = makeAddr("subscriber");
        SubscriptionManager mgr = new SubscriptionManager(TUSD8);
        deal(address(TUSD8), subscriber, 100e6);

        vm.prank(merchant);
        uint256 planId = mgr.createPlan("Pro monthly", PRICE, PERIOD, 0);

        // Subscribe: approve exactly one period, pay it.
        vm.startPrank(subscriber);
        TUSD8.approve(address(mgr), PRICE * 3);
        uint256 subId = mgr.subscribe(planId);
        vm.stopPrank();
        assertEq(mgr.subscriptionOf(subId).paidPeriods, 1);
        assertEq(mgr.merchantBalance(merchant), PRICE);

        // One period later the keeper collects period 2 from the allowance.
        vm.warp(block.timestamp + PERIOD);
        vm.prank(makeAddr("keeper"));
        mgr.charge(subId);
        assertEq(mgr.subscriptionOf(subId).paidPeriods, 2);
        assertEq(mgr.merchantBalance(merchant), PRICE * 2);

        // Merchant withdraws.
        vm.prank(merchant);
        mgr.withdraw();
        assertEq(TUSD8.balanceOf(merchant), PRICE * 2);
    }

    function test_realTusd8_gaslessSubscribeAndCharge() public {
        address merchant = makeAddr("merchant");
        (address subscriber, uint256 key) = makeAddrAndKey("subscriber");
        SubscriptionManager mgr = new SubscriptionManager(TUSD8);
        deal(address(TUSD8), subscriber, 100e6);

        vm.prank(merchant);
        uint256 planId = mgr.createPlan("Pro monthly", PRICE, PERIOD, 0);

        // Gasless subscribe: subscriber signs, relayer submits.
        uint256 deadline = block.timestamp + 1 hours;
        (uint8 v, bytes32 r, bytes32 s) = _sign(
            mgr, key, subscriber, planId, 0, deadline
        );
        vm.prank(makeAddr("relayer"));
        uint256 subId =
            mgr.subscribeWithAuthorization(planId, subscriber, 0, deadline, v, r, s);
        assertEq(mgr.subscriptionOf(subId).paidPeriods, 1);
        assertTrue(TUSD8.authorizationState(subscriber, mgr.authorizationNonce(subscriber, planId, 0)));

        // One period later: gasless renewal with a fresh signature for period 1.
        vm.warp(block.timestamp + PERIOD);
        deadline = block.timestamp + 1 hours;
        (v, r, s) = _sign(mgr, key, subscriber, planId, 1, deadline);
        vm.prank(makeAddr("relayer"));
        mgr.chargeWithAuthorization(subId, 0, deadline, v, r, s);
        assertEq(mgr.subscriptionOf(subId).paidPeriods, 2);
        assertEq(mgr.merchantBalance(merchant), PRICE * 2);
    }

    function test_realTusd8_trialThenCharge() public {
        address merchant = makeAddr("merchant");
        address subscriber = makeAddr("subscriber");
        SubscriptionManager mgr = new SubscriptionManager(TUSD8);
        deal(address(TUSD8), subscriber, 100e6);

        vm.prank(merchant);
        uint256 planId = mgr.createPlan("Pro trial", PRICE, PERIOD, 7 days);

        vm.prank(subscriber);
        uint256 subId = mgr.subscribe(planId);
        assertEq(mgr.subscriptionOf(subId).paidPeriods, 0);

        vm.warp(block.timestamp + 7 days);
        vm.prank(subscriber);
        TUSD8.approve(address(mgr), PRICE);
        vm.prank(makeAddr("keeper"));
        mgr.charge(subId);
        assertEq(mgr.subscriptionOf(subId).paidPeriods, 1);
        assertEq(mgr.merchantBalance(merchant), PRICE);
    }

    function _sign(
        SubscriptionManager mgr,
        uint256 key,
        address subscriber,
        uint256 planId,
        uint32 periodIndex,
        uint256 validBefore
    ) internal view returns (uint8 v, bytes32 r, bytes32 s) {
        Signing.Auth memory a = Signing.Auth({
            from: subscriber,
            to: address(mgr),
            value: PRICE,
            validAfter: 0,
            validBefore: validBefore,
            nonce: mgr.authorizationNonce(subscriber, planId, periodIndex)
        });
        (v, r, s) = Signing.signReceive(vm, key, TUSD8.DOMAIN_SEPARATOR(), a);
    }
}
