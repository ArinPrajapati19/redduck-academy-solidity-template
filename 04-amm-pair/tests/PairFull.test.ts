import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { network } from "hardhat";
import { parseEther } from "viem";

const { viem, networkHelpers } = await network.connect();

describe("Pair (liquidity, removal, and edge cases)", function () {
  async function deployFixture() {
    const [deployer, alice, bob] = await viem.getWalletClients();

    const tokenA = await viem.deployContract("Token", ["Token A", "AAA", parseEther("1000000")]);
    const tokenB = await viem.deployContract("Token", ["Token B", "BBB", parseEther("1000000")]);
    const pair = await viem.deployContract("Pair", [tokenA.address, tokenB.address]);

    for (const w of [alice, bob]) {
      await tokenA.write.transfer([w.account.address, parseEther("100000")]);
      await tokenB.write.transfer([w.account.address, parseEther("100000")]);
    }

    for (const w of [deployer, alice, bob]) {
      await tokenA.write.approve([pair.address, parseEther("1000000")], { account: w.account });
      await tokenB.write.approve([pair.address, parseEther("1000000")], { account: w.account });
    }

    return { pair, tokenA, tokenB, deployer, alice, bob };
  }

  it("locks MINIMUM_LIQUIDITY on first deposit", async function () {
    const { pair, deployer } = await networkHelpers.loadFixture(deployFixture);

    await pair.write.addLiquidity([parseEther("100"), parseEther("100")]);

    const lpBalance = await pair.read.balanceOf([deployer.account.address]);
    const totalSupply = await pair.read.totalSupply();
    const minLiq = await pair.read.MINIMUM_LIQUIDITY();

    assert.equal(lpBalance, parseEther("100") - minLiq);
    assert.equal(totalSupply, parseEther("100"));
  });

  it("mints proportional LP on subsequent deposits and uses min ratio if unbalanced", async function () {
    const { pair, alice } = await networkHelpers.loadFixture(deployFixture);

    await pair.write.addLiquidity([parseEther("1000"), parseEther("1000")]);
    // Alice deposits 100 AAA and 200 BBB -> min ratio is 100/1000 = 10% of totalSupply
    await pair.write.addLiquidity([parseEther("100"), parseEther("200")], {
      account: alice.account,
    });

    assert.equal(await pair.read.balanceOf([alice.account.address]), parseEther("100"));
    assert.equal(await pair.read.reserve0(), parseEther("1100"));
    assert.equal(await pair.read.reserve1(), parseEther("1200"));
  });

  it("reverts addLiquidity on zero amounts or insufficient initial liquidity", async function () {
    const { pair } = await networkHelpers.loadFixture(deployFixture);

    await viem.assertions.revertWithCustomError(
      pair.write.addLiquidity([0n, parseEther("10")]),
      pair,
      "InsufficientAmount",
    );

    await viem.assertions.revertWithCustomError(
      pair.write.addLiquidity([500n, 500n]),
      pair,
      "InsufficientLiquidity",
    );
  });

  it("burns LP tokens and returns proportional reserves on removeLiquidity", async function () {
    const { pair, tokenA, tokenB, alice } = await networkHelpers.loadFixture(deployFixture);

    await pair.write.addLiquidity([parseEther("1000"), parseEther("1000")]);
    await pair.write.addLiquidity([parseEther("500"), parseEther("500")], {
      account: alice.account,
    });

    const lp = await pair.read.balanceOf([alice.account.address]);
    const aBefore = await tokenA.read.balanceOf([alice.account.address]);
    const bBefore = await tokenB.read.balanceOf([alice.account.address]);

    await pair.write.removeLiquidity([lp], { account: alice.account });

    assert.equal(await pair.read.balanceOf([alice.account.address]), 0n);
    assert.equal((await tokenA.read.balanceOf([alice.account.address])) - aBefore, parseEther("500"));
    assert.equal((await tokenB.read.balanceOf([alice.account.address])) - bBefore, parseEther("500"));
  });

  it("enforces slippage protection and rejects invalid token on swap", async function () {
    const { pair, tokenA, alice } = await networkHelpers.loadFixture(deployFixture);

    await pair.write.addLiquidity([parseEther("1000"), parseEther("1000")]);

    await viem.assertions.revertWithCustomError(
      pair.write.swap([alice.account.address, parseEther("10"), 0n], { account: alice.account }),
      pair,
      "InvalidToken",
    );

    await viem.assertions.revertWithCustomError(
      pair.write.swap([tokenA.address, parseEther("100"), parseEther("95")], {
        account: alice.account,
      }),
      pair,
      "InsufficientOutput",
    );
  });

  it("supports swapping token1 for token0", async function () {
    const { pair, tokenB, alice } = await networkHelpers.loadFixture(deployFixture);

    await pair.write.addLiquidity([parseEther("1000"), parseEther("1000")]);
    const r0Before = await pair.read.reserve0();
    const r1Before = await pair.read.reserve1();

    const expectedOut = await pair.read.getAmountOut([parseEther("100"), r1Before, r0Before]);
    await pair.write.swap([tokenB.address, parseEther("100"), expectedOut], {
      account: alice.account,
    });

    assert.equal(await pair.read.reserve1(), r1Before + parseEther("100"));
    assert.equal(await pair.read.reserve0(), r0Before - expectedOut);
  });
});
