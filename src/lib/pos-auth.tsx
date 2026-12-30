import { profileStoreAssignment } from "./auth-branch-assignment";
import { clearOperatorIdentity, isOperatorIdentity, matchesOperatorIdentity, readOperatorIdentity, saveOperatorIdentity } from "./operator-auth-identity";
import { localStartupAuthReady } from "./local-startup";
import { useLocalStartupReady } from "./use-local-startup";
import { createSessionTransition } from "./session-transition";
import { terminalUserPermissions } from "./terminal-user-permissions";
import { createPermissionRefresh } from "./permission-refresh";
import { ensureDesktopPosSession } from "./desktop-pos-session";
import { readNativeTerminalProof } from "./native-terminal-proof";
import { terminalRuntimePlatform } from "@/core/activation/terminal-platform";
import { subscribeDataChange, subscribeSettingsChange } from "./sync-engine";
import { normalizeUuidFields } from "./uuid-fields";
import { preserveSessionDrafts } from "./session-draft";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
  type Context,
  type ReactNode,
} from "react";
import type { Session } from "@supabase/supabase-js";
import {
  discardRejectedExternalAuthSession,
  subscribeExternalClientReset,
  supabaseExternal as supabase,
} from "@/integrations/supabase/external-client";
import { type MetaRole } from "@/lib/pos-users";
import { clearStoredCredentials, readCredentials, saveCashierToken } from "@/lib/pos-credentials";
import { createStaffStartupRead } from "./staff-startup-read";
import { createStartupHandoff } from "./startup-handoff";
import { issueCashierSession } from "@/lib/pos-session.functions";
import { startDeviceSession, endDeviceSession } from "@/lib/user-sessions-client";
import { loadSessionToken, saveSessionToken } from "@/lib/pos-credentials";
import { isBareUsername, toLoginAddress, usernameFromAddress } from "@/lib/internal-domains";
import { cashierServiceFailure, cashierFallbackFailure } from "@/lib/cashier-login-failure";
import { activeBranchId, activeBranchName, bindTerminalBranch } from "@/lib/active-branch";
import { verifyCachedPinResult } from "@/lib/offline-credentials";
import { recordSignIn } from "@/lib/shift-attendance";
import { endShiftSessions } from "@/lib/shift-sessions";
import { notifySessionExpired, onSessionExpired, type ExpirySource } from "@/lib/session-expiry";
import { validateStoredAuthSession } from "@/lib/auth-session-guard";
import { resumedAuthProof } from "@/lib/resumed-auth-proof";
import { usernamePasswordFailure } from "@/lib/username-password-failure";
import { setCentralAuthSessionPresent as publishCentralAuthSessionPresent, setSessionStartupPending } from "@/lib/session-presence";
import { APP_RESUME_EVENT } from "@/core/activation/connection-health";
import {
  clearAutoLockActivity,
  mayResumeOperatorSession,
  markAutoLockActivity,
  setSessionIdleMinutes,
} from "@/lib/auto-lock";
import { markStartupStage, resetStartupTiming } from "@/lib/startup-timing";
import { setActivityAudienceIdentity } from "@/lib/activity-audience";
import { bumpSessionEpoch, isCurrentEpoch, sessionEpoch } from "@/lib/session-epoch";
import { awaitProfileHydrated } from "@/lib/connection-profile";
import { hydrateTerminalConfig, readTerminalConfig } from "@/core/activation/terminal-tokens";
import { hasRequiredPlatformConfig, subscribeConfigReady } from "@/lib/platform-config-ready";
import { isTerminalApp } from "@/platform-config/platform";
import { isWindowsShell } from "@/platform-config/features";
import { recordDiagnostic, reasonCode } from "@/lib/diagnostics";
import {
  failureFromAuthError,
  failureFromLoginProfileError,
  failureFromReadiness,
  loginFailureMessage,
  type LoginFailure,
} from "@/lib/login-failure";

import {
  CASHIER_PERMISSIONS,
  FULL_PERMISSIONS,
  NO_PERMISSIONS,
  WAREHOUSE_PERMISSIONS,
  PERMISSION_GROUPS,
  PERMISSION_KEYS,
  PERMISSION_LABELS,
  fromDbRole,
  hasPermission,
  normalizePermissions,
  toDbRole,
  type PermissionFlag,
  type PermissionKey,
  type StaffPermissions,
  type StaffRole,
} from "@/lib/permissions";

let centralSessionCheck: {epoch:number; online:boolean; promise:ReturnType<typeof validateStoredAuthSession>} | null = null;
async function validateCentralAuthSession(online: boolean) {
  const epoch = sessionEpoch();
  if (centralSessionCheck?.epoch === epoch && centralSessionCheck.online === online) return centralSessionCheck.promise;
  const promise = validateStoredAuthSession(supabase.auth, {
    online,
    // Auth and account checks are bounded server-side too. Keep browser/phone
    // startup from waiting forever while preserving the shorter desktop gate.
    timeoutMs: isWindowsShell() ? 8000 : 20_000,
    verifySession: async (current) => {
      const { verifySession } = await import("@/lib/session-verify-client");
      const checked = await verifySession({
        data: { accessToken: current.access_token },
      });
      if (checked.reason === "unavailable") return "unavailable";
      return checked.ok ? "verified" : "rejected";
    },
  });
  centralSessionCheck = {epoch,online,promise};
  try { return await promise; }
  finally { if (centralSessionCheck?.promise === promise) centralSessionCheck = null; }
}

export {
  CASHIER_PERMISSIONS,
  FULL_PERMISSIONS,
  NO_PERMISSIONS,
  WAREHOUSE_PERMISSIONS,
  PERMISSION_GROUPS,
  PERMISSION_KEYS,
  PERMISSION_LABELS,
  fromDbRole,
  hasPermission,
  normalizePermissions,
  toDbRole,
};
export type { PermissionFlag, PermissionKey, StaffPermissions, StaffRole };

export type PosRole = "cashier" | "admin";

/** Roles stored in the backend `user_roles` table. */
export type AppRole = "admin" | "manager" | "staff";
export const APP_ROLES: AppRole[] = ["admin", "manager", "staff"];

const offlineAppRole = (roleSlug: string | null | undefined): AppRole => {
  const role = String(roleSlug ?? "")
    .trim()
    .toLowerCase();
  if (role === "admin") return "admin";
  if (role === "manager" || role === "supervisor") return "manager";
  return "staff";
};

export const DEFAULT_PERMISSIONS = CASHIER_PERMISSIONS;

/** An employee record the admin can edit at any time. */
export type StaffMember = {
  id: string;
  name: string;
  /** unique staff id used to sign in */
  staffId: string;
  /** Supabase login email linking this duty record to a backend account */
  email: string;
  /** legacy local password (unused since Supabase auth) */
  password?: string;
  /** current assigned store duty */
  storeId: string;
  permissions: StaffPermissions;
};

export type PosUser = {
  staffId: string;
  name: string;
  email: string;
  role: PosRole;
  /** role stored on the Supabase account (user_metadata.role) */
  metaRole: MetaRole | null;
  /** backend roles granted to this account */
  roles: AppRole[];
  /** null for admin = access to every store */
  storeId: string | null;
  permissions: StaffPermissions;
};

/**
 * No demo staff. Records only ever appear because someone created them, so a
 * deleted person never comes back after a restart.
 */
const SEED_STAFF: StaffMember[] = [];

const STAFF_KEY = "pos-staff-v1";
/** Terminal identity of the cashier at the till. Never stores the PIN. */
const TERMINAL_KEY = "pos-terminal-user-v1";

export type TerminalUser = {
  userCode: string;
  name: string;
  role: AppRole;
  /** The optional custom role held by the central staff record. */
  roleSlug?: string | null;
  storeId: string | null;
  email: string;
  /** row id in public.cashiers when this is a cashier terminal session */
  cashierId?: string;
  /** permission matrix loaded with the cashier row */
  permissions?: Partial<StaffPermissions>;
  /** signed in locally because the backend terminal tables are not provisioned yet */
  local?: boolean;
};

/** Row loaded from public.app_users for the signed-in account. */
export type AppUserProfile = {
  /** Native acknowledgements use the account row UUID when supplied by the profile RPC. */
  id?: string;
  user_id: string;
  full_name: string;
  role: AppRole;
  role_slug?: string | null;
  store_id: string | null;
  email: string;
  permissions: Partial<StaffPermissions> | null;
  is_active: boolean;
};

/** Offline bootstrap admin so the terminal is never locked out before the
 *  backend auth tables (app_users / user_roles) have been provisioned. */

type AuthCtx = {
  ready: boolean;
  user: PosUser | null;
  isAdmin: boolean;
  /** supervisor or admin — may reach settings, reports, inventory, user management */
  isSupervisor: boolean;
  /** admin, or a supervisor assigned to "All stores" — may switch branches */
  canSwitchStores: boolean;
  /** Branch this PC is registered to. When set, every account signed in here
   *  trades in this branch — the staff record's own store never applies. */
  terminalStoreId: string | null;
  /** Human name of the branch this PC is registered to, for lock messages. */
  terminalStoreName: string | null;
  /** cashier accounts are limited to the POS terminal */
  isCashier: boolean;
  /** warehouse account — stock/receiving user driven purely by its toggles */
  isWarehouse: boolean;
  /** raw Supabase user id of the signed-in account */
  authUserId: string | null;
  /** cashier currently signed in at the terminal (User ID + PIN) */
  terminalUser: TerminalUser | null;
  /** public.app_users record backing the signed-in account */
  appUser: AppUserProfile | null;
  /** permission check that always passes for the admin */
  can: (flag: PermissionFlag) => boolean;
  staff: StaffMember[];
  addStaff: (member: Omit<StaffMember, "id">) => void;
  updateStaff: (member: StaffMember) => void;
  removeStaff: (id: string) => void;
  login: (
    email: string,
    password: string,
  ) => Promise<{ ok: boolean; error?: string; code?: LoginFailure }>;
  /** Cashier tab: numeric User ID + PIN mapped onto a Supabase email account. */
  cashierLogin: (
    userId: string,
    pin: string,
  ) => Promise<{ ok: boolean; error?: string; code?: LoginFailure | "session-open-failed" }>;
  logout: () => Promise<void>;
  /** Lock the till / switch user — clears the session without losing local data. */
  lock: () => Promise<void>;
  /** Where this device stands right now. */
  sessionState: SessionState;
};

/** The named states a device can be in. They never overlap. */
export type SessionState = "active" | "locked" | "logged-out" | "expired" | "signed-out";

/**
 * The auth context is stored on a global registry key rather than as a plain
 * module constant. If the module ever gets evaluated twice (mixed `@/lib/...`
 * and relative import paths, or a stale dev cache), both copies then share one
 * context object instead of silently creating two — which is what produced the
 * "useAuth must be used inside AuthProvider" crash on pages like /settings.
 */
const AUTH_CTX_KEY = "__nwPosAuthContext__";

type AuthGlobal = {
  [AUTH_CTX_KEY]?: Context<AuthCtx | null>;
};

const authGlobal = globalThis as unknown as AuthGlobal;

const AuthContext: Context<AuthCtx | null> =
  authGlobal[AUTH_CTX_KEY] ?? createContext<AuthCtx | null>(null);
authGlobal[AUTH_CTX_KEY] = AuthContext;

const norm = (v: string) => v.trim().toLowerCase();

export function AuthProvider({ children }: { children: ReactNode }) {
  const [resumeOperator] = useState(mayResumeOperatorSession);
  const operatorAuthId = useRef(resumeOperator ? readOperatorIdentity() : null);
  const startupSignOut = useRef<Promise<void> | null>(null);
  const [staff, setStaff] = useState<StaffMember[]>(SEED_STAFF);
  const [session, setSession] = useState<Session | null>(null);
  const [roles, setRoles] = useState<AppRole[]>([]);
  const localStartupReady = useLocalStartupReady();
  const [localPinReady, setLocalPinReady] = useState(false);
  const [authReady, setAuthReady] = useState(false);
  // A cached cashier profile is not proof that its POS session survived idle expiry.
  const [personSessionReady, setPersonSessionReady] = useState(false);
  const [rolesReady, setRolesReady] = useState(false);
  const [profileReady, setProfileReady] = useState(false);
  const [authEnabled, setAuthEnabled] = useState(() => !isTerminalApp());
  const [authClientGeneration, setAuthClientGeneration] = useState(0);
  const [initialProfile] = useState(() => createStaffStartupRead(() => supabase.rpc("current_app_user")));
  const [loginProfile] = useState(() => createStartupHandoff<AppUserProfile>());
  const [signingOut, setSigningOut] = useState(false);
  const [sessionTransition] = useState(createSessionTransition);
  const [terminalUser, setTerminalUser] = useState<TerminalUser | null>(null);
  const [appUser, setAppUser] = useState<AppUserProfile | null>(null);
  const [sessionState, setSessionState] = useState<SessionState>("signed-out");
  const centralIdentityRef = useRef<string | null>(null);
  const centralSessionVerifiedRef = useRef(false);
  const [centralAuthVerified, setCentralAuthVerified] = useState(false);
  const setCentralSessionVerified = useCallback((value: boolean, accessToken?: string) => {
    centralSessionVerifiedRef.current = value;
    setCentralAuthVerified(value);
    publishCentralAuthSessionPresent(value, accessToken);
  }, []);

  useEffect(() => {
    try {
      const rawStaff = window.localStorage.getItem(STAFF_KEY);
      if (rawStaff)
        setStaff(
          (JSON.parse(rawStaff) as StaffMember[]).map((s) => ({
            ...s,
            email: s.email ?? "",
            permissions: { ...DEFAULT_PERMISSIONS, ...(s.permissions ?? {}) },
          })),
        );
    } catch {
      /* ignore corrupt storage */
    }
    try {
      const rawTerminal = window.sessionStorage.getItem(TERMINAL_KEY);
      if (rawTerminal && resumeOperator) setTerminalUser(normalizeUuidFields(JSON.parse(rawTerminal) as TerminalUser));
    } catch {
      /* ignore corrupt storage */
    }
  }, [resumeOperator]);

  // A device connection profile can replace the tenant client without
  // remounting this provider. Drop the old proof synchronously and re-run the
  // Auth bootstrap against the new concrete client; otherwise background
  // reads can carry only the publishable key and reach RLS as `anon`.
  useEffect(
    () =>
      subscribeExternalClientReset(() => {
        operatorAuthId.current = null;
        clearOperatorIdentity();
        setSessionStartupPending(true);
        setCentralSessionVerified(false);
        setSession(null);
        setRoles([]);
        setAppUser(null);
        setAuthReady(false);
        setPersonSessionReady(false);
        setLocalPinReady(false);
        setRolesReady(false);
        setProfileReady(false);
        setAuthClientGeneration((current) => current + 1);
      }),
    [setCentralSessionVerified],
  );

  // A terminal's cloud client must not be touched until its OS vault/Keystore
  // profile has been restored and found complete. Missing configuration is a
  // normal first-install state; AppShell owns that setup screen. Web keeps its
  // existing hosting-variable path and enables auth immediately.
  useEffect(() => {
    if (!isTerminalApp()) return;
    let cancelled = false;
    const apply = (configured: boolean) => {
      if (cancelled) return;
      setAuthEnabled(configured);
      if (!configured) {
        setSession(null);
        setRoles([]);
        setAppUser(null);
        setAuthReady(true);
        setRolesReady(true);
        setProfileReady(true);
      }
    };
    void awaitProfileHydrated()
      .then(() => hasRequiredPlatformConfig())
      .then((state) => apply(state.ready))
      .catch(() => apply(false));
    const unsubscribe = subscribeConfigReady((state) => apply(state.ready));
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, []);

  // Cloud session: hydrate once configuration is ready, then follow auth
  // state changes. No auth request is made before that point on a terminal.
  useEffect(() => {
    if (!authEnabled) return;
    let active = true;
    let bootstrapped = false;
    const { data: sub } = supabase.auth.onAuthStateChange((event, next) => {
      if (!active) return;
      // INITIAL_SESSION is only the token restored from storage. Do not expose
      // it to the application until the server has proved that its Supabase
      // session still exists. This also keeps sync/telemetry quiet on boot.
      if (event === "INITIAL_SESSION") {
        if (!next) setCentralSessionVerified(false);
        return;
      }
      if (!bootstrapped) {
        return;
      }
      // Machine provisioning and focus/refresh events are not operator login.
      // Keep the existing PIN identity separate from the terminal cloud account.
      if (next && !matchesOperatorIdentity(next.user, operatorAuthId.current)) return;
      if (!next) { operatorAuthId.current = null; clearOperatorIdentity(); }
      const nextIdentity = next?.user?.id ?? null;
      const continuingSession =
        !!nextIdentity &&
        nextIdentity === centralIdentityRef.current &&
        (event === "TOKEN_REFRESHED" || event === "SIGNED_IN");
      if (continuingSession) {
        // Supabase may repeat SIGNED_IN when a window regains focus. The
        // identity did not change, so retain the already-proven role/profile
        // instead of replacing the whole POS with its startup loader.
        // TOKEN_REFRESHED/SIGNED_IN can also be emitted for a restored local
        // session. Preserve a previous server proof; never create one merely
        // because the client replayed or refreshed its cached token.
        setCentralSessionVerified(centralSessionVerifiedRef.current, next?.access_token);
        if (!centralSessionVerifiedRef.current && event === "TOKEN_REFRESHED") return;
        setSession(next);
        return;
      }
      // A refreshed token is the same sign-in continuing, not a new one: only
      // a genuine sign-in starts a new generation.
      if (next && event !== "TOKEN_REFRESHED") bumpSessionEpoch();
      centralIdentityRef.current = nextIdentity;
      centralSessionVerifiedRef.current = Boolean(next && event === "SIGNED_IN");
      setCentralSessionVerified(centralSessionVerifiedRef.current, next?.access_token);
      setSession(next);
      if (!next) {
        setRoles([]);
        setAppUser(null);
        setRolesReady(true);
        setProfileReady(true);
      } else {
        setRolesReady(false);
        setProfileReady(false);
      }
    });
    void (async () => {
      const startedAt = sessionEpoch();
      if (!resumeOperator) {
        // Clear only person credentials. Machine registration, connection settings
        // and offline PIN verification data belong to the device and stay intact.
        startupSignOut.current ??= (async () => {
          const oldToken = await loadSessionToken().catch(() => null);
          operatorAuthId.current = null;
          clearOperatorIdentity();
          clearStoredCredentials();
          clearAutoLockActivity();
          window.sessionStorage.removeItem(TERMINAL_KEY);
          await discardRejectedExternalAuthSession();
          if (oldToken) void endDeviceSession({ data: { sessionToken: oldToken } }).catch(() => undefined);
        })();
        await startupSignOut.current;
      }
      const checked = await validateCentralAuthSession(
        typeof navigator === "undefined" || navigator.onLine !== false,
      );
      const independentProof = checked.state === "rejected" ? await readCredentials() : null;
      if (!active || !isCurrentEpoch(startedAt)) { bootstrapped = true; return; }
      // A rejected secondary Supabase account must not survive a valid PIN
      // session and retry its dead refresh token on every subsequent launch.
      if (checked.state === "rejected") await discardRejectedExternalAuthSession();
      if (!active || !isCurrentEpoch(startedAt)) { bootstrapped = true; return; }
      bootstrapped = true;
      const next = matchesOperatorIdentity(checked.session?.user, operatorAuthId.current) ? checked.session : null;
      centralIdentityRef.current = next?.user?.id ?? null;
      centralSessionVerifiedRef.current = Boolean(next && checked.state === "verified");
      setCentralSessionVerified(centralSessionVerifiedRef.current, next?.access_token);
      setSession(next);
      if (!next) {
        setRoles([]);
        setAppUser(null);
        setRolesReady(true);
        setProfileReady(true);
      } else {
        setRolesReady(false);
        setProfileReady(false);
      }
      setAuthReady(true);
      if (checked.state === "rejected" && !independentProof?.sessionToken && !independentProof?.cashierToken) notifySessionExpired(startedAt);
    })();
    return () => {
      active = false;
      sub.subscription.unsubscribe();
    };
  }, [authEnabled, authClientGeneration, setCentralSessionVerified, resumeOperator]);

  // Backend roles for the signed-in account.
  const userId = session?.user?.id ?? null;
  useEffect(() => {
    let cancelled = false;
    // A restored or transitioning Auth object may still carry a user id after
    // GoTrue has dropped its bearer. Do not let that provisional identity send
    // protected PostgREST reads as `anon`; interactive sign-in and the
    // authoritative boot check turn this flag on once the session is proven.
    if (!userId || !centralAuthVerified || terminalUser) {
      setRoles([]);
      setRolesReady(true);
      return;
    }
    setRolesReady(false);
    void supabase
      .from("user_roles")
      .select("role")
      .eq("user_id", userId)
      .then(
        ({ data, error }) => {
          if (cancelled) return;
          setRoles(error ? [] : ((data ?? []) as { role: AppRole }[]).map((r) => r.role));
          setRolesReady(true);
          markStartupStage("roles");
        },
        () => {
          if (!cancelled) {
            setRoles([]);
            setRolesReady(true);
          }
        },
      );
    return () => {
      cancelled = true;
    };
  }, [userId, centralAuthVerified, terminalUser]);

  // Identity + permission toggles from public.app_users for the signed-in account.
  useEffect(() => {
    let cancelled = false;
    if (!userId || !centralAuthVerified || terminalUser) {
      setAppUser(null);
      setProfileReady(true);
      return;
    }
    setProfileReady(false);
    const profileEpoch = sessionEpoch();
    const verified = loginProfile.take([userId, authClientGeneration]);
    if (verified) {
      setAppUser(verified);
      setProfileReady(true);
      markStartupStage("profile");
      return;
    }
    void initialProfile(userId, authClientGeneration).then(
      ({ data, error }) => {
        if (cancelled || !isCurrentEpoch(profileEpoch)) return;
        if (error) {
          setAppUser(null);
          setProfileReady(true);
          return;
        }
        const row = (Array.isArray(data) ? data[0] : data) as unknown as AppUserProfile | undefined;
        setAppUser(normalizeUuidFields(row ?? null));
        if (row?.is_active === false && isCurrentEpoch(profileEpoch)) notifySessionExpired(profileEpoch, "operator");
        setProfileReady(true);
        markStartupStage("profile");
      },
      () => {
        if (!cancelled) {
          setAppUser(null);
          setProfileReady(true);
        }
      },
    );
    return () => {
      cancelled = true;
    };
  }, [userId, centralAuthVerified, terminalUser, initialProfile, authClientGeneration, loginProfile]);

  const persist = useCallback((next: StaffMember[]) => {
    setStaff(next);
    try {
      window.localStorage.setItem(STAFF_KEY, JSON.stringify(next));
    } catch {
      /* storage full */
    }
  }, []);

  const addStaff = useCallback(
    (member: Omit<StaffMember, "id">) =>
      persist([...staff, { ...member, id: crypto.randomUUID() }]),
    [persist, staff],
  );

  const updateStaff = useCallback(
    (member: StaffMember) => persist(staff.map((s) => (s.id === member.id ? member : s))),
    [persist, staff],
  );

  const removeStaff = useCallback(
    (id: string) => persist(staff.filter((s) => s.id !== id)),
    [persist, staff],
  );

  const login = useCallback(
    async (email: string, password: string) => {
      await sessionTransition.wait();
      if (!email.trim() || email.trim().startsWith("@") || !password) return {
        ok: false, code: "invalid-credentials" as const,
        error: "Enter your username or email and password.",
      };
      // Terminal credentials are restored asynchronously from DPAPI/Keystore.
      // Never construct the lazy cloud client until the current saved profile
      // has replaced any older cloud pair carried by terminal activation.
      await awaitProfileHydrated();
      // A missing or half-saved connection is a configuration problem, and
      // must never be reported as a wrong password.
      const readiness = await hasRequiredPlatformConfig();
      const configFailure = failureFromReadiness(readiness);
      if (configFailure)
        return {
          ok: false,
          code: configFailure,
          error: loginFailureMessage(configFailure),
        };
      // This is an interactive sign-in, not a restored browser session.
      // Start its idle allowance before Auth publishes SIGNED_IN so the old
      // user's timestamp cannot race the new account onto the lock screen.
      markAutoLockActivity();
      resetStartupTiming();
      // Check the account after authentication. A pre-login app_users read
      // sends an old bearer token (or no user token) to a protected table and
      // produces a noisy 401 before the password is even submitted.
      // Supabase Auth accepts email/password, not a staff login alias. Resolve
      // bare usernames on the hosted server, where the private staff email is
      // never sent to an unauthenticated client. Full email login stays direct.
      // Make a same-account interactive sign-in distinguishable from a replayed
      // SIGNED_IN event for an unverified restored token.
      operatorAuthId.current = null;
      clearOperatorIdentity();
      centralIdentityRef.current = null;
      centralSessionVerifiedRef.current = false;
      setCentralSessionVerified(false);
      let authResult: Awaited<ReturnType<typeof supabase.auth.setSession>>;
      try {
        if (isBareUsername(email)) {
          const { posFetch } = await import("@/lib/server-origin");
          const response = await posFetch("/api/public/username-login", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ username: email.trim(), password }),
          });
          if (!response.ok) {
            const payload = await response.json().catch(() => null) as { code?: string } | null;
            const code = usernamePasswordFailure(response.status, payload);
            return { ok: false, code, error: response.status === 429 ? "Too many attempts. Try again later." : loginFailureMessage(code) };
          }
          const verified = await response.json() as {
            ok?: boolean; accessToken?: string; refreshToken?: string; projectUrl?: string;
          };
          const { supabaseConfig } = await import("@/lib/external-supabase-config");
          if (!verified.ok || !verified.accessToken || !verified.refreshToken ||
              verified.projectUrl?.replace(/\/+$/, "") !== supabaseConfig().url.replace(/\/+$/, "")) {
            return { ok: false, code: "configuration-invalid" as const, error: loginFailureMessage("configuration-invalid") };
          }
          authResult = await supabase.auth.setSession({
            access_token: verified.accessToken,
            refresh_token: verified.refreshToken,
          });
        } else {
          authResult = await supabase.auth.signInWithPassword({
            email: toLoginAddress(email),
            password,
          });
        }
      } catch (failure) {
        const code = failureFromAuthError(failure as Error);
        return { ok: false, code, error: loginFailureMessage(code) };
      }
      const { data, error } = authResult;
      if (error) {
        const code = failureFromAuthError(error);
        return { ok: false, code, error: loginFailureMessage(code) };
      }
      markStartupStage("authentication");
      // The account must resolve to a profile with a role before it is let in.
      let verifiedProfile: AppUserProfile;
      const profileEpoch = sessionEpoch();
      try {
        const { data: profileRows, error: profileError } = await supabase.rpc("current_app_user")
          .abortSignal(AbortSignal.timeout(15_000));
        if (!isCurrentEpoch(profileEpoch)) {
          return { ok: false, code: "permission-denied" as const, error: loginFailureMessage("permission-denied") };
        }
        const profile = (Array.isArray(profileRows) ? profileRows[0] : null) as Record<
          string,
          unknown
        > | null;
        if (profileError || !profile) {
          await supabase.auth.signOut({ scope: "local" });
          const code = profileError ? failureFromLoginProfileError(profileError) : "permission-denied" as const;
          return {
            ok: false,
            code,
            error: loginFailureMessage(code),
          };
        }
        if (profile["is_active"] === false) {
          await supabase.auth.signOut({ scope: "local" });
          return {
            ok: false,
            code: "account-inactive" as const,
            error: loginFailureMessage("account-inactive"),
          };
        }
        verifiedProfile = normalizeUuidFields(profile as unknown as AppUserProfile);
      } catch (failure) {
        if (isCurrentEpoch(profileEpoch)) await supabase.auth.signOut({ scope: "local" });
        const code = failureFromLoginProfileError(failure as Error);
        return {
          ok: false,
          code,
          error: loginFailureMessage(code),
        };
      }

      if (!data.session || !isOperatorIdentity(data.session.user)) {
        await supabase.auth.signOut({ scope: "local" });
        return { ok: false, code: "permission-denied" as const, error: loginFailureMessage("permission-denied") };
      }
      const loginEpoch = bumpSessionEpoch();
      if (!isTerminalApp()) loginProfile.offer([data.session.user.id, authClientGeneration], verifiedProfile);
      saveOperatorIdentity(data.session.user);
      operatorAuthId.current = data.session.user.id;
      centralIdentityRef.current = data.session.user.id;
      setCentralSessionVerified(true, data.session.access_token);
      setRolesReady(false);
      setProfileReady(false);
      setSession(data.session);

      // Whoever signs in on this device trades in the terminal's branch.
      bindTerminalBranch();
      // Register this device so it can be listed and reset remotely, and so
      // it signs itself out once it has been left idle for too long.
      try {
        const token = data.session?.access_token;
        if (token) {
          const started = await startDeviceSession({
            data: {
              kind: "staff",
              accessToken: token,
              ...(await readNativeTerminalProof()),
              label: data.user?.email ?? email.trim(),
              platform: terminalRuntimePlatform(),
            },
          });
          if (started.ok) {
            if (!isCurrentEpoch(loginEpoch)) {
              // Registration can finish after the user has already signed out.
              await endDeviceSession({ data: { sessionToken: started.token } });
              return { ok: false, code: "permission-denied" as const, error: loginFailureMessage("permission-denied") };
            }
            await saveSessionToken(started.token);
            if (isCurrentEpoch(loginEpoch)) setSessionIdleMinutes(started.idleMinutes);
          }
        }
      } catch {
        /* the account token still works on its own */
      }
      return { ok: true };
    },
    [setCentralSessionVerified, sessionTransition, loginProfile, authClientGeneration],
  );

  const cashierLogin = useCallback(
    async (
      userId: string,
      pin: string,
    ): Promise<{
      ok: boolean;
      error?: string;
      code?: LoginFailure | "session-open-failed";
    }> => {
      await sessionTransition.wait();
      const code = usernameFromAddress(userId);
      if (!code) return { ok: false, error: "Enter your username" };
      // Accounts are provisioned with a 4-32 character credential, so the till
      // accepts the same range: short numeric PINs and longer passcodes alike.
      if (pin.length < 4 || pin.length > 32)
        return { ok: false, error: "Enter your PIN or passcode" };
      // A till that was never connected has nowhere to check a PIN against.
      // Saying "PIN not recognised" there sends people hunting for the wrong
      // fix, so the configuration problem is named instead.
      const readiness = await hasRequiredPlatformConfig();
      const configFailure = failureFromReadiness(readiness);
      if (configFailure)
        return {
          ok: false,
          code: configFailure,
          error: loginFailureMessage(configFailure),
        };
      markAutoLockActivity();
      resetStartupTiming();

      let offline = false;
      if (typeof navigator !== "undefined" && !navigator.onLine) offline = true;

      // The stored PIN hash is the authority. The hosted endpoint verifies it
      // and returns the already-provisioned Auth identity for this account.
      type ServerLogin = {
        ok?: boolean;
        status?: number;
        code?: string;
        error?: string;
        authTokenHash?: string;
        cashierToken?: string;
        sessionToken?: string;
        idleMinutes?: number;
        cashier?: {
          id: string;
          username: string;
          full_name: string;
          store_id: string | null;
          role: AppRole;
          role_slug: string | null;
          permissions: Record<string, boolean>;
        };
      };
      let verified: ServerLogin | null = null;
      /** True when the server never got to judge the credential itself. */
      let unreachable = offline;
      if (!offline) {
        try {
          let payload: ServerLogin | null;
          let status: number;
          if (window.pos?.cashierLogin) {
            // Electron performs the HTTPS request in its main process. The PIN
            // is still verified and throttled by the hosted backend, but an
            // expected rejection no longer appears as repeated failed network
            // resources in Chromium's console.
            payload = await window.pos.cashierLogin(code, pin);
            status = payload?.status ?? 503;
          } else {
            const { serverUrl } = await import("@/lib/server-origin");
            const { requestCashierLogin } = await import("@/lib/cashier-login-request");
            const registrationProof = await readNativeTerminalProof();
            const response = await requestCashierLogin<ServerLogin>(serverUrl("/api/public/cashier-login"), {
              username: code, pin,
              ...(registrationProof.terminalToken ? { terminalId: registrationProof.terminalToken } : {}),
              ...(registrationProof.deviceBindingProof ? { deviceBindingProof: registrationProof.deviceBindingProof } : {}),
              platform: terminalRuntimePlatform(),
              branchId: activeBranchId(null),
            });
            status = response.status;
            payload = response.payload;
          }
          if (status >= 200 && status < 300 && payload?.ok && payload.cashier) verified = payload;
          else {
            const refused = cashierServiceFailure(status, payload);
            if (!refused.useLocal) return refused;
            unreachable = true;
          }
        } catch {
          unreachable = true;
        }
      }

      let next: TerminalUser;
      let signedInOffline = false;
      if (!verified && unreachable) {
        // Tier 1: the till's own local SQL database.
        const { verifyLocalPin } = await import("@/core/local-db/local-staff");
        const local = await verifyLocalPin(code, pin, true);
        if (local.ok) {
          signedInOffline = true;
          next = {
            userCode: local.staff.username,
            name: local.staff.full_name,
            role: offlineAppRole(local.staff.role ?? local.staff.roleSlug),
            roleSlug: local.staff.roleSlug,
            storeId: activeBranchId(null) ?? (local.staff.store_id?.trim() || null),
            email: "",
            cashierId: local.staff.id,
            permissions: local.staff.permissions as unknown as TerminalUser["permissions"],
          };
        } else if (["inactive", "scope", "locked"].includes(local.reason) || window.pos) {
          return cashierFallbackFailure(local.reason, offline);
        } else {
          // Tier 2: the browser-storage verifier kept by earlier builds.
          const cachedResult = await verifyCachedPinResult(code, pin);
          if (!cachedResult.ok) return cashierFallbackFailure(
            cachedResult.reason === "invalid" ? "invalid" : local.reason, offline,
          );
          const cached = cachedResult.credential;
          signedInOffline = true;
          next = {
            userCode: cached.username,
            name: cached.fullName,
            role: offlineAppRole(cached.roleSlug),
            roleSlug: cached.roleSlug ?? "staff",
            storeId: activeBranchId(null) ?? (cached.storeId?.trim() || null),
            email: "",
            cashierId: cached.cashierId,
            permissions: cached.permissions as unknown as TerminalUser["permissions"],
          };
        }
      } else if (verified?.cashier) {
        markStartupStage("authentication");
        const account = verified.cashier;
        next = {
          userCode: account.username,
          name: account.full_name || account.username,
          // The protected PIN endpoint reads this from public.app_users. This
          // preserves an administrator's existing session for the desktop gate;
          // the desktop process independently verifies it before granting IPC.
          role: account.role,
          roleSlug: account.role_slug,
          storeId: isTerminalApp()
            ? activeBranchId(account.store_id ?? null)
            : profileStoreAssignment(account),
          email: "",
          cashierId: account.id,
          permissions: account.permissions as unknown as TerminalUser["permissions"],
        };
        // The PIN is only in hand at this moment: keep a verifier and the
        // profile in the local database so the next outage is survivable.
        try {
          const { cacheStaffRoster, rememberLocalPin } =
            await import("@/core/local-db/local-staff");
          await cacheStaffRoster([
            {
              id: account.id,
              user_id: account.username,
              full_name: account.full_name,
              store_id: account.store_id,
              permissions: account.permissions,
              role_slug: account.role_slug ?? account.role,
              is_active: true,
              pin_length: pin.length,
            },
          ]);
          await rememberLocalPin(account.username, pin);
        } catch {
          /* offline sign-in stays on the browser-storage tier */
        }
      } else {
        return { ok: false, code: "unknown-error", error: loginFailureMessage("unknown-error") };
      }
      if (signedInOffline) {
        // Queue the sign-in so head office sees it once the line is back. The id
        // is derived from terminal + person + minute, so a replay is an upsert.
        try {
          const { queueOfflineSignIn } = await import("@/lib/offline-sign-ins");
          await queueOfflineSignIn({
            username: next.userCode,
            fullName: next.name,
            storeId: next.storeId,
          });
        } catch {
          /* the sign-in itself still stands */
        }
      }

      // Establish the proven relay credentials before publishing terminalUser.
      // PosProvider starts bootstrap as soon as terminalUser exists; publishing
      // it first raced the encrypted credential write and produced an anonymous
      // `stores` request whose RLS-filtered `200 []` looked authoritative.
      // Retire requests made by the previous person before storing this
      // verified login; their late rejection must not clear the new tokens.
      bumpSessionEpoch();
      // A fresh PIN login must replace the previous person's raw credentials.
      clearStoredCredentials();
      let desktopRelaySessionReady = false;
      try {
        let cashierToken = verified?.cashierToken ?? "";
        const sessionToken = verified?.sessionToken ?? "";
        if (!cashierToken && !signedInOffline) {
          const issued = await issueCashierSession({ data: { username: next.userCode, pin, ...(await readNativeTerminalProof()) } });
          if (issued.ok) cashierToken = issued.token;
        }
        if (cashierToken) {
          await saveCashierToken(cashierToken);
          if (sessionToken) {
            await saveSessionToken(sessionToken);
            setSessionIdleMinutes(Number(verified?.idleMinutes ?? 0));
            // The hosted endpoint has verified the PIN, signed the cashier
            // identity and opened this server-side device session. In Electron
            // these are the authoritative credentials used by local SQL and
            // the relay; the direct Supabase browser session below is an
            // additional RLS identity, not permission to discard this proof.
            desktopRelaySessionReady = Boolean(window.pos?.cashierLogin);
          } else {
            const started = await startDeviceSession({
              data: {
                kind: "cashier",
                cashierToken,
                ...(await readNativeTerminalProof()),
                label: next.name,
                staffUserId: next.userCode,
                ...(next.cashierId ? { cashierId: next.cashierId } : {}),
                ...(next.storeId ? { branchId: next.storeId } : {}),
                platform: terminalRuntimePlatform(),
              },
            });
            if (started.ok) {
              await saveSessionToken(started.token);
              setSessionIdleMinutes(started.idleMinutes);
            }
          }
        }
      } catch {
        /* Auth fallback below may still establish a direct database session. */
      }

      // A PIN login is verified by the hosted endpoint first. It returns a
      // one-use Auth proof only after that succeeds, so every shell establishes
      // RLS identity without guessing an address, changing a user's ordinary
      // password, or invoking a server function against its local app origin.
      if (verified?.authTokenHash) {
        const { data: pinAuth, error } = await supabase.auth.verifyOtp({
          token_hash: verified.authTokenHash,
          // Supabase now treats the former signup and magic-link verification
          // types as deprecated aliases. Admin generate_link still mints the
          // proof as a magic link, but token-hash exchange uses the unified
          // email sign-in type. Keeping the old value makes a correctly
          // verified PIN fail here with "invalid verification type".
          type: "email",
        });
        if (!error && pinAuth.session && isOperatorIdentity(pinAuth.session.user)) {
          saveOperatorIdentity(pinAuth.session.user);
          operatorAuthId.current = pinAuth.session.user.id;
          centralIdentityRef.current = pinAuth.session.user.id;
          setCentralSessionVerified(true, pinAuth.session.access_token);
          setSession(pinAuth.session);
        }
        if (error) {
          recordDiagnostic({
            kind: "soft_write_failed",
            entity: "cashier_auth_session",
            code: reasonCode(error),
            recordId: next.userCode,
            storeId: next.storeId,
          });
          if (!desktopRelaySessionReady) {
            clearStoredCredentials();
            if (verified.sessionToken) {
              void endDeviceSession({ data: { sessionToken: verified.sessionToken } }).catch(
                () => undefined,
              );
            }
            return {
              ok: false,
              code: "session-open-failed",
              error:
                "Your PIN was verified, but the secure database session could not be opened. Ask an administrator to repair this staff login.",
            };
          }
        }
      }

      // PIN proof owns the operator. Machine Auth events must never replace it.
      bumpSessionEpoch();
      setTerminalUser(normalizeUuidFields(next));
      // The branch is in place before the register mounts, so nothing renders
      // against an unresolved branch.
      try {
        const { writeBranch } = await import("@/core/local-db/local-db");
        if (next.storeId)
          writeBranch({ branchId: next.storeId, branchName: activeBranchName(null) });
      } catch {
        /* branch mirroring is best-effort */
      }
      try {
        window.sessionStorage.setItem(TERMINAL_KEY, JSON.stringify(next));
      } catch {
        /* session storage unavailable */
      }
      setLocalPinReady(signedInOffline);
      // Sign the till itself in to the central database (machine account), so
      // shifts, sessions and sales are accepted instead of being refused.
      try {
        const { ensureTerminalSession } = await import("@/lib/terminal-session");
        void ensureTerminalSession();
      } catch {
        /* the server relay still carries the writes */
      }
      return { ok: true };
    },
    [sessionTransition, setCentralSessionVerified],
  );

  /**
   * End the person's session. `startedAt` is the sign-in generation this
   * teardown belongs to: if somebody has signed in since, the screen is left
   * exactly as it is, so a slow sign-out can never cancel a fresh sign-in.
   *
   * The terminal's own registration and activation are untouched — only the
   * person is signed out. `reason` names the state for the caller.
   */
  const finishSession = useCallback(
    async (reason: "logged-out" | "locked" | "expired", startedAt = sessionEpoch(), source: ExpirySource = "auth") => {
      if (!isCurrentEpoch(startedAt)) return;
      if (reason !== "expired") {
        try { await preserveSessionDrafts(); }
        catch {
          const { toast } = await import("sonner");
          toast.error("The unfinished bill could not be saved to Holds. Your cart is still open; retry after checking the connection.");
          return;
        }
        if (!isCurrentEpoch(startedAt)) return;
      }
      const { clearApprovalToken } = await import("@/platform-config/approval-token-client");
      await clearApprovalToken().catch(() => { /* Cleared session proof also invalidates the saved token binding. */ });
      // Quiesce the UI and every cloud background job before revoking tokens.
      // Otherwise timers can send authenticated work at the same instant the
      // logout request invalidates that session, producing a burst of 401/403s.
      if(reason !== "locked" && isTerminalApp()) {
        const {removePhonePushBinding}=await import("./android-push-device");
        await removePhonePushBinding().catch(()=>{});
      }
      const sessionToken = await loadSessionToken().catch(() => null);
      if (!isCurrentEpoch(startedAt)) return;
      // In-flight validation belongs to the session being ended. It must not
      // restore credentials or proof after this local purge.
      startedAt = bumpSessionEpoch();
      // Stamp the sign-out time on this user's open shift sessions first.
      const staffId = terminalUser?.userCode ?? appUser?.user_id;
      if (staffId) await endShiftSessions({staffId, awaitWrites: true, persist: reason !== "expired"});
      if (!isCurrentEpoch(startedAt)) return;
      // Clear Electron's person proof before showing login. Remote session
      // revocation can take longer, and Exit must see a signed-out terminal.
      try {
        await window.sqlAdmin?.lockAdmin?.();
      } catch {
        /* web/Android, or a desktop bridge that is already closing */
      }
      if (!isCurrentEpoch(startedAt)) return;
      operatorAuthId.current = null;
      clearOperatorIdentity();
      setSessionState(reason === "locked" ? "locked" : reason);
      centralSessionVerifiedRef.current = false;
      setCentralSessionVerified(false);
      setSession(null);
      setRoles([]);
      setAppUser(null);
      setTerminalUser(null);
      setLocalPinReady(false);
      try {
        window.sessionStorage.removeItem(TERMINAL_KEY);
      } catch {
        /* ignore */
      }
      clearAutoLockActivity();
      clearStoredCredentials();
      // This endpoint revokes only the captured POS token. On web it does
      // not need the Auth bearer. Keep both operations inside the barrier.
      const revoke = async () => {
        try {
          if (sessionToken) await endDeviceSession({ data: { sessionToken },
            ...(!isTerminalApp() ? { signal: AbortSignal.timeout(8_000) } : {}) });
        } catch {
          /* offline — the local purge still applies */
        }
      };
      const revoking = revoke();
      if (isTerminalApp()) await revoking;
      if (!isCurrentEpoch(startedAt)) return;
      // POS revocation is independent of Auth token expiry. A disabled
      // operator may still have a valid refresh session on this device.
      try {
        if (reason === "expired" && source === "auth") {
          await discardRejectedExternalAuthSession();
        } else {
          try {
            const result = await supabase.auth.signOut({ scope: "local" });
            if (result.error && isCurrentEpoch(startedAt)) await discardRejectedExternalAuthSession();
          } catch {
            if (isCurrentEpoch(startedAt)) await discardRejectedExternalAuthSession();
          }
        }
      } finally {
        await revoking;
      }
    },
    [setCentralSessionVerified, terminalUser?.userCode, appUser?.user_id],
  );

  // The form can become visible while server revocation and Auth sign-out are
  // still pending. Keep its next login behind that entire teardown so the old
  // sign-out cannot erase the newly authenticated user's session.
  const endSession = useCallback(
    (reason: "logged-out" | "locked" | "expired", startedAt = sessionEpoch(), source: ExpirySource = "auth") =>
      sessionTransition.end(() => finishSession(reason, startedAt, source)),
    [finishSession, sessionTransition],
  );
  const logout = useCallback(async () => {
    if (isTerminalApp()) return endSession("logged-out");
    setSigningOut(true);
    try {
      await endSession("logged-out");
    } catch {
      const { toast } = await import("sonner");
      toast.error("Sign-out could not finish. Check your connection and try again.");
    } finally {
      setSigningOut(false);
    }
  }, [endSession]);

  /** Idle lock / switch user: the person goes, the till stays registered. */
  const lock = useCallback(async () => {
    await endSession("locked");
  }, [endSession]);

  // Permission identity depends on account fields, never on refreshed bearer tokens.
  const accountId = session?.user?.id;
  const accountEmail = session?.user?.email;
  const accountRole = session?.user?.user_metadata?.role;
  const accountName = session?.user?.user_metadata?.full_name;
  const accountStore = session?.user?.user_metadata?.store_id;
  const accountStaffId = session?.user?.user_metadata?.user_id;

  // Resolved fresh from the staff list so a duty change applies immediately.
  const user = useMemo<PosUser | null>(() => {
    if (!terminalUser && appUser?.is_active === false) return null;
    // A PIN login already carries its verified role and permissions in
    // terminalUser. If the optional Supabase bearer is absent or still being
    // checked, keep using that proven terminal identity instead of replacing
    // it with a permission-empty provisional Auth user.
    const account = !terminalUser && centralAuthVerified && rolesReady && profileReady && accountId
      ? { email: accountEmail, user_metadata: { role: accountRole, full_name: accountName, store_id: accountStore, user_id: accountStaffId } }
      : null;
    if (!account) {
      if (!terminalUser) return null;
      // Local bootstrap / offline terminal session.
      // `role` is the stable database level; roleSlug also covers older
      // centrally-managed admin/supervisor role definitions during migration.
      const isLocalAdmin = terminalUser.role === "admin" || terminalUser.roleSlug === "admin";
      return {
        staffId: terminalUser.userCode,
        name: terminalUser.name,
        email: terminalUser.email,
        role: isLocalAdmin ? "admin" : "cashier",
        metaRole:
          terminalUser.role === "admin"
            ? "admin"
            : ((terminalUser.roleSlug as MetaRole | null | undefined) ??
              (terminalUser.role === "manager" ? "supervisor" : "cashier")),
        roles: [terminalUser.role],
        storeId: isLocalAdmin ? null : terminalUser.storeId,
        permissions: terminalUserPermissions(terminalUser),
      };
    }
    const email = account.email ?? "";
    const meta = account.user_metadata ?? {};
    const metaRole = appUser
      ? ((appUser.role_slug ?? fromDbRole(appUser.role)) as MetaRole)
      : (meta["role"] as MetaRole | undefined) ?? null;
    const isTrueAdmin =
      roles.includes("admin") ||
      appUser?.role === "admin" ||
      terminalUser?.role === "admin" ||
      terminalUser?.roleSlug === "admin";
    // Supervisors reach the same management screens as admins, but their
    // store scope is their own assignment (null = all stores).
    const isElevated =
      isTrueAdmin ||
      roles.includes("manager") ||
      appUser?.role === "manager" ||
      terminalUser?.role === "manager" ||
      terminalUser?.roleSlug === "supervisor";
    const found = email ? staff.find((s) => s.email && norm(s.email) === norm(email)) : undefined;
    const fallbackName = (meta["full_name"] as string | undefined) || email.split("@")[0] || "User";
    return {
      staffId:
        appUser?.user_id ??
        (meta["user_id"] as string | undefined) ??
        terminalUser?.userCode ??
        found?.staffId ??
        email,
      name: appUser?.full_name ?? terminalUser?.name ?? found?.name ?? fallbackName,
      email,
      role: isTrueAdmin ? "admin" : "cashier",
      metaRole,
      roles,
      storeId: isTrueAdmin
        ? null
        : isElevated
          ? profileStoreAssignment(appUser, meta["store_id"] as string | null | undefined)
          : profileStoreAssignment(appUser,
            (meta["store_id"] as string | null | undefined) ??
            terminalUser?.storeId ?? found?.storeId ?? null),
      permissions: isTrueAdmin
        ? { ...FULL_PERMISSIONS }
        : isElevated
          ? normalizePermissions(appUser?.permissions ?? null, "supervisor")
          : // public.app_users is the source of truth when the account has a row.
            normalizePermissions(
              Object.keys({
                ...(found?.permissions ?? {}),
                ...(appUser?.permissions ?? {}),
              }).length
                ? { ...(found?.permissions ?? {}), ...(appUser?.permissions ?? {}) }
                : null,
              fromDbRole(appUser?.role ?? null),
            ),
    };
  }, [accountId, accountEmail, accountRole, accountName, accountStore, accountStaffId, centralAuthVerified, rolesReady, profileReady, roles, staff, terminalUser, appUser]);

  // "Active" is simply the state of having somebody signed in; the other
  // states are set by the teardown that produced them.
  useEffect(() => {
    if (user) setSessionState("active");
  }, [user]);

  useEffect(() => {
    setActivityAudienceIdentity(
      user
        ? {
            userIds: [user.staffId, user.email, ...(appUser?.id ? [appUser.id] : [])].filter(Boolean),
            role: user.metaRole ?? user.roles[0] ?? user.role,
            storeId: readTerminalConfig()?.locationId?.trim() || user.storeId,
            allStores: appUser?.store_id === null && !readTerminalConfig()?.locationId?.trim(),
            terminalId: readTerminalConfig()?.tokenId ?? null,
            mayViewGeneralActivity:
              user.role === "admin" || user.permissions.can_view_audit_trail === true,
          }
        : null,
    );
    return () => setActivityAudienceIdentity(null);
  }, [user, appUser]);

  // Local, per-terminal record of who signed in today. Lets a shift opened by
  // one cashier be continued by another while still showing every user.
  useEffect(() => {
    if (!user) return;
    recordSignIn({
      staffId: user.staffId,
      name: user.name,
      role: user.metaRole ?? user.role,
    });
  }, [user]);

  // The server rejected our token (missing, stale or revoked): end the session
  // here rather than leaving a signed-out screen that still looks signed in.
  // Connectivity problems never reach this listener.
  useEffect(() => {
    return onSessionExpired((source) => {
      const startedAt = sessionEpoch();
      void (async () => {
        await endSession("expired", startedAt, source);
        if (!isCurrentEpoch(startedAt)) return;
        void import("sonner").then(({ toast }) =>
          toast.error("Session ended", {
            id: "pos-session-expired",
            description: "Your session or branch is no longer active. Please sign in again.",
          }),
        );
      })().catch(() => {
        // Best-effort teardown must not become an unhandled browser promise.
      });
    });
  }, [endSession]);

  // An account switched off by a manager must lose the till straight away, not
  // at the next sign-in. Re-checked on a timer and whenever the screen is
  // brought back into view; with no connection the check simply does not run.
  // Account details can finish loading while a status check is pending.
  // Use the latest teardown callback without restarting that check.
  const expireFromCheck = useEffectEvent((epoch: number, source: ExpirySource = "auth") =>
    endSession("expired", epoch, source));
  const centralUserId = session?.user?.id ?? null;
  const terminalUserCode = terminalUser?.userCode ?? null;
  useEffect(() => {
    if (!personSessionReady || typeof window === "undefined" || (!terminalUserCode && (!centralUserId || !centralAuthVerified))) return;
    const startedAt = sessionEpoch();
    const current = () => isCurrentEpoch(startedAt);
    let nativeProfile: string | null = null;
    const refresh = createPermissionRefresh({
      current,
      read: async () => {
        if (document.visibilityState === "hidden" || navigator.onLine === false) return null;
        const proof = await readCredentials();
        if (!current()) return null;
        const { readSessionPermissions } = await import("./session-permissions-client");
        const result = await readSessionPermissions({ data: proof, signal: AbortSignal.timeout(8_000) });
        if (!current()) return null;
        // Electron independently verifies the same proof in its main process.
        // Never pass a permission matrix from the renderer to native authority.
        const profileSignature = result.status === "ok" ? JSON.stringify(result.profile) : null;
        if (result.status === "ok" && isWindowsShell() && window.sqlAdmin?.adoptSession) {
          // The native grant expires while idle and a settings PIN unlock can
          // replace it. A matching web profile alone does not prove that the
          // main process still holds this verified POS session.
          const native = await window.sqlAdmin.adminStatus?.();
          if (profileSignature !== nativeProfile || !native?.unlocked || native.source !== "pos") {
            const adopted = await ensureDesktopPosSession(true, proof);
            if (!adopted.ok) return null;
            nativeProfile = profileSignature;
          }
        }
        return result;
      },
      apply: async (result) => {
        if (!result) return;
        if (result.status === "revoked" || result.status === "branch_changed") {
          notifySessionExpired(startedAt, "operator");
          return;
        }
        if (result.status !== "ok") return;
        const profile = normalizeUuidFields(result.profile);
        if (terminalUserCode) {
          // Never substitute the terminal's machine account for its PIN user.
          if (profile.user_id !== terminalUserCode) return;
          setTerminalUser((previous) => {
            if (!previous || previous.userCode !== terminalUserCode || !current()) return previous;
            const next = { ...previous, name: profile.full_name, email: profile.email,
              role: profile.role, roleSlug: profile.role_slug, storeId: profile.store_id,
              permissions: profile.permissions ?? {} };
            if (JSON.stringify(next) === JSON.stringify(previous)) return previous;
            try { window.sessionStorage.setItem(TERMINAL_KEY, JSON.stringify(next)); } catch { /* optional session mirror */ }
            return next;
          });
        } else {
          setAppUser((previous) => JSON.stringify(previous) === JSON.stringify(profile) ? previous : profile);
          setRoles((previous) => previous.length === 1 && previous[0] === profile.role ? previous : [profile.role]);
        }
      },
    });
    const check = () => { void refresh.refresh(); };
    const changed = (change: { table: string }) => {
      if (["app_users", "cashiers", "staff_roles", "user_roles"].includes(change.table)) check();
    };
    const offData = subscribeDataChange(changed);
    const offSettings = subscribeSettingsChange(changed);
    // Notifications give fast updates; polling covers missed events and devices
    // without a realtime subscription. Reconnect/resume checks run immediately.
    const timer = window.setInterval(check, 10_000);
    window.addEventListener("online", check);
    window.addEventListener("focus", check);
    window.addEventListener(APP_RESUME_EVENT, check);
    document.addEventListener("visibilitychange", check);
    check();
    return () => {
      refresh.stop(); offData(); offSettings(); window.clearInterval(timer);
      window.removeEventListener("online", check);
      window.removeEventListener("focus", check);
      window.removeEventListener(APP_RESUME_EVENT, check);
      document.removeEventListener("visibilitychange", check);
    };
  }, [terminalUserCode, centralUserId, centralAuthVerified, personSessionReady]);
  useEffect(() => {
    // A PIN/offline terminal user has no Supabase bearer. Its status is
    // enforced by the signed device session, not by an authenticated-only RPC.
    if (!centralUserId || !centralAuthVerified || typeof window === "undefined") return;
    let alive = true;
    const check = async (initial = false) => {
      if (document.visibilityState === "hidden") return;
      if (typeof navigator !== "undefined" && !navigator.onLine) return;
      const startedAt = sessionEpoch();
      try {
        const { data, error } = initial && !terminalUserCode
          ? await initialProfile(centralUserId, authClientGeneration)
          : await supabase.rpc("current_app_user");
        if (!alive || !isCurrentEpoch(startedAt) || error) return;
        const profile = (Array.isArray(data) ? data[0] : null) as Record<string, unknown> | null;
        if (profile && profile["is_active"] === false) {
          await expireFromCheck(startedAt, "operator");
          if (!isCurrentEpoch(startedAt)) return;
          void import("sonner").then(({ toast }) =>
            toast.error("Account deactivated", {
              id: "pos-account-deactivated",
              description: "This account has been switched off. Please contact an administrator.",
            }),
          );
        }
      } catch {
        /* advisory only — the row rules still guard every write */
      }
    };
    // Staff activation was just checked by the profile effect above. Keep
    // independent terminal checks and every subsequent revalidation fresh.
    if (terminalUserCode || isTerminalApp()) void check(true);
    const recheck = () => void check();
    const timer = window.setInterval(recheck, 60_000);
    document.addEventListener("visibilitychange", recheck);
    return () => {
      alive = false;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", recheck);
    };
  }, [centralUserId, centralAuthVerified, terminalUserCode, authClientGeneration, initialProfile]);

  // Boot / resume check: before the dashboard trusts what it has, ask the
  // server whether this device's token is still live and its branch still
  // exists. Only a definite refusal signs anyone out — offline stays working.
  useEffect(() => {
    if (typeof window === "undefined") return;
    if (!authReady) return;
    if (!authEnabled) {
      setPersonSessionReady(true);
      return;
    }
    let alive = true;
    let checking = false;
    const check = async () => {
      if (document.visibilityState === "hidden") return;
      if (typeof navigator !== "undefined" && navigator.onLine === false) {
        setPersonSessionReady(true);
        return;
      }
      if (checking) return;
      checking = true;
      const startedAt = sessionEpoch();
      try {
        // Supabase normally refreshes in the background. Mobile operating
        // systems suspend timers, so validate explicitly after a foreground
        // resume; a definite token refusal expires the login, while a network
        // or server failure leaves the user's work and session untouched.
        const authCheck = await validateCentralAuthSession(true);
        if (!alive || !isCurrentEpoch(startedAt)) return;
        const resumedProof = resumedAuthProof(authCheck, centralSessionVerifiedRef.current, operatorAuthId.current);
        if (resumedProof) {
          centralSessionVerifiedRef.current = resumedProof.verified;
          setCentralSessionVerified(resumedProof.verified, resumedProof.accessToken);
        }
        if (authCheck.state === "rejected") {
          // Remove a rejected secondary Auth session even when a separate POS
          // person session remains valid. Otherwise every resume retries the
          // same dead JWT and its settings/data readers keep failing.
          await discardRejectedExternalAuthSession();
          if (!alive || !isCurrentEpoch(startedAt)) return;
        }
        const creds = await readCredentials();
        const hasIndependentPosProof = Boolean(
          creds.sessionToken || creds.cashierToken || creds.terminalToken,
        );
        // A cashier PIN login can coexist with a secondary Supabase Auth
        // session. If that browser token expires, keep the proven POS session
        // and let the server validate its revocable device/cashier proof below.
        if (authCheck.state === "rejected" && !hasIndependentPosProof) {
          await expireFromCheck(startedAt);
          return;
        }
        if (!creds.sessionToken && !creds.cashierToken && !creds.terminalToken && !creds.accessToken) return;
        const { verifySession } = await import("@/lib/session-verify-client");
        const res = await verifySession({ data: creds, signal: AbortSignal.timeout(8_000) });
        if (!alive || res.ok || !isCurrentEpoch(startedAt)) return;
        if (res.reason === "revoked" || res.reason === "branch_missing") {
          await expireFromCheck(startedAt, "operator");
        }
      } catch {
        /* a failed check is a connectivity problem, never a sign-out */
      } finally {
        checking = false;
        if (alive) setPersonSessionReady(true);
      }
    };
    void check();
    const onVisible = () => void check();
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", onVisible);
    window.addEventListener("online", onVisible);
    window.addEventListener(APP_RESUME_EVENT, onVisible);
    return () => {
      alive = false;
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", onVisible);
      window.removeEventListener("online", onVisible);
      window.removeEventListener(APP_RESUME_EVENT, onVisible);
    };
  }, [centralUserId, centralAuthVerified, terminalUserCode, authClientGeneration, authReady, authEnabled, setCentralSessionVerified]);

  const isWarehouse =
    user?.role !== "admin" &&
    (terminalUser?.roleSlug === "warehouse" ||
      (!!session?.user &&
        !terminalUser?.cashierId &&
        (appUser?.role === "staff" ||
          (session.user.user_metadata?.["role"] as string | undefined) === "warehouse")));

  // Branch this PC is registered to. A terminal is bound to one store, so
  // whoever signs in here trades in that branch — a staff member assigned
  // elsewhere can no longer pull another branch's data from this till.
  const [terminalStoreId, setTerminalStoreId] = useState<string | null>(null);
  const [terminalStoreName, setTerminalStoreName] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    const read = async () => {
      const config = readTerminalConfig() ?? (await hydrateTerminalConfig());
      if (!alive) return;
      // Persist the terminal's branch so every sign-in on this device inherits
      // it, even before the store directory or the user's record arrives.
      bindTerminalBranch(config?.locationId, config?.locationName);
      setTerminalStoreId(config?.locationId?.trim() || null);
      setTerminalStoreName(config?.locationName?.trim() || null);
      markStartupStage("terminal");
    };
    void read();
    return () => {
      alive = false;
    };
  }, [user?.staffId]);

  // Local PIN sign-in and its SQL-backed authority do not depend on a cloud
  // bearer. Never expose an unverified cloud user through this fast path.
  // The existing cloud checks continue and still enforce definitive revocations.
  const localSignInReady = localStartupAuthReady(localStartupReady, !!userId, !!terminalUser, localPinReady);
  const ready = localSignInReady || (authReady && personSessionReady && (!!terminalUser || !userId || (rolesReady && profileReady)));
  useEffect(() => {
    setSessionStartupPending(!ready);
    return () => setSessionStartupPending(true);
  }, [ready]);

  const can = useCallback((flag: PermissionFlag) => hasPermission(user, flag), [user]);

  const value = useMemo<AuthCtx>(
    () => ({
      ready,
      user,
      isAdmin: user?.role === "admin",
      isSupervisor:
        user?.metaRole === "supervisor" ||
        user?.roles.includes("manager") === true ||
        appUser?.role === "manager" ||
        user?.role === "admin",
      terminalStoreId,
      terminalStoreName,
      // A registered till is pinned to its own branch for everyone, including
      // admins. Unbound browsers keep the old rule.
      canSwitchStores:
        !terminalStoreId && !!user && !user.storeId && (user.role === "admin" || user.metaRole === "supervisor" || user.roles.includes("manager") || appUser?.role === "manager" || isWarehouse),
      isCashier:
        !isWarehouse &&
        !!user &&
        user.role !== "admin" &&
        user.metaRole !== "supervisor" &&
        appUser?.role !== "manager" &&
        !user.roles.includes("manager"),
      isWarehouse,
      authUserId: centralAuthVerified ? userId : null,
      terminalUser,
      appUser,
      can,
      staff,
      addStaff,
      updateStaff,
      removeStaff,
      login,
      cashierLogin,
      logout,
      lock,
      sessionState,
    }),
    [
      ready,
      user,
      can,
      userId,
      centralAuthVerified,
      terminalStoreId,
      terminalStoreName,
      terminalUser,
      appUser,
      isWarehouse,
      staff,
      addStaff,
      updateStaff,
      removeStaff,
      login,
      cashierLogin,
      logout,
      lock,
      sessionState,
    ],
  );

  return <AuthContext.Provider value={value}>
    {children}
    {signingOut && <SignOutProgress />}
  </AuthContext.Provider>;
}

// Keep the register mounted while its draft is being secured. A native modal
// blocks keyboard, pointer and portal interactions, including a second login.
function SignOutProgress() {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const node = dialog.current;
    node?.showModal();
    return () => node?.close();
  }, []);
  return <dialog ref={dialog} aria-label="Signing out" onCancel={event => event.preventDefault()}
    className="m-auto rounded-xl bg-background px-6 py-5 text-foreground shadow-lg backdrop:bg-background/95">
    <p role="status" className="text-sm font-medium">Signing out…</p>
    <div aria-hidden className="mt-3 h-1 rounded-full bg-primary motion-safe:animate-pulse" />
  </dialog>;
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used inside AuthProvider");
  return ctx;
}

/** Non-throwing variant for providers that must degrade instead of crash. */
export function useAuthOptional(): AuthCtx | null {
  return useContext(AuthContext);
}
