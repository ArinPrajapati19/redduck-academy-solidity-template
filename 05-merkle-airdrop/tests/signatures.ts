import { keccak256, encodePacked, type WalletClient, type Address } from "viem";

export interface ClaimSignatureParts {
  v: number;
  r: `0x${string}`;
  s: `0x${string}`;
}

export async function signAirdropClaim(
  signerWallet: WalletClient,
  claimant: Address,
  amount: bigint,
  contractAddress: Address,
): Promise<ClaimSignatureParts> {
  const messageHash = keccak256(
    encodePacked(["address", "uint256", "address"], [claimant, amount, contractAddress]),
  );

  const signature = await signerWallet.signMessage({
    account: signerWallet.account!,
    message: { raw: messageHash },
  });

  const r = signature.slice(0, 66) as `0x${string}`;
  const s = `0x${signature.slice(66, 130)}` as `0x${string}`;
  let v = parseInt(signature.slice(130, 132), 16);
  if (v < 27) v += 27;

  return { v, r, s };
}
