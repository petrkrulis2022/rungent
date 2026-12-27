import { ethers } from "hardhat";
import * as fs from "fs";
import * as path from "path";

// ERC-8004 IdentityRegistry on Base Sepolia (same address on Ethereum Sepolia)
const IDENTITY_REGISTRY_ADDRESS = "0x8004A818BFB912233c491871b3d84c89A494BD9e";

// Owner wallet (the one you control, not the server's key)
const EXPECTED_OWNER_ADDRESS = "0x91200ecB46758413e4Ed3A0D2Cf13C853e2b8245";

// Minimal ERC-8004 IdentityRegistry ABI (just register)
const IDENTITY_REGISTRY_ABI = [
  "function register(string calldata agentURI) external returns (uint256 agentId)",
  "function ownerOf(uint256 agentId) external view returns (address)",
  "function tokenURI(uint256 agentId) external view returns (string)",
  "function totalSupply() external view returns (uint256)",
];

async function main() {
  const [deployer] = await ethers.getSigners();
  console.log(`Deployer: ${deployer.address}`);
  console.log(`Network: ${(await ethers.provider.getNetwork()).name}`);
  console.log(`Chain ID: ${(await ethers.provider.getNetwork()).chainId}`);

  // Verify deployer matches expected owner
  if (deployer.address.toLowerCase() !== EXPECTED_OWNER_ADDRESS.toLowerCase()) {
    console.error(`\nERROR: Deployer address does not match expected owner!`);
    console.error(`  Deployer: ${deployer.address}`);
    console.error(`  Expected: ${EXPECTED_OWNER_ADDRESS}`);
    console.error(`\nThe ERC-8004 register() function mints the NFT to msg.sender.`);
    console.error(`Update DEPLOYER_PRIVATE_KEY in .env to use the owner wallet's key.`);
    process.exit(1);
  }
  console.log(`✓ Deployer matches expected owner`);

  // Check deployer has ETH for gas
  const balance = await ethers.provider.getBalance(deployer.address);
  console.log(`Deployer balance: ${ethers.formatEther(balance)} ETH`);

  if (balance === 0n) {
    console.error("\nERROR: Deployer has no ETH for gas. Fund the wallet on Base Sepolia first.");
    console.error("Get testnet ETH from: https://faucet.circle.com/ (select Base Sepolia)");
    process.exit(1);
  }

  // Load registration JSON
  const registrationPath = path.join(__dirname, "../data/rungent-registration.json");
  const registrationJson = fs.readFileSync(registrationPath, "utf-8");
  const registration = JSON.parse(registrationJson);

  // For now, use the JSON directly as agentURI (in production, upload to IPFS first)
  // Note: This stores the JSON on-chain which is expensive. For mainnet, upload to IPFS
  // and store only the ipfs:// URI here.
  const agentURI = `data:application/json;base64,${Buffer.from(registrationJson).toString("base64")}`;

  console.log(`\nRegistration data:`);
  console.log(`  Name: ${registration.name}`);
  console.log(`  Skills: ${registration.skills.map((s: any) => `${s.name}@${s.version}`).join(", ")}`);
  console.log(`  Model: ${registration.model}`);

  // Connect to IdentityRegistry
  const registry = new ethers.Contract(IDENTITY_REGISTRY_ADDRESS, IDENTITY_REGISTRY_ABI, deployer);

  console.log(`\nRegistering Rungent on ERC-8004 IdentityRegistry...`);
  console.log(`Registry address: ${IDENTITY_REGISTRY_ADDRESS}`);

  // Register the agent
  const tx = await registry.register(agentURI);
  console.log(`Transaction hash: ${tx.hash}`);
  console.log("Waiting for confirmation...");

  const receipt = await tx.wait();
  console.log(`Confirmed in block ${receipt.blockNumber}`);

  // Get the agentId from the event (or query totalSupply - 1)
  const totalSupply = await registry.totalSupply();
  const agentId = totalSupply - 1n;

  console.log(`\n✅ Rungent registered!`);
  console.log(`  Agent ID: ${agentId}`);
  console.log(`  Owner: ${await registry.ownerOf(agentId)}`);
  console.log(`  View on explorer: https://sepolia.basescan.org/token/${IDENTITY_REGISTRY_ADDRESS}?a=${agentId}`);

  // Save the registration details
  const output = {
    agentId: agentId.toString(),
    registryAddress: IDENTITY_REGISTRY_ADDRESS,
    ownerAddress: EXPECTED_OWNER_ADDRESS,
    transactionHash: tx.hash,
    blockNumber: receipt.blockNumber,
    network: "base-sepolia",
    chainId: 84532,
    registeredAt: new Date().toISOString(),
    skills: registration.skills,
    model: registration.model,
  };

  const outputPath = path.join(__dirname, "../data/rungent-onchain.json");
  fs.writeFileSync(outputPath, JSON.stringify(output, null, 2));
  console.log(`\nRegistration details saved to: ${outputPath}`);
}

main()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error(error);
    process.exit(1);
  });
