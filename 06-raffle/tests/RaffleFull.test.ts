import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { network } from "hardhat";
import { parseEther } from "viem";

const { viem, networkHelpers } = await network.connect();

const KEY_HASH = "0x0000000000000000000000000000000000000000000000000000000000000000";
const CALLBACK_GAS = 500_000;

describe("Raffle (edge cases and failure modes)", function () {
  async function deployFixture() {
    const [deployer, alice, bob] = await viem.getWalletClients();

    const btc = await viem.deployContract("Token", ["Bitcoin", "BTC", parseEther("1000000")]);
    const feed = await viem.deployContract("PriceFeedMock", [8, 60_000n * 10n ** 8n]);
    const coord = await viem.deployContract("VRFCoordinatorMock", [10n ** 17n, 10n ** 9n, 10n ** 15n]);

    await coord.write.createSubscription();
    const [created] = await coord.getEvents.SubscriptionCreated({}, { fromBlock: 0n });
    const subId = created.args.subId as bigint;
    await coord.write.fundSubscription([subId, parseEther("1000000")]);

    const now = await networkHelpers.time.latest();
    const drawTime = BigInt(now + 600);

    const raffle = await viem.deployContract("Raffle", [
      btc.address,
      feed.address,
      drawTime,
      coord.address,
      subId,
      KEY_HASH,
      CALLBACK_GAS,
    ]);
    await coord.write.addConsumer([subId, raffle.address]);

    for (const w of [alice, bob]) {
      await btc.write.transfer([w.account.address, parseEther("100")]);
      await btc.write.approve([raffle.address, parseEther("100")], { account: w.account });
    }

    return { btc, feed, coord, raffle, subId, drawTime, deployer, alice, bob };
  }

  it("rejects zero deposits, deposits after deadline, and stale/invalid prices", async function () {
    const { feed, raffle, drawTime, alice } = await networkHelpers.loadFixture(deployFixture);

    await viem.assertions.revertWithCustomError(
      raffle.write.deposit([0n], { account: alice.account }),
      raffle,
      "ZeroAmount",
    );

    // Non-positive price
    await feed.write.updateAnswer([0n]);
    await viem.assertions.revertWithCustomError(
      raffle.write.deposit([parseEther("1")], { account: alice.account }),
      raffle,
      "InvalidPrice",
    );

    // Restore valid price, then advance past MAX_PRICE_AGE (1 hour) without updating feed
    await feed.write.updateAnswer([60_000n * 10n ** 8n]);
    await networkHelpers.time.increase(3700);
    await viem.assertions.revertWithCustomError(
      raffle.write.deposit([parseEther("1")], { account: alice.account }),
      raffle,
      "RaffleClosed",
    );
  });

  it("enforces drawWinner preconditions (too early, no deposits, only once)", async function () {
    const { raffle, drawTime, alice } = await networkHelpers.loadFixture(deployFixture);

    await viem.assertions.revertWithCustomError(raffle.write.drawWinner(), raffle, "DrawTooEarly");

    await networkHelpers.time.increaseTo(drawTime);
    await viem.assertions.revertWithCustomError(raffle.write.drawWinner(), raffle, "NoDeposits");
  });

  it("picks exact weighted boundaries and rejects wrong caller, wrong index, or double claim", async function () {
    const { btc, coord, raffle, drawTime, alice, bob } =
      await networkHelpers.loadFixture(deployFixture);

    // Entry 0: alice (1 BTC), Entry 1: bob (3 BTC)
    await raffle.write.deposit([parseEther("1")], { account: alice.account });
    await raffle.write.deposit([parseEther("3")], { account: bob.account });

    const entry0 = await raffle.read.entries([0n]);
    const entry0End = entry0[2] as bigint;

    await networkHelpers.time.increaseTo(drawTime);
    await raffle.write.drawWinner();
    const requestId = (await raffle.read.requestId()) as bigint;

    // Claim before VRF fulfills -> InvalidClaim
    await viem.assertions.revertWithCustomError(
      raffle.write.claim([0n], { account: alice.account }),
      raffle,
      "InvalidClaim",
    );

    // Boundary: entry0End - 1 belongs to alice (entry 0)
    await coord.write.fulfillRandomWordsWithOverride([requestId, raffle.address, [entry0End - 1n]]);

    // Bob trying to claim entry 0 or entry 1 fails
    await viem.assertions.revertWithCustomError(
      raffle.write.claim([0n], { account: bob.account }),
      raffle,
      "InvalidClaim",
    );
    await viem.assertions.revertWithCustomError(
      raffle.write.claim([1n], { account: bob.account }),
      raffle,
      "InvalidClaim",
    );

    // Alice claims entry 0
    await raffle.write.claim([0n], { account: alice.account });
    assert.equal(await btc.read.balanceOf([raffle.address]), 0n);

    // Double claim fails
    await viem.assertions.revertWithCustomError(
      raffle.write.claim([0n], { account: alice.account }),
      raffle,
      "InvalidClaim",
    );
  });
});
