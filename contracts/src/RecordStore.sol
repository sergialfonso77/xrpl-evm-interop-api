// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title RecordStore
/// @notice Minimal storage contract of the API (Section 3.2.2).
/// Only the current writer (the account of the API) can store records; anyone can read them.
/// The write permission can be transferred to a new key if the current one is compromised (SR10),
/// in two steps: the new key must accept it, so a wrong address cannot lock the contract (T26).
/// The instance on the XRPL EVM Testnet (0x6fBc...3701) was deployed from the version with a
/// one-step transfer (git tag contract-v1-testnet); store, get and the event are the same.
contract RecordStore {
    struct Record {
        string payload;
        uint64 timestamp;
        bool exists;
    }

    /// @notice Maximum payload size in bytes, also enforced by the API (SR2).
    uint256 public constant MAX_PAYLOAD_BYTES = 4096;

    address public writer;
    /// @notice Key proposed as the new writer; it becomes the writer when it accepts (T26).
    address public pendingWriter;
    mapping(bytes32 => Record) private records;

    event RecordStored(bytes32 indexed id, bytes32 contentHash);
    event WriterTransferStarted(address indexed writer, address indexed pendingWriter);
    event WriterTransferred(address indexed previousWriter, address indexed newWriter);

    error NotWriter();
    error RecordAlreadyExists(bytes32 id);
    error PayloadTooLarge(uint256 size);
    error NotPendingWriter();

    modifier onlyWriter() {
        if (msg.sender != writer) revert NotWriter();
        _;
    }

    constructor() {
        writer = msg.sender;
        emit WriterTransferred(address(0), msg.sender);
    }

    /// @notice Stores a record. Records cannot be overwritten.
    function store(bytes32 id, string calldata payload) external onlyWriter {
        if (records[id].exists) revert RecordAlreadyExists(id);
        uint256 size = bytes(payload).length;
        if (size > MAX_PAYLOAD_BYTES) revert PayloadTooLarge(size);
        // A uint64 of seconds lasts for billions of years, so the cast cannot truncate.
        // forge-lint: disable-next-line(unsafe-typecast)
        records[id] = Record(payload, uint64(block.timestamp), true);
        // The event carries the SHA-256 hash of the payload, so that it can be compared
        // with the hash anchored on the XRP Ledger (independent verification, SR5).
        emit RecordStored(id, sha256(bytes(payload)));
    }

    /// @notice Returns a record. Reverts nothing: `exists` is false if the record is unknown.
    function get(bytes32 id) external view returns (string memory payload, uint64 timestamp, bool exists) {
        Record storage r = records[id];
        return (r.payload, r.timestamp, r.exists);
    }

    /// @notice First step of the transfer of the write permission to a new key (SR10): proposes it.
    /// The current writer keeps writing until the new key accepts. Proposing another address
    /// replaces the proposal, and address(0) cancels it.
    // address(0) is allowed on purpose: it cancels the proposal (nobody can accept as address(0)).
    // forge-lint: disable-next-line(missing-zero-check)
    function transferWriter(address newWriter) external onlyWriter {
        pendingWriter = newWriter;
        emit WriterTransferStarted(writer, newWriter);
    }

    /// @notice Second step: the proposed key accepts, which proves that its owner controls it (T26).
    function acceptWriter() external {
        if (msg.sender != pendingWriter) revert NotPendingWriter();
        emit WriterTransferred(writer, msg.sender);
        writer = msg.sender;
        // The end of the proposal is already reported by the WriterTransferred event above.
        // forge-lint: disable-next-line(missing-events-access-control)
        pendingWriter = address(0);
    }
}
