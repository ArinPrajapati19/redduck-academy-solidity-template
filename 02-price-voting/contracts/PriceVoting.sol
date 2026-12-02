// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

/**
 * @title PriceVoting
 * @notice Token holders lock ERC-20 tokens behind any uint256 price to vote on it.
 *
 * Reflection — What would break if voters could withdraw locked tokens DURING
 * the voting period (before `votingEnd`)?
 *
 * 1. `_weightOf[price]` (and vote-power conservation): If a voter could withdraw
 *    their `_lockedOf[voter]` balance mid-voting without reducing `_weightOf[price]`,
 *    they could immediately re-vote with the same tokens and inflate `_weightOf[price]`
 *    arbitrarily.
 * 2. `_leaderPrice` and `_leaderWeight`: Even if mid-voting withdrawal decremented
 *    `_weightOf[price]`, withdrawing from the current `_leaderPrice` would drop its
 *    weight below another previously proposed price. Because the price space is an
 *    unbounded `uint256`, the contract cannot iterate over all prices to find the
 *    new `_leaderPrice` and `_leaderWeight`, leaving both state variables stale/wrong.
 */
contract PriceVoting {
    IERC20 private immutable _token;
    uint256 private immutable _votingEnd;

    mapping(uint256 price => uint256 weight) private _weightOf;
    mapping(address voter => uint256 amount) private _lockedOf;

    uint256 private _leaderPrice;
    uint256 private _leaderWeight;
    bool private _isTied;

    uint256 private _currentTokenPrice;
    bool private _finalized;

    error VotingEnded();
    error VotingActive();
    error AlreadyFinalized();
    error ZeroAmount();
    error NothingToClaim();
    error TransferFailed();

    event Voted(address indexed voter, uint256 indexed price, uint256 amount);
    event PriceFinalized(uint256 indexed price, uint256 weight);
    event Claimed(address indexed voter, uint256 amount);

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

        _lockedOf[msg.sender] += amount;
        uint256 newWeight = _weightOf[price] + amount;
        _weightOf[price] = newWeight;

        if (newWeight > _leaderWeight) {
            _leaderPrice = price;
            _leaderWeight = newWeight;
            _isTied = false;
        } else if (newWeight == _leaderWeight && price != _leaderPrice) {
            _isTied = true;
        }

        emit Voted(msg.sender, price, amount);
    }

    function finalize() external {
        if (block.timestamp < _votingEnd) revert VotingActive();
        if (_finalized) revert AlreadyFinalized();

        _finalized = true;
        if (_leaderWeight > 0 && !_isTied) {
            _currentTokenPrice = _leaderPrice;
        }

        emit PriceFinalized(_currentTokenPrice, _isTied ? 0 : _leaderWeight);
    }

    function claim() external {
        if (block.timestamp < _votingEnd) revert VotingActive();

        uint256 amount = _lockedOf[msg.sender];
        if (amount == 0) revert NothingToClaim();

        _lockedOf[msg.sender] = 0;
        bool ok = _token.transfer(msg.sender, amount);
        if (!ok) revert TransferFailed();

        emit Claimed(msg.sender, amount);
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
        return _lockedOf[voter];
    }

    function leader() external view returns (uint256 price, uint256 weight) {
        return (_leaderPrice, _leaderWeight);
    }

    function currentTokenPrice() external view returns (uint256) {
        return _currentTokenPrice;
    }

    function finalized() external view returns (bool) {
        return _finalized;
    }
}
