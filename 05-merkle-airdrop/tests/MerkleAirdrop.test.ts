import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { network } from "hardhat";
import { parseEther, getAddress } from "viem";
import { MerkleTree, type AirdropEntry } from "./merkle.ts";
import { signAirdropClaim } from "./signatures.ts";

const { viem } = await network.connect();

describe("MerkleAirdrop", function () {
  async function deployFixture() {
    const [deployer, alice, bob, carol, signer, dave, eve] = await viem.getWalletClients();

    const entries: AirdropEntry[] = [
      { account: getAddress(alice.account.address), amount: parseEther("100") },
      { account: getAddress(bob.account.address), amount: parseEther("200") },
      { account: getAddress(carol.account.address), amount: parseEther("300") },
      { account: getAddress(eve.account.address), amount: parseEther("50") },
    ];
    const tree = new MerkleTree(entries);

    const token = await viem.deployContract("Token", [
      "Redduck Token",
      "RDDK",
      parseEther("100000000000000"),
    ]);
    const airdrop = await viem.deployContract("MerkleAirdrop", [
      token.address,
      tree.root,
      signer.account.address,
    ]);

    await token.write.transfer([airdrop.address, parseEther("100000000000000")], {
      account: deployer.account,
    });

    return { entries, tree, token, airdrop, deployer, alice, bob, carol, signer, dave, eve };
  }

  it("lets an eligible account claim its allocation with a Merkle proof", async function () {
    const { entries, tree, token, airdrop, alice } = await deployFixture();

    const proof = tree.getProof(0);
    const { account, amount } = entries[0];

    await airdrop.write.claim([amount, proof], { account: alice.account });

    assert.equal((await token.read.balanceOf([account])) as bigint, amount);
    assert.equal((await airdrop.read.hasClaimed([account])) as boolean, true);
  });

  it("lets an authorized account claim with an admin signature (not on the Merkle list)", async function () {
    const { token, airdrop, signer, dave } = await deployFixture();

    const daveAddr = getAddress(dave.account.address);
    const amount = parseEther("50");

    const { v, r, s } = await signAirdropClaim(signer, daveAddr, amount, airdrop.address);

    await airdrop.write.claimWithSignature([amount, v, r, s], { account: dave.account });

    assert.equal((await token.read.balanceOf([daveAddr])) as bigint, amount);
    assert.equal((await airdrop.read.hasClaimed([daveAddr])) as boolean, true);
  });

  it("rejects invalid Merkle proofs and wrong amounts", async function () {
    const { entries, tree, airdrop, alice, dave } = await deployFixture();

    const proof = tree.getProof(0);

    // Wrong amount
    await viem.assertions.revertWithCustomError(
      airdrop.write.claim([entries[0].amount + 1n, proof], { account: alice.account }),
      airdrop,
      "InvalidProof",
    );

    // Proof belongs to alice, not dave
    await viem.assertions.revertWithCustomError(
      airdrop.write.claim([entries[0].amount, proof], { account: dave.account }),
      airdrop,
      "InvalidProof",
    );
  });

  it("rejects signature from wrong signer, wrong recipient, or wrong contract", async function () {
    const { tree, token, airdrop, alice, signer, dave } = await deployFixture();

    const daveAddr = getAddress(dave.account.address);
    const amount = parseEther("50");

    // Wrong signer
    const badSig = await signAirdropClaim(alice, daveAddr, amount, airdrop.address);
    await viem.assertions.revertWithCustomError(
      airdrop.write.claimWithSignature([amount, badSig.v, badSig.r, badSig.s], {
        account: dave.account,
      }),
      airdrop,
      "InvalidSignature",
    );

    // Wrong recipient (signed for dave, submitted by alice)
    const daveSig = await signAirdropClaim(signer, daveAddr, amount, airdrop.address);
    await viem.assertions.revertWithCustomError(
      airdrop.write.claimWithSignature([amount, daveSig.v, daveSig.r, daveSig.s], {
        account: alice.account,
      }),
      airdrop,
      "InvalidSignature",
    );

    // Cross-contract replay: signature for `airdrop` fails on `airdrop2`
    const airdrop2 = await viem.deployContract("MerkleAirdrop", [
      token.address,
      tree.root,
      signer.account.address,
    ]);
    await viem.assertions.revertWithCustomError(
      airdrop2.write.claimWithSignature([amount, daveSig.v, daveSig.r, daveSig.s], {
        account: dave.account,
      }),
      airdrop2,
      "InvalidSignature",
    );
  });

  it("enforces shared hasClaimed across both claim paths", async function () {
    const { entries, tree, airdrop, alice, signer } = await deployFixture();

    const aliceAddr = getAddress(alice.account.address);
    const proof = tree.getProof(0);

    // Claim via Merkle first
    await airdrop.write.claim([entries[0].amount, proof], { account: alice.account });

    // Cannot claim again via Merkle
    await viem.assertions.revertWithCustomError(
      airdrop.write.claim([entries[0].amount, proof], { account: alice.account }),
      airdrop,
      "AlreadyClaimed",
    );

    // Cannot claim again via Signature
    const sig = await signAirdropClaim(signer, aliceAddr, parseEther("10"), airdrop.address);
    await viem.assertions.revertWithCustomError(
      airdrop.write.claimWithSignature([parseEther("10"), sig.v, sig.r, sig.s], {
        account: alice.account,
      }),
      airdrop,
      "AlreadyClaimed",
    );
  });
});
