export type SupabaseRecoveryLocation = {
  pathname: string;
  search: string;
  hash: string;
};

export type SupabaseRecoveryTokens = {
  accessToken: string;
  type: string;
  error: string;
};

export function supabaseRecoveryRedirect(location: SupabaseRecoveryLocation): string | null;
export function readSupabaseRecoveryTokens(
  location: Pick<SupabaseRecoveryLocation, 'search' | 'hash'>,
): SupabaseRecoveryTokens;
