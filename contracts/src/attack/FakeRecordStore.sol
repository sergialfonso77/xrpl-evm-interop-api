// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title FakeRecordStore
/// @notice Contract of an attacker, used ONLY to test requirement SR8 (threat T19 of the threat model).
/// It emits exactly the same event as RecordStore, with any key and any hash, as in the first attack
/// against the communicator of a bridge described by Lee et al. (2023). The API must ignore its events,
/// because they do not come from the published address of its own contract. Do not use it for anything else.
contract FakeRecordStore {
    /// @notice Same signature as RecordStore.RecordStored, so its topic 0 is identical.
    event RecordStored(bytes32 indexed id, bytes32 contentHash);

    mapping(bytes32 => string) private records;

    /// @notice Stores any payload under any key and emits an event with any hash. Anyone can call it.
    function forge(bytes32 id, string calldata payload, bytes32 contentHash) external {
        records[id] = payload;
        emit RecordStored(id, contentHash);
    }

    /// @notice Same reading function as RecordStore, so that it could be confused with it.
    function get(bytes32 id) external view returns (string memory payload, uint64 timestamp, bool exists) {
        payload = records[id];
        // forge-lint: disable-next-line(unsafe-typecast)
        return (payload, uint64(block.timestamp), bytes(payload).length > 0);
    }
}
