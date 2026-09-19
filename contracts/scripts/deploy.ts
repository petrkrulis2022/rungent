import { ethers } from "hardhat";

/**
 * Deploys MockUSDC (contracts/src/mocks/MockUSDC.sol) and mints a starting
 * balance to the operator wallet that services/api signs Scenario 2 payouts
 * from. Testnet only — MockUSDC's mint() is deliberately unrestricted, never
 * deploy this pattern against real USDC.
 *
 * Usage: OPERATOR_ADDRESS=0x... pnpm --filter @rundown/contracts deploy:sepolia
 * Then copy the printed address into services/api/.env's USDC_TOKEN_ADDRESS.
 */
async function main() {
  const operatorAddress = process.env.OPERATOR_ADDRESS;
  if (!operatorAddress) {
    throw new Error(
      "Set OPERATOR_ADDRESS to the address of the wallet whose private key you'll put in " +
        "services/api/.env as OPERATOR_PRIVATE_KEY — that's who signs Scenario 2 payouts."
    );
  }

  const USDC = await ethers.getContractFactory("MockUSDC");
  const usdc = await USDC.deploy();
  await usdc.waitForDeployment();
  const usdcAddress = await usdc.getAddress();
  console.log(`MockUSDC deployed to ${usdcAddress}`);

  const mintAmount = ethers.parseUnits("1000", 6); // 1000 testnet USDC (6 decimals), enough for many demo payouts
  const tx = await usdc.mint(operatorAddress, mintAmount);
  await tx.wait();
  console.log(`Minted 1000 mUSDC to operator wallet ${operatorAddress}`);

  console.log("\nSet in services/api/.env:");
  console.log(`USDC_TOKEN_ADDRESS=${usdcAddress}`);
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
