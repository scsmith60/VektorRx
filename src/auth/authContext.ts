import { createContext } from 'react'
import type { AppUser } from '../types'
import type { Permissions } from './roles'

export interface AuthContextValue {
  user: AppUser | null
  loading: boolean
  permissions: Permissions
  signIn: (email: string, password: string) => Promise<void>
  signOut: () => Promise<void>
  changePassword: (currentPassword: string, nextPassword: string) => Promise<void>
}

export const AuthContext = createContext<AuthContextValue | null>(null)
