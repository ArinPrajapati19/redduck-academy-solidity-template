import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { network } from "hardhat";
import { getAddress, parseEther } from "viem";

const { viem, networkHelpers } = await network.connect();

const ONE_DAY = 60 * 60 * 24;

describe("PriceVotingWithdrawal", function () {
  async function deployFixture() {
    const [deployer, alice, bob, carol] = await viem.getWalletClients();

    const token = await viem.deployContract("Token", ["Vote Token", "VOTE", parseEther("1000000")]);

    const now = await networkHelpers.time.latest();
    const votingEnd = BigInt(now + ONE_DAY);

    const voting = await viem.deployContract("PriceVotingWithdrawal", [token.address, votingEnd]);

    for (const w of [alice, bob, carol]) {
      await token.write.transfer([w.account.address, parseEther("1000")]);
      await token.write.approve([voting.address, parseEther("1000")], { account: w.account });
    }

    return { token, voting, votingEnd, deployer, alice, bob, carol };
  }

  describe("voting", function () {
    it("allows voting multiple times for same or different prices", async function () {
      const { voting, alice } = await networkHelpers.loadFixture(deployFixture);

      await voting.write.vote([100n, parseEther("40")], { account: alice.account });
      await voting.write.vote([100n, parseEther("20")], { account: alice.account });
      await voting.write.vote([200n, parseEther("30")], { account: alice.account });

      assert.equal(await voting.read.weightOf([100n]), parseEther("60"));
      assert.equal(await voting.read.weightOf([200n]), parseEther("30"));
      assert.equal(await voting.read.lockedOf([alice.account.address]), parseEther("90"));
    });

    it("reverts when voting after votingEnd or with zero amount", async function () {
      const { voting, votingEnd, alice } = await networkHelpers.loadFixture(deployFixture);

      await viem.assertions.revertWithCustomError(
        voting.write.vote([100n, 0n], { account: alice.account }),
        voting,
        "ZeroAmount",
      );

      await networkHelpers.time.increaseTo(votingEnd);
      await viem.assertions.revertWithCustomError(
        voting.write.vote([100n, parseEther("10")], { account: alice.account }),
        voting,
        "VotingEnded",
      );
    });
  });

  describe("mid-voting withdrawal", function () {
    it("allows partial and full withdrawal during voting and re-voting", async function () {
      const { token, voting, votingEnd, alice, bob } =
        await networkHelpers.loadFixture(deployFixture);

      await voting.write.vote([100n, parseEther("100")], { account: alice.account });
      await voting.write.vote([200n, parseEther("60")], { account: bob.account });

      // Alice withdraws 70 from price 100 mid-voting -> price 100 drops to 30, price 200 leads with 60
      await viem.assertions.emitWithArgs(
        voting.write.withdraw([100n, parseEther("70")], { account: alice.account }),
        voting,
        "Withdrawn",
        [getAddress(alice.account.address), 100n, parseEther("70")],
      );

      assert.equal(await voting.read.weightOf([100n]), parseEther("30"));
      assert.equal(await voting.read.lockedOf([alice.account.address]), parseEther("30"));
      assert.equal(await token.read.balanceOf([alice.account.address]), parseEther("970"));

      // Alice re-votes 50 on price 200
      await voting.write.vote([200n, parseEther("50")], { account: alice.account });
      assert.equal(await voting.read.weightOf([200n]), parseEther("110"));

      await networkHelpers.time.increaseTo(votingEnd);
      await voting.write.finalize();

      assert.equal(await voting.read.currentTokenPrice(), 200n);
      assert.equal(await voting.read.finalized(), true);
    });

    it("reverts if withdrawing more than locked on that price", async function () {
      const { voting, alice } = await networkHelpers.loadFixture(deployFixture);

      await voting.write.vote([100n, parseEther("50")], { account: alice.account });

      await viem.assertions.revertWithCustomError(
        voting.write.withdraw([100n, parseEther("51")], { account: alice.account }),
        voting,
        "InsufficientLocked",
      );
    });

    it("allows withdrawing after votingEnd", async function () {
      const { token, voting, votingEnd, alice } = await networkHelpers.loadFixture(deployFixture);

      await voting.write.vote([100n, parseEther("50")], { account: alice.account });
      await networkHelpers.time.increaseTo(votingEnd);

      await voting.write.withdraw([100n, parseEther("50")], { account: alice.account });
      assert.equal(await voting.read.lockedOf([alice.account.address]), 0n);
      assert.equal(await token.read.balanceOf([alice.account.address]), parseEther("1000"));
    });
  });

  describe("finalize edge cases", function () {
    it("reverts before votingEnd and if finalized twice", async function () {
      const { voting, votingEnd } = await networkHelpers.loadFixture(deployFixture);

      await viem.assertions.revertWithCustomError(voting.write.finalize(), voting, "VotingActive");

      await networkHelpers.time.increaseTo(votingEnd);
      await voting.write.finalize();

      await viem.assertions.revertWithCustomError(
        voting.write.finalize(),
        voting,
        "AlreadyFinalized",
      );
    });

    it("keeps currentTokenPrice at 0 when all votes were withdrawn or tied", async function () {
      const { voting, votingEnd, alice, bob } = await networkHelpers.loadFixture(deployFixture);

      await voting.write.vote([100n, parseEther("50")], { account: alice.account });
      await voting.write.vote([200n, parseEther("50")], { account: bob.account });

      await networkHelpers.time.increaseTo(votingEnd);
      await voting.write.finalize();

      assert.equal(await voting.read.currentTokenPrice(), 0n);
    });
  });
});
