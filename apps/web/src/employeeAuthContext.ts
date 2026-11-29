import { createContext, useContext } from 'react'

export interface Employee {
  id: number
  username: string
  displayName: string
  role: 'admin' | 'cashier'
}

export interface AuthValue {
  employee: Employee
  sessionToken: string
  logout: () => Promise<void>
}

export const AuthContext = createContext<AuthValue | null>(null)

export function useEmployeeAuth() {
  const value = useContext(AuthContext)
  if (!value) throw new Error('useEmployeeAuth must be used within AuthGate')
  return value
}
