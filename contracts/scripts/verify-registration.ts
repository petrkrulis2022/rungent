import { ethers } from "hardhat";

const TX_HASH = "0xca308f536f475458106351a0405eadf1bb9b37ef44d5e84c8082410f6a9186b9";
const IDENTITY_REGISTRY_ADDRESS = "0x8004A818BFB912233c491871b3d84c89A494BD9e";

// ERC-721 Transfer event signature
const TRANSFER_EVENT_TOPIC = ethers.id("Transfer(address,address,uint256)");

async function main() {
  console.log(`Fetching transaction receipt: ${TX_HASH}`);
  
  const receipt = await ethers.provider.getTransactionReceipt(TX_HASH);
  
  if (!receipt) {
    console.error("Transaction not found");
    process.exit(1);
  }
  
  console.log(`\nTransaction confirmed in block ${receipt.blockNumber}`);
  console.log(`Status: ${receipt.status === 1 ? "✅ Success" : "❌ Failed"}`);
  
  // Find the Transfer event (ERC-721 mint: from = 0x0, to = owner, tokenId = agentId)
  const transferEvent = receipt.logs.find((log) => {
    return log.address.toLowerCase() === IDENTITY_REGISTRY_ADDRESS.toLowerCase() &&
           log.topics[0] === TRANSFER_EVENT_TOPIC;
  });
  
  if (!transferEvent) {
    console.error("No Transfer event found in transaction logs");
    process.exit(1);
  }
  
  // Parse the Transfer event
  // topics[0] = event signature
  // topics[1] = from (zero address for mint)
  // topics[2] = to (owner)
  // topics[3] = tokenId (agentId) - for ERC-721, this is indexed
  const from = transferEvent.topics[1];
  const to = ethers.getAddress("0x" + transferEvent.topics[2].slice(26));
  const agentId = BigInt(transferEvent.topics[3]);
  
  console.log(`\n✅ Rungent successfully registered!`);
  console.log(`  Agent ID: ${agentId}`);
  console.log(`  Owner: ${to}`);
  console.log(`  Registry: ${IDENTITY_REGISTRY_ADDRESS}`);
  console.log(`  Chain: Base Sepolia (84532)`);
  console.log(`\n  View on explorer: https://sepolia.basescan.org/token/${IDENTITY_REGISTRY_ADDRESS}?a=${agentId}`);
  
  // Global agent identifier per ERC-8004 spec
  const globalAgentId = `eip155:84532:${IDENTITY_REGISTRY_ADDRESS}:${agentId}`;
  console.log(`\n  Global Agent ID: ${globalAgentId}`);
}

main()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error(error);
    process.exit(1);
  });
