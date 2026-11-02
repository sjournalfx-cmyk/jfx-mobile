import type { VercelRequest, VercelResponse } from '@vercel/node';

/**
 * /api/ctrader/callback
 *
 * cTrader ID redirects back to this URL after the user authorises.
 * - Web flow: forward the ?code= to the SPA root so the React app
 *   (App.tsx) can intercept it and call /api/ctrader/exchange.
 * - Native-app flow (authorize URL carried a random state prefixed with
 *   jfx-native:): bounce the code straight back into the installed app via
 *   deep link so the Capacitor WebView (which has no local /api backend)
 *   can exchange it against the hosted API. The random suffix remains the
 *   CSRF value verified by the app.
 */
const NATIVE_STATE_PREFIX = 'jfx-native:';
const NATIVE_DEEP_LINK = 'site.jfxjournal.app://ctrader';

export default function handler(req: VercelRequest, res: VercelResponse) {
  const code = req.query.code as string | undefined;
  const state = req.query.state as string | undefined;
  const error = (req.query.error || req.query.errorCode) as string | undefined;
  const errorDescription = (req.query.error_description || req.query.errorMessage) as string | undefined;

  const isNativeState = state === 'jfx-native' || state?.startsWith('jfx-native');

  if (isNativeState) {
    if (code) {
      res.setHeader('Location', `${NATIVE_DEEP_LINK}?code=${encodeURIComponent(code)}&state=${encodeURIComponent(state)}`);
    } else {
      const err = error || 'cancelled';
      const desc = errorDescription || 'Authorization was cancelled or denied on cTrader.';
      res.setHeader('Location', `${NATIVE_DEEP_LINK}?error=${encodeURIComponent(err)}&error_description=${encodeURIComponent(desc)}&state=${encodeURIComponent(state || '')}`);
    }
    res.status(302).end();
    return;
  }

  let target = '/';
  if (code) {
    target = `/?code=${encodeURIComponent(code)}${state ? `&state=${encodeURIComponent(state)}` : ''}`;
  } else if (error) {
    const desc = errorDescription || 'Authorization was cancelled or denied on cTrader.';
    target = `/?error=${encodeURIComponent(error)}&error_description=${encodeURIComponent(desc)}${state ? `&state=${encodeURIComponent(state)}` : ''}`;
  }

  res.setHeader('Location', target);
  res.status(302).end();
}
