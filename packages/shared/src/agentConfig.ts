/**
 * Canonical Rungent agent identity and skill versions.
 * Step 1b: Every decision log entry records these for the improvement loop.
 */

/** The global ERC-8004 agent identifier */
export const RUNGENT_AGENT_ID = "eip155:84532:0x8004A818BFB912233c491871b3d84c89A494BD9e:11037";

/** The numeric agent ID on the registry */
export const RUNGENT_AGENT_ID_NUMERIC = 11037;

/** The registry contract address */
export const RUNGENT_REGISTRY_ADDRESS = "0x8004A818BFB912233c491871b3d84c89A494BD9e";

/** Base Sepolia chain ID */
export const RUNGENT_CHAIN_ID = 84532;

/** Current skill versions - update when skills are promoted */
export const RUNGENT_SKILL_VERSIONS: Record<string, string> = {
  "street-navigation": "1.0.0",
  "terrain": "1.0.0",
  "evasion": "1.0.0",
  "locomotion": "1.0.0",
};

/** The model backing the decision brain */
export const RUNGENT_MODEL = "claude-opus-5-5-20250929";

/** Explorer URL for the agent NFT */
export const RUNGENT_EXPLORER_URL = "https://sepolia.basescan.org/token/0x8004A818BFB912233c491871b3d84c89A494BD9e?a=11037";
