// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {RecordStore} from "../src/RecordStore.sol";

contract RecordStoreTest is Test {
    RecordStore store;
    address other = address(0xBEEF);

    function setUp() public {
        store = new RecordStore();
    }

    function test_StoreAndGet() public {
        bytes32 id = keccak256("record-1");
        store.store(id, "hello");
        (string memory payload,, bool exists) = store.get(id);
        assertTrue(exists);
        assertEq(payload, "hello");
    }

    function test_EmitsSha256OfPayload() public {
        bytes32 id = keccak256("record-2");
        vm.expectEmit(true, false, false, true);
        emit RecordStore.RecordStored(id, sha256(bytes("hello")));
        store.store(id, "hello");
    }

    function test_RevertWhen_NotWriter() public {
        vm.prank(other);
        vm.expectRevert(RecordStore.NotWriter.selector);
        store.store(keccak256("x"), "data");
    }

    function test_RevertWhen_Overwrite() public {
        bytes32 id = keccak256("record-3");
        store.store(id, "a");
        vm.expectRevert(abi.encodeWithSelector(RecordStore.RecordAlreadyExists.selector, id));
        store.store(id, "b");
    }

    function test_RevertWhen_PayloadTooLarge() public {
        bytes memory big = new bytes(4097);
        vm.expectRevert(abi.encodeWithSelector(RecordStore.PayloadTooLarge.selector, 4097));
        store.store(keccak256("big"), string(big));
    }

    function test_TransferWriter() public {
        store.transferWriter(other);
        vm.prank(other);
        store.acceptWriter();
        assertEq(store.writer(), other);
        assertEq(store.pendingWriter(), address(0));
        vm.expectRevert(RecordStore.NotWriter.selector);
        store.store(keccak256("y"), "data");
        vm.prank(other);
        store.store(keccak256("y"), "data");
    }

    // T26: a proposal does not change the writer until the new key accepts it.
    function test_ProposalDoesNotChangeTheWriter() public {
        vm.expectEmit(true, true, false, false);
        emit RecordStore.WriterTransferStarted(address(this), other);
        store.transferWriter(other);
        assertEq(store.writer(), address(this));
        assertEq(store.pendingWriter(), other);
        store.store(keccak256("still-writer"), "data");
    }

    // T26: a wrong address (a key that nobody controls) never becomes the writer, and the
    // current writer can fix the proposal.
    function test_WrongAddressCanBeCorrected() public {
        address wrong = address(0xDEAD);
        store.transferWriter(wrong);
        store.transferWriter(other);
        vm.prank(wrong);
        vm.expectRevert(RecordStore.NotPendingWriter.selector);
        store.acceptWriter();
        vm.expectEmit(true, true, false, false);
        emit RecordStore.WriterTransferred(address(this), other);
        vm.prank(other);
        store.acceptWriter();
        assertEq(store.writer(), other);
    }

    function test_ProposalCanBeCancelled() public {
        store.transferWriter(other);
        store.transferWriter(address(0));
        vm.prank(other);
        vm.expectRevert(RecordStore.NotPendingWriter.selector);
        store.acceptWriter();
        assertEq(store.writer(), address(this));
    }

    function test_RevertWhen_NotPendingWriterAccepts() public {
        store.transferWriter(other);
        vm.prank(address(0xBAD));
        vm.expectRevert(RecordStore.NotPendingWriter.selector);
        store.acceptWriter();
        // Nobody can accept when there is no proposal (pendingWriter is address(0)).
        RecordStore fresh = new RecordStore();
        vm.prank(address(0xBAD));
        vm.expectRevert(RecordStore.NotPendingWriter.selector);
        fresh.acceptWriter();
    }

    function test_RevertWhen_NotWriterProposes() public {
        vm.prank(other);
        vm.expectRevert(RecordStore.NotWriter.selector);
        store.transferWriter(other);
    }

    function test_UnknownRecordDoesNotExist() public view {
        (,, bool exists) = store.get(keccak256("missing"));
        assertFalse(exists);
    }
}
