import { ethers } from "ethers";

/**
 * The one on-chain settlement primitive in this codebase: a flat USDC
 * transfer from the operator's EOA. Every scenario that pays anyone out
 * (Takedown/Stash/Burn's hunter payout, The Setup's bike purchase and
 * jammer-pot credit) treats this same funded key as "the Rungent's wallet" —
 * there is no per-session Rungent wallet anywhere in this codebase.
 *
 * Gracefully no-ops if any of the three env vars is unset, or if the
 * transfer itself fails: `ok` stays true (the caller's own state — a claim,
 * a purchase — is still valid), `txHash` is simply absent. This is the exact
 * behavior /claim has always had; extracted here so it's not duplicated
 * anywhere settlement is needed.
 */
export interface PayoutResult {
  ok: boolean;
  txHash?: string;
  message: string;
}

export async function sendUsdc(toAddress: string, amountDecimalString: string): Promise<PayoutResult> {
  const rpcUrl = process.env.SEPOLIA_RPC_URL;
  const operatorKey = process.env.OPERATOR_PRIVATE_KEY;
  const usdcAddress = process.env.USDC_TOKEN_ADDRESS;

  if (!rpcUrl || !operatorKey || !usdcAddress) {
    return { ok: true, message: "Verified, but on-chain settlement is not configured." };
  }

  try {
    const provider = new ethers.providers.JsonRpcProvider(rpcUrl);
    const signer = new ethers.Wallet(operatorKey, provider);
    const usdc = new ethers.Contract(
      usdcAddress,
      ["function transfer(address to, uint256 amount) external returns (bool)"],
      signer
    );
    const amount = ethers.utils.parseUnits(amountDecimalString, 6);
    const tx = await usdc.transfer(toAddress, amount);
    await tx.wait(1);
    return { ok: true, txHash: tx.hash, message: "Confirmed." };
  } catch (e) {
    console.error("[api] sendUsdc settlement failed", e);
    return { ok: true, message: "Verified, but on-chain settlement failed. Check the operator wallet." };
  }
}
