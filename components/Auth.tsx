import React, { useEffect, useRef, useState } from 'react';
import {
  Mail, Lock, ArrowRight,
  CheckCircle2, AlertCircle, Eye, EyeOff, KeyRound, RefreshCw, ArrowLeft
} from 'lucide-react';
import { authService } from '../services/authService';
import { getRememberDevice, setRememberDevice } from '../lib/supabase';
import { isNative, openExternalUrl } from '../lib/capacitor';

interface AuthProps {
  isDarkMode: boolean;
  onLogin: () => void;
  onRegister: () => void;
  isPasswordRecovery?: boolean;
  onPasswordRecoveryComplete?: () => void;
}

const isValidEmail = (value: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);

const isRateLimitError = (msg: string) =>
  /rate limit|over_request_rate_limit|over_email_send_rate_limit|too many/i.test(msg || '');

const isInvalidOtpError = (msg: string) =>
  /expired or is invalid|expired or invalid|invalid token|token has expired|otp/i.test(msg || '');

const formatAuthError = (err: any): string => {
  const raw = String(err?.message || err || '').trim();
  if (!raw) return 'An error occurred during authentication. Please try again.';
  if (/user not found|no user found/i.test(raw)) {
    return 'No account found with this email. Tap Register below to create one.';
  }
  if (/invalid login credentials/i.test(raw)) {
    return "Incorrect email or password. If you don't have an account yet, tap Register below.";
  }
  if (/email not confirmed/i.test(raw)) {
    return 'Please verify your email address before signing in.';
  }
  if (/user already registered|already been registered/i.test(raw)) {
    return 'An account with this email already exists. Tap Sign In instead.';
  }
  if (/password should be at least/i.test(raw)) {
    return 'Password must be at least 6 characters long.';
  }
  if (/same password|different from the old password/i.test(raw)) {
    return 'New password must be different from your current password.';
  }
  if (/weak password/i.test(raw)) {
    return 'Password is too weak. Please choose a stronger password.';
  }
  if (/unable to validate email|invalid email/i.test(raw)) {
    return 'Please enter a valid email address.';
  }
  if (/signup.*disabled|signups not allowed/i.test(raw)) {
    return 'New sign-ups are temporarily disabled. Please try again later.';
  }
  if (isRateLimitError(raw)) {
    return 'Too many requests. Please wait a minute before trying again.';
  }
  if (/failed to fetch|network|load failed/i.test(raw)) {
    return 'Could not connect. Check your internet connection and try again.';
  }
  return raw;
};

const extractOtpDigits = (raw: string): string => raw.replace(/\D/g, '').slice(0, 8);

const Auth: React.FC<AuthProps> = ({
  isDarkMode,
  onLogin,
  onRegister,
  isPasswordRecovery = false,
  onPasswordRecoveryComplete,
}) => {
  const [isLoginView, setIsLoginView] = useState(true);
  const [isLoading, setIsLoading] = useState(false);
  const [isGoogleLoading, setIsGoogleLoading] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [infoMessage, setInfoMessage] = useState<string | null>(null);

  // Form State
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [rememberMe, setRememberMe] = useState(() => getRememberDevice());

  // OTP Verification State
  const [isVerifyingOtp, setIsVerifyingOtp] = useState(false);
  const [otpCode, setOtpCode] = useState('');
  const [isResending, setIsResending] = useState(false);
  const [otpCooldown, setOtpCooldown] = useState(0);

  // Forgot Password State
  const [isForgotPassword, setIsForgotPassword] = useState(false);
  const [resetCooldown, setResetCooldown] = useState(0);

  // Track Google OAuth timeout & browser listener for clean unmount teardown
  const googleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const browserListenerRef = useRef<{ remove: () => Promise<void> | void } | null>(null);

  const cleanupGoogleWaiters = () => {
    if (googleTimerRef.current) {
      clearTimeout(googleTimerRef.current);
      googleTimerRef.current = null;
    }
    if (browserListenerRef.current) {
      const handle = browserListenerRef.current;
      browserListenerRef.current = null;
      void Promise.resolve(handle.remove()).catch(() => {});
    }
  };

  useEffect(() => {
    return () => {
      cleanupGoogleWaiters();
    };
  }, []);

  useEffect(() => {
    if (resetCooldown <= 0) return;
    const timer = setTimeout(() => setResetCooldown((s) => s - 1), 1000);
    return () => clearTimeout(timer);
  }, [resetCooldown]);

  useEffect(() => {
    if (otpCooldown <= 0) return;
    const timer = setTimeout(() => setOtpCooldown((s) => s - 1), 1000);
    return () => clearTimeout(timer);
  }, [otpCooldown]);

  const handleRememberToggle = (checked: boolean) => {
    setRememberMe(checked);
    setRememberDevice(checked);
  };

  const handleOpenLegal = (url: string) => (e: React.MouseEvent<HTMLAnchorElement>) => {
    if (!isNative) return;
    e.preventDefault();
    void openExternalUrl(url).catch(() => {});
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setInfoMessage(null);

    const cleanEmail = email.trim().toLowerCase();
    if (!cleanEmail || !isValidEmail(cleanEmail)) {
      setError('Please enter a valid email address.');
      return;
    }
    if (!password) {
      setError('Please enter your password.');
      return;
    }
    if (!isLoginView && password.length < 6) {
      setError('Password must be at least 6 characters long.');
      return;
    }

    setEmail(cleanEmail);
    setRememberDevice(rememberMe);
    setIsLoading(true);

    try {
      if (isLoginView) {
        const { error: signInError } = await authService.signIn(cleanEmail, password);
        if (signInError) {
          // If user hasn't confirmed email yet, guide them to OTP and check resend result
          if (signInError.message?.toLowerCase().includes('email not confirmed')) {
            setIsVerifyingOtp(true);
            setOtpCode('');
            if (otpCooldown > 0) {
              setInfoMessage("Your email hasn't been verified yet. Enter the latest code from your inbox.");
              return;
            }
            const { error: resendError } = await authService.resendOtp(cleanEmail, 'signup');
            if (resendError) {
              if (isRateLimitError(resendError.message)) {
                setError('Email limit reached. Use the newest verification code in your inbox, or wait a few minutes.');
              } else {
                setError(formatAuthError(resendError));
              }
            } else {
              setOtpCooldown(60);
              setInfoMessage(`Your email hasn't been verified yet. We sent a verification code to ${cleanEmail}.`);
            }
            return;
          }
          throw signInError;
        }
        onLogin();
      } else {
        // Name is collected during onboarding, so we pass an empty string here.
        const { data, error: signUpError } = await authService.signUp(cleanEmail, password, '');
        if (signUpError) throw signUpError;

        // If session is returned immediately (email confirmation disabled in Supabase), log in directly
        if (data?.session) {
          onRegister();
        } else {
          // Email confirmation is required — transition directly to OTP verification screen
          setIsVerifyingOtp(true);
          setOtpCode('');
          setOtpCooldown(60);
          setInfoMessage(`We sent a verification code to ${cleanEmail}.`);
        }
      }
    } catch (err: any) {
      console.error(err);
      setError(formatAuthError(err));
    } finally {
      setIsLoading(false);
    }
  };

  const handleVerifyOtp = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanEmail = email.trim().toLowerCase();
    const cleanCode = extractOtpDigits(otpCode);
    if (!cleanEmail || !isValidEmail(cleanEmail)) {
      setError('Please go back and enter a valid email address.');
      return;
    }
    if (cleanCode.length < 6) {
      setError('Please enter the full verification code from your email (6 digits).');
      return;
    }

    setError(null);
    setInfoMessage(null);
    setRememberDevice(rememberMe);
    setIsLoading(true);
    try {
      // Try verifying as signup token first
      let res = await authService.verifyOtp(cleanEmail, cleanCode, 'signup');
      // Only fall back to type 'email' if Supabase rejected the token type/value
      // (avoid wasting extra attempts on network, timeout, or rate-limit errors).
      if (res.error && isInvalidOtpError(res.error.message)) {
        res = await authService.verifyOtp(cleanEmail, cleanCode, 'email');
      }

      if (res.error) {
        // Email clients (e.g. Gmail) can pre-fetch the confirmation link and
        // confirm the account before the user types the code. If we still have
        // the password in memory, check if signing in succeeds directly.
        if (password) {
          const { error: pwError } = await authService.signIn(cleanEmail, password);
          if (!pwError) {
            if (isLoginView) onLogin();
            else onRegister();
            return;
          }
        }
        // Do NOT auto-resend here: silently resending invalidates the valid
        // code already sitting in the user's inbox and burns email rate limits.
        throw res.error;
      }

      if (isLoginView) {
        onLogin();
      } else {
        onRegister();
      }
    } catch (err: any) {
      console.error(err);
      const raw = String(err?.message || '');
      if (isInvalidOtpError(raw)) {
        setError('That code is invalid or has expired. Make sure you copied the full code from the latest email, or tap "Resend code".');
      } else {
        setError(formatAuthError(err));
      }
    } finally {
      setIsLoading(false);
    }
  };

  const handleResendOtp = async () => {
    const cleanEmail = email.trim().toLowerCase();
    if (!cleanEmail || !isValidEmail(cleanEmail)) {
      setError('Please enter a valid email address.');
      return;
    }
    if (otpCooldown > 0) return;

    setError(null);
    setInfoMessage(null);
    setIsResending(true);
    try {
      const { error: resendError } = await authService.resendOtp(cleanEmail, 'signup');
      if (resendError) throw resendError;
      setOtpCooldown(60);
      setOtpCode('');
      setInfoMessage('A new verification code has been sent. Use the newest email (older codes are now invalid).');
    } catch (err: any) {
      if (isRateLimitError(err?.message)) {
        setError('Email limit reached — Supabase throttles verification emails per hour. Use the newest code in your inbox, or try again in a few minutes.');
      } else {
        setError(formatAuthError(err));
      }
    } finally {
      setIsResending(false);
    }
  };

  const handleForgotPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanEmail = email.trim().toLowerCase();
    if (!cleanEmail || !isValidEmail(cleanEmail)) {
      setError('Please enter a valid email address.');
      return;
    }
    if (resetCooldown > 0) return;

    setEmail(cleanEmail);
    setError(null);
    setInfoMessage(null);
    setIsLoading(true);
    try {
      const { error: resetError } = await authService.resetPassword(cleanEmail);
      if (resetError) throw resetError;
      setResetCooldown(60);
      setInfoMessage(`Password reset link sent to ${cleanEmail}. Check your inbox.`);
    } catch (err: any) {
      console.error(err);
      if (isRateLimitError(err?.message)) {
        setError('Email limit reached — Supabase throttles auth emails per hour. Check your inbox (and spam folder), or try again in a few minutes.');
      } else {
        setError(formatAuthError(err));
      }
    } finally {
      setIsLoading(false);
    }
  };

  const handleUpdateRecoveredPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setInfoMessage(null);
    if (newPassword.length < 6) {
      setError('New password must be at least 6 characters long.');
      return;
    }
    if (newPassword !== confirmPassword) {
      setError('Passwords do not match.');
      return;
    }
    setIsLoading(true);
    try {
      const { error: updateError } = await authService.updatePassword(newPassword);
      if (updateError) throw updateError;
      setNewPassword('');
      setConfirmPassword('');
      setInfoMessage('Password updated successfully.');
      onPasswordRecoveryComplete?.();
    } catch (err: any) {
      console.error(err);
      setError(formatAuthError(err));
    } finally {
      setIsLoading(false);
    }
  };

  const handleGoogleSignIn = async () => {
    setError(null);
    setInfoMessage(null);
    setRememberDevice(rememberMe);
    setIsGoogleLoading(true);
    cleanupGoogleWaiters();

    googleTimerRef.current = setTimeout(() => {
      cleanupGoogleWaiters();
      setIsGoogleLoading(false);
    }, 45000);

    try {
      if (isNative) {
        try {
          const { Browser } = await import('@capacitor/browser');
          const handle = await Browser.addListener('browserFinished', () => {
            cleanupGoogleWaiters();
            setIsGoogleLoading(false);
          });
          browserListenerRef.current = handle;
        } catch {
          /* ignore */
        }

        const { error: googleError } = await authService.signInWithGoogleNative();
        if (googleError) {
          cleanupGoogleWaiters();
          throw googleError;
        }
      } else {
        const { error: googleError } = await authService.signInWithGoogle(
          `${window.location.origin}/auth/callback`
        );
        if (googleError) {
          cleanupGoogleWaiters();
          throw googleError;
        }
      }
    } catch (err: any) {
      cleanupGoogleWaiters();
      console.error(err);
      setError(formatAuthError(err));
      setIsGoogleLoading(false);
    }
  };

  const toggleView = () => {
    setIsLoginView(!isLoginView);
    setIsVerifyingOtp(false);
    setIsForgotPassword(false);
    setError(null);
    setInfoMessage(null);
    setPassword('');
    setOtpCode('');
  };

  const bgColor = isDarkMode ? 'bg-[#000000]' : 'bg-slate-50';
  const cardBg = isDarkMode ? 'bg-[#000000]' : 'bg-white';
  const textColor = isDarkMode ? 'text-white' : 'text-slate-900';
  const borderColor = isDarkMode ? 'border-zinc-800' : 'border-slate-200';
  const inputBg = isDarkMode ? 'bg-[#000000]' : 'bg-slate-50';

  return (
    <div className={`flex min-h-dvh w-full ${bgColor} ${textColor} transition-colors duration-500`}>

      {/* Left Panel - Visuals */}
      <div className="hidden lg:flex w-1/2 relative overflow-hidden bg-black items-center justify-center">
        {/* Abstract Background */}
        <div className="absolute inset-0 bg-black z-0" />
        <div className="absolute top-[-20%] right-[-10%] w-[600px] h-[600px] bg-indigo-600/20 rounded-full blur-[120px] animate-pulse" />
        <div className="absolute bottom-[-10%] left-[-10%] w-[500px] h-[500px] bg-[#FF4F01]/10 rounded-full blur-[100px]" />

        {/* Content */}
        <div className="relative z-10 w-full max-w-[320px] px-8 lg:px-0">
          <h1 className="max-w-[200px] text-[40px] lg:text-[44px] font-black tracking-tight text-white mb-5 leading-[0.98]">
            Master your
            <br />
            <span className="text-transparent bg-clip-text bg-gradient-to-r from-indigo-400 to-purple-400">trading psychology.</span>
          </h1>
          <p className="max-w-[280px] text-zinc-400 text-[12px] leading-[1.6] mb-7">
            JFX-JOURNAL is the professional tool for traders who treat the markets like a business. Track, analyze, and optimize your edge with AI-driven insights.
          </p>
        </div>
      </div>

      {/* Right Panel - Form */}
      <div className="w-full lg:w-1/2 flex items-center justify-center p-4 sm:p-7 lg:px-8 lg:py-12 relative overflow-y-auto">
        <div className="w-full max-w-[390px] animate-in fade-in slide-in-from-bottom-8 duration-700 py-8">

          <div className="text-center mb-8 sm:mb-10">
            <h2 className="text-[24px] sm:text-[28px] leading-[1.05] font-black tracking-tight mb-3">
              {isPasswordRecovery
                ? 'Set New Password'
                : isVerifyingOtp
                  ? 'Enter Verification Code'
                  : isForgotPassword
                    ? 'Reset Password'
                    : isLoginView
                      ? 'Welcome Back'
                      : 'Create Account'}
            </h2>
            <p className="text-[12px] sm:text-[13px] text-zinc-500 px-0 sm:px-2">
              {isPasswordRecovery
                ? 'Choose a new password for your account.'
                : isVerifyingOtp
                  ? `Enter the confirmation code sent to ${email}`
                  : isForgotPassword
                    ? 'Enter your email and we\'ll send you a reset link.'
                    : isLoginView
                      ? 'Access your institutional-grade trading workspace.'
                      : 'Join the elite traders mastering their psychology.'}
            </p>
          </div>

          {error && (
            <div role="alert" className="mb-4 p-4 rounded-2xl bg-rose-500/10 border border-rose-500/20 flex items-center gap-3 text-rose-500 text-sm font-bold animate-in fade-in zoom-in-95">
              <AlertCircle size={18} className="shrink-0" />
              <span>{error}</span>
            </div>
          )}

          {infoMessage && (
            <div role="status" className="mb-4 p-4 rounded-2xl bg-indigo-500/10 border border-indigo-500/20 flex items-center gap-3 text-indigo-400 text-xs font-semibold animate-in fade-in zoom-in-95">
              <CheckCircle2 size={18} className="shrink-0 text-indigo-400" />
              <span>{infoMessage}</span>
            </div>
          )}

          {!isPasswordRecovery && !isVerifyingOtp && !isForgotPassword && (
            <>
              <div className="space-y-4 mb-6">
                <button
                  type="button"
                  onClick={handleGoogleSignIn}
                  disabled={isGoogleLoading || isLoading}
                  className={`w-full flex items-center justify-center gap-3 py-3 rounded-2xl border-2 font-black text-[13px] transition-all hover:scale-[1.01] active:scale-[0.99] disabled:opacity-70 disabled:cursor-wait ${
                    isDarkMode
                      ? 'bg-[#000000] border-white/10 hover:bg-[#050505] text-white'
                      : 'bg-white border-slate-100 hover:bg-slate-50 text-slate-900 shadow-sm'
                  }`}
                >
                  {isGoogleLoading ? (
                    <div className="w-[18px] h-[18px] border-2 border-zinc-500/30 border-t-zinc-400 rounded-full animate-spin" />
                  ) : (
                    <svg viewBox="0 0 24 24" aria-hidden="true" className="w-[18px] h-[18px] shrink-0" fill="none">
                      <path d="M21.35 11.1H12v2.95h5.35c-.23 1.22-.94 2.25-2 2.94v2.44h3.24c1.9-1.75 2.99-4.34 2.99-7.43 0-.72-.07-1.41-.23-1.98Z" fill="#4285F4" />
                      <path d="M12 22c2.7 0 4.97-.9 6.63-2.57l-3.24-2.44c-.9.6-2.06.96-3.39.96-2.6 0-4.81-1.75-5.6-4.1H2.99v2.56A10 10 0 0 0 12 22Z" fill="#34A853" />
                      <path d="M6.4 13.85A6 6 0 0 1 6.4 10.15V7.59H2.99a10 10 0 0 0 0 8.82l3.41-2.56Z" fill="#FBBC05" />
                      <path d="M12 5.96c1.47 0 2.79.51 3.84 1.5l2.88-2.88C16.96 2.78 14.7 1.75 12 1.75A10 10 0 0 0 2.99 7.59l3.41 2.56C7.19 7.71 9.4 5.96 12 5.96Z" fill="#EA4335" />
                    </svg>
                  )}
                  <span>{isGoogleLoading ? 'Connecting to Google…' : 'Continue with Google'}</span>
                </button>
              </div>

              <div className="relative mb-6">
                <div className="absolute inset-0 flex items-center">
                  <div className={`w-full border-t ${borderColor}`}></div>
                </div>
                <div className="relative flex justify-center text-[10px] font-black uppercase tracking-widest">
                  <span className={`${cardBg} px-3 text-zinc-500`}>or with email</span>
                </div>
              </div>
            </>
          )}

          {isPasswordRecovery ? (
            /* Password Recovery Form */
            <form onSubmit={handleUpdateRecoveredPassword} className="space-y-5 px-0 sm:px-1">
              <div className="group">
                <label htmlFor="auth-new-password" className="text-[10px] font-black uppercase tracking-[0.2em] text-zinc-500 mb-2.5 block ml-1">
                  New Password
                </label>
                <div className="relative">
                  <Lock className="absolute left-4 top-1/2 -translate-y-1/2 text-zinc-400" size={18} />
                  <input
                    id="auth-new-password"
                    type={showPassword ? 'text' : 'password'}
                    autoComplete="new-password"
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    placeholder="At least 6 characters"
                    className={`w-full ${inputBg} border-2 ${borderColor} rounded-2xl py-2 pl-12 pr-12 font-bold text-[13px] outline-none focus:border-indigo-500 transition-all placeholder:opacity-30`}
                    autoFocus
                  />
                  <button
                    type="button"
                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                    onClick={() => setShowPassword(!showPassword)}
                    className="absolute right-4 top-1/2 -translate-y-1/2 text-zinc-500 hover:text-zinc-300 transition-colors p-1"
                  >
                    {showPassword ? <EyeOff size={18} /> : <Eye size={18} />}
                  </button>
                </div>
              </div>

              <div className="group">
                <label htmlFor="auth-confirm-password" className="text-[10px] font-black uppercase tracking-[0.2em] text-zinc-500 mb-2.5 block ml-1">
                  Confirm New Password
                </label>
                <div className="relative">
                  <Lock className="absolute left-4 top-1/2 -translate-y-1/2 text-zinc-400" size={18} />
                  <input
                    id="auth-confirm-password"
                    type={showPassword ? 'text' : 'password'}
                    autoComplete="new-password"
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    placeholder="Re-enter password"
                    className={`w-full ${inputBg} border-2 ${borderColor} rounded-2xl py-2 pl-12 pr-4 font-bold text-[13px] outline-none focus:border-indigo-500 transition-all placeholder:opacity-30`}
                  />
                </div>
              </div>

              <button
                type="submit"
                disabled={isLoading}
                className="w-full py-3 bg-[#FF4F01] hover:bg-[#E64601] text-white rounded-2xl font-black text-[13px] shadow-xl shadow-[#FF4F01]/20 transition-all hover:scale-[1.02] active:scale-[0.98] disabled:opacity-70 disabled:cursor-not-allowed flex items-center justify-center gap-2 mt-4"
              >
                {isLoading ? (
                  <div className="w-5 h-5 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                ) : (
                  <>
                    UPDATE PASSWORD <ArrowRight size={18} />
                  </>
                )}
              </button>
            </form>
          ) : isVerifyingOtp ? (
            /* OTP Verification Form */
            <form onSubmit={handleVerifyOtp} className="space-y-5 px-0 sm:px-1">
              <div className="group">
                <label htmlFor="auth-otp-code" className="text-[10px] font-black uppercase tracking-[0.2em] text-zinc-500 mb-2.5 block ml-1">
                  Verification Code
                </label>
                <div className="relative">
                  <KeyRound className="absolute left-4 top-1/2 -translate-y-1/2 text-zinc-400" size={18} />
                  <input
                    id="auth-otp-code"
                    type="text"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    value={otpCode}
                    onChange={(e) => setOtpCode(extractOtpDigits(e.target.value))}
                    onPaste={(e) => {
                      const pasted = e.clipboardData?.getData('text') ?? '';
                      if (pasted) {
                        e.preventDefault();
                        setOtpCode(extractOtpDigits(pasted));
                      }
                    }}
                    placeholder="123456"
                    className={`w-full ${inputBg} border-2 ${borderColor} rounded-2xl py-2 pl-12 pr-12 font-black tracking-[0.3em] text-[18px] text-center indent-[0.3em] outline-none focus:border-indigo-500 transition-all placeholder:tracking-normal placeholder:indent-[0px] placeholder:font-normal placeholder:opacity-30`}
                    autoFocus
                  />
                </div>
              </div>

              <button
                type="submit"
                disabled={isLoading || otpCode.length < 6}
                className="w-full py-3 bg-[#FF4F01] hover:bg-[#E64601] text-white rounded-2xl font-black text-[13px] shadow-xl shadow-[#FF4F01]/20 transition-all hover:scale-[1.02] active:scale-[0.98] disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-2 mt-4"
              >
                {isLoading ? (
                  <div className="w-5 h-5 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                ) : (
                  <>
                    VERIFY & CONTINUE <ArrowRight size={18} />
                  </>
                )}
              </button>

              <div className="flex items-center justify-between pt-2">
                <button
                  type="button"
                  onClick={() => {
                    setIsVerifyingOtp(false);
                    setError(null);
                    setInfoMessage(null);
                  }}
                  className="flex items-center gap-1 text-[11px] font-bold text-zinc-500 hover:text-zinc-300 transition-colors"
                >
                  <ArrowLeft size={14} /> Back
                </button>

                <button
                  type="button"
                  onClick={handleResendOtp}
                  disabled={isResending || otpCooldown > 0}
                  className="flex items-center gap-1 text-[11px] font-bold text-indigo-400 hover:text-indigo-300 disabled:opacity-50 transition-colors"
                >
                  <RefreshCw size={12} className={isResending ? 'animate-spin' : ''} />
                  {isResending ? 'Sending...' : otpCooldown > 0 ? `Resend in ${otpCooldown}s` : 'Resend code'}
                </button>
              </div>
            </form>
          ) : isForgotPassword ? (
            /* Forgot Password Form */
            <form onSubmit={handleForgotPassword} className="space-y-5 px-0 sm:px-1">
              <div className="group">
                <label htmlFor="auth-reset-email" className="text-[10px] font-black uppercase tracking-[0.2em] text-zinc-500 mb-2.5 block ml-1">Email Address</label>
                <div className="relative">
                  <Mail className="absolute left-4 top-1/2 -translate-y-1/2 text-zinc-400" size={18} />
                  <input
                    id="auth-reset-email"
                    type="email"
                    autoComplete="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="name@example.com"
                    className={`w-full ${inputBg} border-2 ${borderColor} rounded-2xl py-2 pl-12 pr-4 font-bold text-[13px] outline-none focus:border-indigo-500 transition-all placeholder:opacity-30`}
                    autoFocus
                  />
                </div>
              </div>

              <button
                type="submit"
                disabled={isLoading || resetCooldown > 0}
                className="w-full py-3 bg-[#FF4F01] hover:bg-[#E64601] text-white rounded-2xl font-black text-[13px] shadow-xl shadow-[#FF4F01]/20 transition-all hover:scale-[1.02] active:scale-[0.98] disabled:opacity-70 disabled:cursor-not-allowed flex items-center justify-center gap-2 mt-4"
              >
                {isLoading ? (
                  <div className="w-5 h-5 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                ) : resetCooldown > 0 ? (
                  `RETRY IN ${resetCooldown}s`
                ) : (
                  <>
                    SEND RESET LINK <ArrowRight size={18} />
                  </>
                )}
              </button>

              <div className="pt-2">
                <button
                  type="button"
                  onClick={() => {
                    setIsForgotPassword(false);
                    setError(null);
                    setInfoMessage(null);
                  }}
                  className="flex items-center gap-1 text-[11px] font-bold text-zinc-500 hover:text-zinc-300 transition-colors"
                >
                  <ArrowLeft size={14} /> Back to Sign In
                </button>
              </div>
            </form>
          ) : (
            /* Standard Email/Password Form */
            <form onSubmit={handleSubmit} className="space-y-5 px-0 sm:px-1">
              <div className="group">
                <label htmlFor="auth-email" className="text-[10px] font-black uppercase tracking-[0.2em] text-zinc-500 mb-2.5 block ml-1">Email Address</label>
                <div className="relative">
                  <Mail className="absolute left-4 top-1/2 -translate-y-1/2 text-zinc-400" size={18} />
                  <input
                    id="auth-email"
                    type="email"
                    autoComplete="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="name@example.com"
                    className={`w-full ${inputBg} border-2 ${borderColor} rounded-2xl py-2 pl-12 pr-4 font-bold text-[13px] outline-none focus:border-indigo-500 transition-all placeholder:opacity-30`}
                  />
                </div>
              </div>

              <div className="group">
                <div className="flex items-center justify-between mb-2.5">
                  <label htmlFor="auth-password" className="text-[10px] font-black uppercase tracking-[0.2em] text-zinc-500 ml-1">Password</label>
                  {isLoginView && (
                    <button
                      type="button"
                      onClick={() => {
                        setIsForgotPassword(true);
                        setError(null);
                        setInfoMessage(null);
                      }}
                      className="text-[10px] font-black uppercase tracking-widest text-indigo-500 hover:text-indigo-400"
                    >
                      Forgot?
                    </button>
                  )}
                </div>
                <div className="relative">
                  <Lock className="absolute left-4 top-1/2 -translate-y-1/2 text-zinc-400" size={18} />
                  <input
                    id="auth-password"
                    type={showPassword ? 'text' : 'password'}
                    autoComplete={isLoginView ? 'current-password' : 'new-password'}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="••••••••••••"
                    className={`w-full ${inputBg} border-2 ${borderColor} rounded-2xl py-2 pl-12 pr-12 font-bold text-[13px] outline-none focus:border-indigo-500 transition-all placeholder:opacity-30`}
                  />
                  <button
                    type="button"
                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                    onClick={() => setShowPassword(!showPassword)}
                    className="absolute right-4 top-1/2 -translate-y-1/2 text-zinc-500 hover:text-zinc-300 transition-colors p-1"
                  >
                    {showPassword ? <EyeOff size={18} /> : <Eye size={18} />}
                  </button>
                </div>
              </div>

              <div className="flex items-center justify-between px-1 pt-1">
                <label className="flex items-center gap-3 cursor-pointer group">
                  <div className="relative flex items-center">
                    <input
                      type="checkbox"
                      checked={rememberMe}
                      onChange={(e) => handleRememberToggle(e.target.checked)}
                      className="sr-only"
                    />
                    <div className={`w-6 h-6 rounded-lg border-2 transition-all flex items-center justify-center ${rememberMe ? 'bg-indigo-500 border-indigo-500' : borderColor + ' bg-transparent'}`}>
                      {rememberMe && <CheckCircle2 size={14} className="text-white" />}
                    </div>
                  </div>
                  <span className="text-[11px] font-black uppercase tracking-wider text-zinc-500 group-hover:text-zinc-400 transition-colors">Remember device</span>
                </label>
              </div>

              <button
                type="submit"
                disabled={isLoading}
                className="w-full py-3 bg-[#FF4F01] hover:bg-[#E64601] text-white rounded-2xl font-black text-[13px] shadow-xl shadow-[#FF4F01]/20 transition-all hover:scale-[1.02] active:scale-[0.98] disabled:opacity-70 disabled:cursor-not-allowed flex items-center justify-center gap-2 mt-4"
              >
                {isLoading ? (
                  <div className="w-5 h-5 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                ) : (
                  <>
                    {isLoginView ? 'SIGN IN' : 'CREATE ACCOUNT'} <ArrowRight size={18} />
                  </>
                )}
              </button>
            </form>
          )}

          <p className="mt-6 text-center text-[11px] leading-relaxed text-zinc-500 px-2">
            By continuing you agree to our{' '}
            <a
              href="https://jfx8.vercel.app/terms"
              target="_blank"
              rel="noopener noreferrer"
              onClick={handleOpenLegal('https://jfx8.vercel.app/terms')}
              className="font-bold text-zinc-400 hover:text-zinc-200 underline underline-offset-2"
            >
              Terms of Service
            </a>
            {' '}and{' '}
            <a
              href="https://jfx8.vercel.app/privacy"
              target="_blank"
              rel="noopener noreferrer"
              onClick={handleOpenLegal('https://jfx8.vercel.app/privacy')}
              className="font-bold text-zinc-400 hover:text-zinc-200 underline underline-offset-2"
            >
              Privacy Policy
            </a>.
          </p>

          {!isPasswordRecovery && (
            <p className="mt-10 text-center text-xs font-bold text-zinc-500">
              {isLoginView ? "Don't have an account? " : 'Already have an account? '}
              <button
                type="button"
                onClick={toggleView}
                className="font-black text-[#FF4F01] hover:underline uppercase tracking-widest ml-1"
              >
                {isLoginView ? 'Register' : 'Sign in'}
              </button>
            </p>
          )}

          <div className="mt-12 flex items-center justify-center gap-3 text-[10px] font-black uppercase tracking-[0.2em] text-zinc-500 opacity-40">
            <CheckCircle2 size={14} />
            <span>Encrypted & Secure</span>
          </div>

        </div>
      </div>
    </div>
  );
};

export default Auth;
