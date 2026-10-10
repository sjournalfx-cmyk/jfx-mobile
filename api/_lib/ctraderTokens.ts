/**
 * Server-side persistence for rotated cTrader tokens.
 *
 * cTrader rotates the refresh token on every mint, so a PATCH-only write
 * silently drops the new token when the row does not exist yet. Always
 * upsert first, then PATCH for older PostgREST configs. A failed write must
 * throw: accepting it would invalidate the previous single-use token.
 */
export async function persistRotatedCtraderToken(args: {
  supabaseUrl: string;
  serviceKey: string;
  userId: string;
  newRefreshToken: string;
  newAccessToken?: string;
  accessTokenExpiresAt?: string;
}): Promise<void> {
  const {
    supabaseUrl, serviceKey, userId, newRefreshToken,
    newAccessToken, accessTokenExpiresAt,
  } = args;
  if (!supabaseUrl || !serviceKey || !userId || !newRefreshToken) {
    throw new Error('Cannot persist cTrader token: database configuration or token is missing.');
  }
  const base = supabaseUrl.replace(/\/$/, '');
  const headers = {
    'Content-Type': 'application/json',
    apikey: serviceKey,
    Authorization: `Bearer ${serviceKey}`,
  };
  const body = JSON.stringify({
    user_id: userId,
    refresh_token: newRefreshToken,
    ...(newAccessToken ? { access_token: newAccessToken } : {}),
    ...(accessTokenExpiresAt ? { access_token_expires_at: accessTokenExpiresAt } : {}),
    updated_at: new Date().toISOString(),
  });
  // 1. Upsert (creates the row when missing — the PATCH-only bug fix).
  const upsertResponse = await fetch(`${base}/rest/v1/user_ctrader_tokens`, {
    method: 'POST',
    headers: { ...headers, Prefer: 'resolution=merge-duplicates' },
    body,
  });
  if (!upsertResponse.ok) {
    // 2. PATCH as well for existing rows on strict configs.
    const patchResponse = await fetch(`${base}/rest/v1/user_ctrader_tokens?user_id=eq.${userId}`, {
      method: 'PATCH',
      headers,
      body: JSON.stringify({
        refresh_token: newRefreshToken,
        ...(newAccessToken ? { access_token: newAccessToken } : {}),
        ...(accessTokenExpiresAt ? { access_token_expires_at: accessTokenExpiresAt } : {}),
        updated_at: new Date().toISOString(),
      }),
    });
    if (!patchResponse.ok) {
      throw new Error(`Failed to persist rotated cTrader token (HTTP ${patchResponse.status}).`);
    }
  }
}
