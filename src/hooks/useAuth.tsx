import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import type { AuthError, Session, User } from '@supabase/supabase-js';
import { emitDataChanged, isSupabaseConfigured, supabase } from '../lib/supabase';

const AUTO_OWNER_STORAGE_KEY = 'kasflow_auto_owner';
const MANUAL_LOGOUT_STORAGE_KEY = 'kasflow_manual_logout';
const ownerEmail = import.meta.env?.VITE_OWNER_EMAIL?.trim() ?? '';
const ownerPassword = import.meta.env?.VITE_OWNER_PASSWORD ?? '';
const hasOwnerCredentials = Boolean(ownerEmail && ownerPassword);

interface StoredCreds {
  email: string;
  password: string;
}

interface SilentAuthOutcome {
  session: Session | null;
  error: string | null;
  confirmEmailRequired: boolean;
}

interface LinkEmailResult {
  error: string | null;
  needsConfirmation: boolean;
}

interface AuthContextValue {
  user: User | null;
  session: Session | null;
  loading: boolean;
  autoLoginError: string | null;
  confirmEmailRequired: boolean;
  hasOwnerCredentials: boolean;
  isTempLocalAccount: boolean;
  signIn: (email: string, password: string) => Promise<AuthError | null>;
  createFreshLocalSession: () => Promise<string | null>;
  linkPermanentEmail: (email: string, password: string) => Promise<LinkEmailResult>;
  switchAccount: (email: string, password: string) => Promise<string | null>;
  signOut: () => Promise<AuthError | null>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

function generateRandomId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`;
}

function generateLocalOwnerCreds(): StoredCreds {
  const short = generateRandomId().replace(/-/g, '').slice(0, 8);
  const secret = `${generateRandomId()}${generateRandomId()}`.replace(/-/g, '').slice(0, 24);
  return {
    email: `owner_${short}@kasflow.local`,
    password: `Kf!${secret}`,
  };
}

function readStoredOwnerCreds(): StoredCreds | null {
  try {
    const raw = localStorage.getItem(AUTO_OWNER_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StoredCreds>;
    if (
      typeof parsed.email === 'string' &&
      typeof parsed.password === 'string' &&
      parsed.email.trim() &&
      parsed.password
    ) {
      return { email: parsed.email.trim(), password: parsed.password };
    }
    return null;
  } catch {
    return null;
  }
}

function writeStoredOwnerCreds(creds: StoredCreds): void {
  try {
    localStorage.setItem(
      AUTO_OWNER_STORAGE_KEY,
      JSON.stringify({ email: creds.email.trim(), password: creds.password }),
    );
  } catch {
    // Ignore storage quota / private mode failures gracefully.
  }
}

function isManualLogoutActive(): boolean {
  try {
    return (
      typeof sessionStorage !== 'undefined' &&
      sessionStorage.getItem(MANUAL_LOGOUT_STORAGE_KEY) === '1'
    );
  } catch {
    return false;
  }
}

function setManualLogoutFlag(active: boolean): void {
  try {
    if (typeof sessionStorage === 'undefined') return;
    if (active) sessionStorage.setItem(MANUAL_LOGOUT_STORAGE_KEY, '1');
    else sessionStorage.removeItem(MANUAL_LOGOUT_STORAGE_KEY);
  } catch {
    // Ignore restricted sessionStorage errors.
  }
}

function isConfirmEmailError(message: string): boolean {
  return /email not confirmed|confirm your email/i.test(message);
}

async function ensureSilentSession(
  creds: StoredCreds,
  preferSignUpFirst = false,
): Promise<SilentAuthOutcome> {
  let signInErrMsg: string | null = null;

  if (!preferSignUpFirst) {
    const { data, error } = await supabase.auth.signInWithPassword(creds);
    if (data.session) {
      return { session: data.session, error: null, confirmEmailRequired: false };
    }
    if (error) {
      if (isConfirmEmailError(error.message)) {
        return { session: null, error: error.message, confirmEmailRequired: true };
      }
      signInErrMsg = error.message;
    }
  }

  const { data: signUpData, error: signUpError } = await supabase.auth.signUp(creds);
  if (signUpData.session) {
    return { session: signUpData.session, error: null, confirmEmailRequired: false };
  }

  if (signUpError) {
    if (isConfirmEmailError(signUpError.message)) {
      return { session: null, error: signUpError.message, confirmEmailRequired: true };
    }
    if (preferSignUpFirst) {
      const { data: retryData, error: retryError } = await supabase.auth.signInWithPassword(creds);
      if (retryData.session) {
        return { session: retryData.session, error: null, confirmEmailRequired: false };
      }
      return {
        session: null,
        error: retryError?.message ?? signUpError.message,
        confirmEmailRequired: Boolean(retryError && isConfirmEmailError(retryError.message)),
      };
    }
    const resolvedError =
      signInErrMsg && /already registered/i.test(signUpError.message)
        ? signInErrMsg
        : signUpError.message;
    return { session: null, error: resolvedError, confirmEmailRequired: false };
  }

  // signUp succeeded without session -> try signIn once; if blocked, confirm email is enabled.
  const { data: postSignUpData, error: postSignUpError } =
    await supabase.auth.signInWithPassword(creds);
  if (postSignUpData.session) {
    return { session: postSignUpData.session, error: null, confirmEmailRequired: false };
  }

  const msg = postSignUpError?.message ?? 'Konfirmasi email di Supabase masih aktif.';
  return {
    session: null,
    error: msg,
    confirmEmailRequired: !postSignUpError || isConfirmEmailError(msg),
  };
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null);
  const [loading, setLoading] = useState(isSupabaseConfigured);
  const [autoLoginError, setAutoLoginError] = useState<string | null>(null);
  const [confirmEmailRequired, setConfirmEmailRequired] = useState(false);

  useEffect(() => {
    if (!isSupabaseConfigured) return;

    let active = true;
    let bootstrapped = false;

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((_event, nextSession) => {
      if (!active) return;
      setSession(nextSession);
      if (bootstrapped) {
        setLoading(false);
      }
    });

    async function bootstrapSession() {
      // Step 1: Check existing persistent Supabase session first.
      const { data } = await supabase.auth.getSession();
      if (!active) return;

      if (data.session) {
        setManualLogoutFlag(false);
        setSession(data.session);
        bootstrapped = true;
        setLoading(false);
        return;
      }

      // Respect intentional manual logout so reloads on /auth do not spawn ghost owner_xxxx accounts.
      if (isManualLogoutActive()) {
        bootstrapped = true;
        setLoading(false);
        return;
      }

      // Step 2: Prioritize VITE_OWNER_EMAIL + VITE_OWNER_PASSWORD on fresh devices.
      let lastOutcome: SilentAuthOutcome | null = null;
      if (hasOwnerCredentials) {
        lastOutcome = await ensureSilentSession({ email: ownerEmail, password: ownerPassword });
        if (!active) return;
        if (lastOutcome.session) {
          setSession(lastOutcome.session);
          setAutoLoginError(null);
          setConfirmEmailRequired(false);
          bootstrapped = true;
          setLoading(false);
          return;
        }
      }

      // Step 3: Try saved kasflow_auto_owner credentials in localStorage.
      const stored = readStoredOwnerCreds();
      if (
        !lastOutcome?.confirmEmailRequired &&
        stored &&
        (!hasOwnerCredentials || stored.email.toLowerCase() !== ownerEmail.toLowerCase())
      ) {
        lastOutcome = await ensureSilentSession(stored, false);
        if (!active) return;
        if (lastOutcome.session) {
          setSession(lastOutcome.session);
          setAutoLoginError(null);
          setConfirmEmailRequired(false);
          bootstrapped = true;
          setLoading(false);
          return;
        }
      }

      // Step 4: Only generate a new owner_xxxx local account if neither env nor stored creds exist.
      if (!hasOwnerCredentials && !stored) {
        const localCreds = generateLocalOwnerCreds();
        writeStoredOwnerCreds(localCreds);

        lastOutcome = await ensureSilentSession(localCreds, true);
        if (!active) return;
        if (lastOutcome.session) {
          setSession(lastOutcome.session);
          setAutoLoginError(null);
          setConfirmEmailRequired(false);
          bootstrapped = true;
          setLoading(false);
          return;
        }
      }

      setConfirmEmailRequired(Boolean(lastOutcome?.confirmEmailRequired));
      setAutoLoginError(lastOutcome?.error ?? null);
      bootstrapped = true;
      setLoading(false);
    }

    void bootstrapSession();

    return () => {
      active = false;
      subscription.unsubscribe();
    };
  }, []);

  async function signInWithSavedCreds(
    email: string,
    password: string,
  ): Promise<AuthError | null> {
    const trimmedEmail = email.trim();
    const { data, error } = await supabase.auth.signInWithPassword({
      email: trimmedEmail,
      password,
    });
    if (error) {
      if (isConfirmEmailError(error.message)) {
        setConfirmEmailRequired(true);
      }
      return error;
    }

    setManualLogoutFlag(false);
    setAutoLoginError(null);
    setConfirmEmailRequired(false);
    writeStoredOwnerCreds({ email: trimmedEmail, password });
    if (data.session) {
      setSession(data.session);
    }
    emitDataChanged();
    return null;
  }

  async function signIn(email: string, password: string): Promise<AuthError | null> {
    setAutoLoginError(null);
    setConfirmEmailRequired(false);
    return signInWithSavedCreds(email, password);
  }

  async function createFreshLocalSession(): Promise<string | null> {
    setAutoLoginError(null);
    setConfirmEmailRequired(false);
    setManualLogoutFlag(false);
    try {
      localStorage.removeItem(AUTO_OWNER_STORAGE_KEY);
    } catch {
      // Ignore storage errors.
    }

    const freshCreds = generateLocalOwnerCreds();
    writeStoredOwnerCreds(freshCreds);

    const outcome = await ensureSilentSession(freshCreds, true);
    if (outcome.session) {
      setSession(outcome.session);
      emitDataChanged();
      return null;
    }

    setConfirmEmailRequired(outcome.confirmEmailRequired);
    setAutoLoginError(outcome.error);
    return outcome.error;
  }

  async function linkPermanentEmail(email: string, password: string): Promise<LinkEmailResult> {
    const trimmedEmail = email.trim();
    const { data, error } = await supabase.auth.updateUser({
      email: trimmedEmail,
      password,
    });
    if (error) {
      return { error: error.message, needsConfirmation: false };
    }

    setManualLogoutFlag(false);
    writeStoredOwnerCreds({ email: trimmedEmail, password });
    if (data.user) {
      const updatedUser = data.user;
      setSession((prev) => (prev ? { ...prev, user: updatedUser } : prev));
    }
    emitDataChanged();

    const updatedImmediately = data.user?.email?.toLowerCase() === trimmedEmail.toLowerCase();
    return { error: null, needsConfirmation: !updatedImmediately };
  }

  async function switchAccount(email: string, password: string): Promise<string | null> {
    const error = await signInWithSavedCreds(email, password);
    return error ? error.message : null;
  }

  async function signOut(): Promise<AuthError | null> {
    setAutoLoginError(null);
    setConfirmEmailRequired(false);
    setManualLogoutFlag(true);
    const { error } = await supabase.auth.signOut();
    if (!error) {
      setSession(null);
    }
    return error;
  }

  const emailLower = session?.user?.email?.toLowerCase() ?? '';
  const isTempLocalAccount = Boolean(
    emailLower && (emailLower.startsWith('owner_') || emailLower.endsWith('@kasflow.local')),
  );

  return (
    <AuthContext.Provider
      value={{
        user: session?.user ?? null,
        session,
        loading,
        autoLoginError,
        confirmEmailRequired,
        hasOwnerCredentials,
        isTempLocalAccount,
        signIn,
        createFreshLocalSession,
        linkPermanentEmail,
        switchAccount,
        signOut,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth harus digunakan di dalam AuthProvider');
  }
  return ctx;
}
