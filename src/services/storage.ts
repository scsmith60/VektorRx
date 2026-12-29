/**
 * localStorage fallback layer. Used for:
 *  - UI preferences (always)
 *  - Quieted states, quiet rules and contract staging while in demo mode (until the backend is wired)
 * When Supabase is configured those mutations go to Postgres instead and only prefs stay local.
 */
import type { AppUser, IgnoreCategory, PriceConversionRule, QuietRule, StagingAuditRecord, StagingStatus, SyncSchedule, Timeframe } from '../types'
import type { QuietState } from '../lib/quiet'

const NS = 'vektorrx.v1.'

function read<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(NS + key)
    return raw ? (JSON.parse(raw) as T) : fallback
  } catch {
    return fallback
  }
}

function write<T>(key: string, value: T): void {
  try {
    localStorage.setItem(NS + key, JSON.stringify(value))
  } catch {
    /* storage full / blocked - degrade silently, state still lives in memory for the session */
  }
}

export type MainTab = 'overview' | 'exceptions' | 'reconciliation' | 'contracts' | 'highlights' | 'query' | 'admin'

export type ThemeMode = 'dark' | 'light'

export interface UiPrefs {
  timeframe: Timeframe
  /** false = "Active Exceptions Only", true = "Show Quieted Lines" inline. */
  showQuieted: boolean
  tab: MainTab
  theme: ThemeMode
}

export const DEFAULT_PREFS: UiPrefs = { timeframe: 'WEEK', showQuieted: false, tab: 'overview', theme: 'dark' }

export const prefsStore = {
  get: (): UiPrefs => ({ ...DEFAULT_PREFS, ...read<Partial<UiPrefs>>('prefs', {}) }),
  set: (p: UiPrefs) => write('prefs', p),
}

/** `null` = the user explicitly restored a line (so seeded / rule-based quiets don't re-apply). */
export type QuietOverrides = Record<string, QuietState | null>

export const demoStore = {
  quietOverrides: {
    get: () => read<QuietOverrides>('demo.quietOverrides', {}),
    set: (v: QuietOverrides) => write('demo.quietOverrides', v),
  },
  rules: {
    get: () => read<QuietRule[] | null>('demo.rules', null),
    set: (v: QuietRule[]) => write('demo.rules', v),
  },
  priceConversions: {
    get: () => read<PriceConversionRule[] | null>('demo.priceConversions', null),
    set: (v: PriceConversionRule[]) => write('demo.priceConversions', v),
  },
  staging: {
    get: () => read<Record<string, { status: StagingStatus; by: string; at: string; ignoreReason?: string; ignoreCategory?: IgnoreCategory; stagingReason?: string; ignoredLineCount?: number }>>('demo.staging', {}),
    set: (v: Record<string, { status: StagingStatus; by: string; at: string; ignoreReason?: string; ignoreCategory?: IgnoreCategory; stagingReason?: string; ignoredLineCount?: number }>) => write('demo.staging', v),
  },
  stagingAudit: {
    get: () => read<Record<string, StagingAuditRecord[]>>('demo.stagingAudit', {}),
    set: (v: Record<string, StagingAuditRecord[]>) => write('demo.stagingAudit', v),
  },
  lastSync: {
    get: () => read<string | null>('demo.lastSync', null),
    set: (v: string) => write('demo.lastSync', v),
  },
  schedule: {
    get: () => read<SyncSchedule | null>('demo.schedule', null),
    set: (v: SyncSchedule) => write('demo.schedule', v),
  },
  session: {
    get: () => read<AppUser | null>('demo.session', null),
    set: (v: AppUser | null) => write('demo.session', v),
  },
  /** Users created via Admin > Create user in demo mode (incl. their demo password). */
  createdUsers: {
    get: () => read<DemoCreatedUser[]>('demo.createdUsers', []),
    set: (v: DemoCreatedUser[]) => write('demo.createdUsers', v),
  },
  /** Role/active overrides for the built-in demo accounts. */
  userOverrides: {
    get: () => read<Record<string, { role?: AppUser['role']; isActive?: boolean }>>('demo.userOverrides', {}),
    set: (v: Record<string, { role?: AppUser['role']; isActive?: boolean }>) => write('demo.userOverrides', v),
  },
  /** Password overrides for demo accounts (set via Change Password in demo mode). */
  passwordOverrides: {
    get: () => read<Record<string, string>>('demo.passwordOverrides', {}),
    set: (v: Record<string, string>) => write('demo.passwordOverrides', v),
  },
}

export interface DemoCreatedUser extends AppUser {
  password: string
  isActive: boolean
  createdAt: string
}
