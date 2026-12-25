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
  // Defensive trim: a stray whitespace in the stored env value (seen in
  // production: trailing space in SUPABASE_URL) otherwise builds an invalid
  // fetch URL like "https://xxx.supabase.co /rest/..." and every persist
  // throws.
  const base = supabaseUrl.trim().replace(/\/$/, '');
  const key = serviceKey.trim();
  const headers = {
    'Content-Type': 'application/json',
    apikey: key,
    Authorization: `Bearer ${key}`,
  };
  const body = JSON.stringify({
    user_id: userId,
    refresh_token: newRefreshToken,
    ...(newAccessToken ? { access_token: newAccessToken } : {}),
    ...(accessTokenExpiresAt ? { access_token_expires_at: accessTokenExpiresAt } : {}),
    updated_at: new Date().toISOString(),
  });
  // 1. Upsert (creates the row when missing — the PATCH-only bug fix).
  let upsertStatus = 0;
  let upsertDetail = '';
  let upsertFailed = false;
  try {
    const upsertResponse = await fetch(`${base}/rest/v1/user_ctrader_tokens`, {
      method: 'POST',
      headers: { ...headers, Prefer: 'resolution=merge-duplicates' },
      body,
    });
    upsertStatus = upsertResponse.status;
    if (!upsertResponse.ok) {
      upsertFailed = true;
      try { upsertDetail = (await upsertResponse.text()).slice(0, 300); } catch { /* ignore */ }
    } else {
      return;
    }
  } catch (err) {
    upsertFailed = true;
    upsertDetail = err instanceof Error ? err.message.slice(0, 300) : 'network error';
  }
  if (upsertFailed) {
    // 2. PATCH as well for existing rows on strict configs.
    try {
      const patchResponse = await fetch(`${base}/rest/v1/user_ctrader_tokens?user_id=eq.${encodeURIComponent(userId)}`, {
        method: 'PATCH',
        headers: { ...headers, Prefer: 'return=representation' },
        body: JSON.stringify({
          refresh_token: newRefreshToken,
          ...(newAccessToken ? { access_token: newAccessToken } : {}),
          ...(accessTokenExpiresAt ? { access_token_expires_at: accessTokenExpiresAt } : {}),
          updated_at: new Date().toISOString(),
        }),
      });
      if (!patchResponse.ok) {
        let patchDetail = '';
        try { patchDetail = (await patchResponse.text()).slice(0, 300); } catch { /* ignore */ }
        throw new Error(
          `Failed to persist rotated cTrader token (upsert HTTP ${upsertStatus}${upsertDetail ? `: ${upsertDetail}` : ''}; patch HTTP ${patchResponse.status}${patchDetail ? `: ${patchDetail}` : ''}).`,
        );
      }
      const updatedRows = await patchResponse.json().catch(() => []);
      if (!Array.isArray(updatedRows) || updatedRows.length === 0) {
        throw new Error(
          `Failed to persist rotated cTrader token (upsert HTTP ${upsertStatus}${upsertDetail ? `: ${upsertDetail}` : ''}; patch HTTP ${patchResponse.status} matched 0 rows).`,
        );
      }
    } catch (err) {
      if (err instanceof Error && err.message.startsWith('Failed to persist rotated cTrader token')) throw err;
      throw new Error(
        `Failed to persist rotated cTrader token (upsert HTTP ${upsertStatus}${upsertDetail ? `: ${upsertDetail}` : ''}; patch transport error: ${err instanceof Error ? err.message.slice(0, 200) : 'unknown'}).`,
      );
    }
  }
}
