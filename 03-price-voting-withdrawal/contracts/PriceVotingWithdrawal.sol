// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

/**
 * @title PriceVotingWithdrawal
 * @notice Token holders lock ERC-20 tokens behind any uint256 price and may
 *         withdraw their locked tokens at any time (including during voting).
 *
 * Reflection — What implementation strategy did we pick for handling
 * withdrawal-induced leader changes, and why?
 *
 * Strategy: Track each voter's per-price stake (`_lockedOnPrice[voter][price]`),
 * maintain a deduplicated list of proposed prices (`_proposedPrices`), and
 * resolve the winner lazily in `finalize()` after `votingEnd`.
 *
 * Why: In the previous task's eager-leader pattern (`_leaderPrice` / `_leaderWeight`),
 * a mid-voting withdrawal from `_leaderPrice` reduces its weight, potentially
 * dropping it below another previously proposed price. With an unbounded `uint256`
 * price space, an eager tracker cannot know which price is the new leader without
 * scanning all proposed prices on every withdrawal. Deferring the scan to a
 * single `finalize()` call after voting ends guarantees the exact winner
 * accounting for all votes and withdrawals.
 */
contract PriceVotingWithdrawal {
    IERC20 private immutable _token;
    uint256 private immutable _votingEnd;

    mapping(uint256 price => uint256 weight) private _weightOf;
    mapping(address voter => mapping(uint256 price => uint256 amount)) private _lockedOnPrice;
    mapping(address voter => uint256 amount) private _totalLockedOf;

    uint256[] private _proposedPrices;
    mapping(uint256 price => bool) private _isProposed;

    uint256 private _currentTokenPrice;
    bool private _finalized;

    error VotingEnded();
    error VotingActive();
    error AlreadyFinalized();
    error ZeroAmount();
    error InsufficientLocked();
    error TransferFailed();

    event Voted(address indexed voter, uint256 indexed price, uint256 amount);
    event Withdrawn(address indexed voter, uint256 indexed price, uint256 amount);
    event PriceFinalized(uint256 indexed price, uint256 weight);

    constructor(IERC20 token_, uint256 votingEnd_) {
        _token = token_;
        _votingEnd = votingEnd_;
    }

    // ----- write -----

    function vote(uint256 price, uint256 amount) external {
        if (block.timestamp >= _votingEnd) revert VotingEnded();
        if (amount == 0) revert ZeroAmount();

        bool ok = _token.transferFrom(msg.sender, address(this), amount);
        if (!ok) revert TransferFailed();

        if (!_isProposed[price]) {
            _isProposed[price] = true;
            _proposedPrices.push(price);
        }

        _lockedOnPrice[msg.sender][price] += amount;
        _totalLockedOf[msg.sender] += amount;
        _weightOf[price] += amount;

        emit Voted(msg.sender, price, amount);
    }

    function withdraw(uint256 price, uint256 amount) external {
        if (amount == 0) revert ZeroAmount();
        if (_lockedOnPrice[msg.sender][price] < amount) revert InsufficientLocked();

        _lockedOnPrice[msg.sender][price] -= amount;
        _totalLockedOf[msg.sender] -= amount;
        _weightOf[price] -= amount;

        bool ok = _token.transfer(msg.sender, amount);
        if (!ok) revert TransferFailed();

        emit Withdrawn(msg.sender, price, amount);
    }

    function finalize() external {
        if (block.timestamp < _votingEnd) revert VotingActive();
        if (_finalized) revert AlreadyFinalized();

        _finalized = true;

        uint256 bestPrice = 0;
        uint256 bestWeight = 0;
        bool isTied = false;

        uint256 len = _proposedPrices.length;
        for (uint256 i = 0; i < len; i++) {
            uint256 p = _proposedPrices[i];
            uint256 w = _weightOf[p];
            if (w > bestWeight) {
                bestWeight = w;
                bestPrice = p;
                isTied = false;
            } else if (w > 0 && w == bestWeight) {
                isTied = true;
            }
        }

        if (bestWeight > 0 && !isTied) {
            _currentTokenPrice = bestPrice;
        }

        emit PriceFinalized(_currentTokenPrice, isTied ? 0 : bestWeight);
    }

    // ----- read -----

    function token() external view returns (IERC20) {
        return _token;
    }

    function votingEnd() external view returns (uint256) {
        return _votingEnd;
    }

    function weightOf(uint256 price) external view returns (uint256) {
        return _weightOf[price];
    }

    function lockedOf(address voter) external view returns (uint256) {
        return _totalLockedOf[voter];
    }

    function lockedOnPrice(address voter, uint256 price) external view returns (uint256) {
        return _lockedOnPrice[voter][price];
    }

    function currentTokenPrice() external view returns (uint256) {
        return _currentTokenPrice;
    }

    function finalized() external view returns (bool) {
        return _finalized;
    }
}
