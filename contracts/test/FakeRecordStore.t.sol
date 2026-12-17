// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test, Vm} from "forge-std/Test.sol";
import {RecordStore} from "../src/RecordStore.sol";
import {FakeRecordStore} from "../src/attack/FakeRecordStore.sol";

/// Checks that the contract of the attacker used for SR8 emits an event identical to the real one.
contract FakeRecordStoreTest is Test {
    function test_EventIsIdenticalToTheRealOne() public pure {
        assertEq(FakeRecordStore.RecordStored.selector, RecordStore.RecordStored.selector);
    }

    function test_AnyoneCanForgeAnEvent() public {
        FakeRecordStore fake = new FakeRecordStore();
        bytes32 key = keccak256("some-record-id");
        bytes32 hash = sha256("forged");
        vm.recordLogs();
        vm.prank(address(0xBAD));
        fake.forge(key, "forged", hash);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        assertEq(logs.length, 1);
        assertEq(logs[0].topics[0], RecordStore.RecordStored.selector);
        assertEq(logs[0].topics[1], key);
        assertEq(abi.decode(logs[0].data, (bytes32)), hash);
        assertEq(logs[0].emitter, address(fake));
    }
}
