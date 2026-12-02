import type { AppRole } from '../types'

export const ROLE_LABELS: Record<AppRole, string> = {
  admin: 'Admin',
  manager: 'Manager',
  analyst: 'Analyst',
  viewer: 'Viewer',
}

export const ROLE_DESCRIPTIONS: Record<AppRole, string> = {
  admin: 'Everything, plus user access management',
  manager: 'Analyst + quiet rules, SAP/EDI sync trigger',
  analyst: 'Quiet / restore lines, stage contracts, Query Center',
  viewer: 'Read-only dashboards',
}

const RANK: Record<AppRole, number> = { viewer: 0, analyst: 1, manager: 2, admin: 3 }

export const atLeast = (role: AppRole, min: AppRole) => RANK[role] >= RANK[min]

/**
 * UI capability map. These only hide controls - the authoritative checks are the RLS policies and
 * triggers in supabase/migrations (the same thresholds), so a tampered client still cannot write.
 */
export function permissionsFor(role: AppRole) {
  return {
    canQuiet: atLeast(role, 'analyst'),
    canStage: atLeast(role, 'analyst'),
    canQuery: atLeast(role, 'analyst'),
    canManageRules: atLeast(role, 'manager'),
    canSync: atLeast(role, 'manager'),
    canAdmin: role === 'admin',
  }
}

export type Permissions = ReturnType<typeof permissionsFor>
