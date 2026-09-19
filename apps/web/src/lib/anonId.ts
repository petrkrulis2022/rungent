const STORAGE_KEY = "rundown.scenarioUserId";

/**
 * The scenario system is zero-config: no wallet connect, no deployer/hunter
 * pairing. A persisted anonymous id is enough to tell one player's sessions
 * apart from another's without any account step.
 */
export function getOrCreateAnonId(): string {
  const existing = localStorage.getItem(STORAGE_KEY);
  if (existing) return existing;
  const id = crypto.randomUUID();
  localStorage.setItem(STORAGE_KEY, id);
  return id;
}
