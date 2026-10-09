// All values are EXPO_PUBLIC_* so they're inlined at build time and never
// committed. The Supabase anon key is public by design (RLS gates it), but it
// still doesn't belong in a repo that gets submitted publicly.

export const SCENARIO_API_URL = process.env.EXPO_PUBLIC_SCENARIO_API_URL ?? "";
export const SUPABASE_URL = process.env.EXPO_PUBLIC_SUPABASE_URL ?? "";
export const SUPABASE_ANON_KEY = process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY ?? "";

export function missingConfig(): string[] {
  const missing: string[] = [];
  if (!SCENARIO_API_URL) missing.push("EXPO_PUBLIC_SCENARIO_API_URL");
  if (!SUPABASE_URL) missing.push("EXPO_PUBLIC_SUPABASE_URL");
  if (!SUPABASE_ANON_KEY) missing.push("EXPO_PUBLIC_SUPABASE_ANON_KEY");
  return missing;
}
