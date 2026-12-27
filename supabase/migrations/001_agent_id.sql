-- Step 1b: Link every decision to the agent_id and skill versions
-- This enables the improvement loop and on-chain verification

ALTER TABLE decision_log 
  ADD COLUMN IF NOT EXISTS agent_id TEXT,
  ADD COLUMN IF NOT EXISTS skill_versions JSONB;

-- Backfill existing rows with the canonical Rungent agent_id
-- (existing decisions were made by this agent, just not tagged)
UPDATE decision_log 
SET 
  agent_id = 'eip155:84532:0x8004A818BFB912233c491871b3d84c89A494BD9e:11037',
  skill_versions = '{"street-navigation":"1.0.0","terrain":"1.0.0","evasion":"1.0.0","locomotion":"1.0.0"}'::jsonb
WHERE agent_id IS NULL;

-- Add index for agent-scoped queries
CREATE INDEX IF NOT EXISTS decision_log_agent_idx ON decision_log (agent_id, created_at desc);

-- Add result_hash column to demo_session for session-end commitment
ALTER TABLE demo_session 
  ADD COLUMN IF NOT EXISTS result_hash TEXT;
