import { createClient } from "@supabase/supabase-js";
import { RUNGENT_AGENT_ID, RUNGENT_SKILL_VERSIONS } from "@rundown/shared";
import { createHash } from "node:crypto";

const supabase = createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!);

/**
 * Compute and store the session result hash.
 * Called at the end of every session to create a verifiable record.
 */
export async function finalizeSession(sessionId: string): Promise<string | null> {
  // Fetch session details
  const { data: session } = await supabase
    .from("demo_session")
    .select("started_at, state, end_reason")
    .eq("id", sessionId)
    .maybeSingle();

  if (!session) {
    console.error(`[finalize] Session ${sessionId} not found`);
    return null;
  }

  // Fetch all decisions for this session
  const { data: decisions } = await supabase
    .from("decision_log")
    .select("inputs, intent, outcome, created_at")
    .eq("session_id", sessionId)
    .order("created_at", { ascending: true });

  // Build the summary for hashing
  const summary = {
    sessionId,
    agentId: RUNGENT_AGENT_ID,
    skillVersions: RUNGENT_SKILL_VERSIONS,
    startedAt: session.started_at,
    endedAt: new Date().toISOString(),
    endReason: session.end_reason,
    decisionCount: decisions?.length ?? 0,
    decisions: (decisions ?? []).map((d) => ({
      intent: d.intent,
      outcome: d.outcome,
      createdAt: d.created_at,
    })),
  };

  // Compute SHA-256 hash
  const payload = JSON.stringify(summary, Object.keys(summary).sort());
  const resultHash = createHash("sha256").update(payload).digest("hex");

  // Store the hash
  const { error } = await supabase
    .from("demo_session")
    .update({ result_hash: resultHash })
    .eq("id", sessionId);

  if (error) {
    console.error(`[finalize] Failed to store result_hash for ${sessionId}:`, error.message);
    return null;
  }

  console.log(`[finalize] Session ${sessionId} result_hash: ${resultHash.slice(0, 16)}... (${decisions?.length ?? 0} decisions)`);
  return resultHash;
}
