import { useCallback, useEffect, useState } from 'react'

interface EmployeeRow {
  id: number
  username: string
  displayName: string
  role: 'admin' | 'cashier'
  isActive: boolean
  createdAt: string
}

interface EmployeeDraft {
  username: string
  displayName: string
  password: string
  role: 'admin' | 'cashier'
}

export function EmployeeManager({ authFetch, onError }: {
  authFetch: (path: string, init?: RequestInit) => Promise<unknown>
  onError: (message: string) => void
}) {
  const [employees, setEmployees] = useState<EmployeeRow[]>([])
  const [busy, setBusy] = useState(false)
  const [draft, setDraft] = useState<EmployeeDraft>({ username: '', displayName: '', password: '', role: 'cashier' })
  const [resetPasswords, setResetPasswords] = useState<Record<number, string>>({})
  const load = useCallback(async () => {
    try {
      const result = await authFetch('/api/auth/employees') as { employees: EmployeeRow[] }
      setEmployees(result.employees)
    } catch (error) {
      onError(error instanceof Error ? error.message : 'Unable to load employee accounts.')
    }
  }, [authFetch, onError])

  useEffect(() => {
    const timer = window.setTimeout(() => { void load() }, 0)
    return () => window.clearTimeout(timer)
  }, [load])

  const create = async () => {
    setBusy(true)
    try {
      await authFetch('/api/auth/employees', {
        method: 'POST',
        body: JSON.stringify({ ...draft, username: draft.username.trim(), displayName: draft.displayName.trim() }),
      })
      setDraft({ username: '', displayName: '', password: '', role: 'cashier' })
      await load()
    } catch (error) {
      onError(error instanceof Error ? error.message : 'Unable to create employee.')
    } finally {
      setBusy(false)
    }
  }

  const patchEmployee = async (id: number, patch: Record<string, unknown>) => {
    setBusy(true)
    try {
      await authFetch(`/api/auth/employees/${id}`, { method: 'PATCH', body: JSON.stringify(patch) })
      setResetPasswords((current) => ({ ...current, [id]: '' }))
      await load()
    } catch (error) {
      onError(error instanceof Error ? error.message : 'Unable to update employee.')
    } finally {
      setBusy(false)
    }
  }

  return <div className="employee-management">
    <div className="table-card employee-table"><table><thead><tr><th>Employee</th><th>Username</th><th>Role</th><th>Status</th><th>Account actions</th></tr></thead><tbody>
      {employees.map((employee) => <tr key={employee.id}>
        <td><strong>{employee.displayName}</strong></td><td>{employee.username}</td>
        <td><select value={employee.role} disabled={busy} onChange={(event) => void patchEmployee(employee.id, { role: event.target.value })}><option value="cashier">Cashier</option><option value="admin">Admin</option></select></td>
        <td><span className={`status-badge ${employee.isActive ? '' : 'warning'}`}>{employee.isActive ? 'Active' : 'Inactive'}</span></td>
        <td><div className="employee-actions"><button className="secondary" disabled={busy} onClick={() => void patchEmployee(employee.id, { isActive: !employee.isActive })}>{employee.isActive ? 'Deactivate' : 'Reactivate'}</button><input type="password" minLength={12} value={resetPasswords[employee.id] ?? ''} onChange={(event) => setResetPasswords((current) => ({ ...current, [employee.id]: event.target.value }))} placeholder="New password" aria-label={`New password for ${employee.displayName}`}/><button className="text-button" disabled={busy || (resetPasswords[employee.id] ?? '').length < 12} onClick={() => void patchEmployee(employee.id, { password: resetPasswords[employee.id] })}>Reset</button></div></td>
      </tr>)}
      {!employees.length && <tr><td colSpan={5} className="table-empty">No employee accounts found.</td></tr>}
    </tbody></table></div>
    <section className="employee-create"><div><h2>Add employee</h2><p>Passwords must contain at least 12 characters.</p></div>
      <label>Display name<input value={draft.displayName} onChange={(event) => setDraft({ ...draft, displayName: event.target.value })}/></label>
      <label>Username<input value={draft.username} onChange={(event) => setDraft({ ...draft, username: event.target.value })} autoComplete="off"/></label>
      <label>Temporary password<input type="password" minLength={12} value={draft.password} onChange={(event) => setDraft({ ...draft, password: event.target.value })} autoComplete="new-password"/></label>
      <label>Role<select value={draft.role} onChange={(event) => setDraft({ ...draft, role: event.target.value as EmployeeDraft['role'] })}><option value="cashier">Cashier</option><option value="admin">Admin</option></select></label>
      <button className="primary" disabled={busy || !draft.displayName.trim() || !draft.username.trim() || draft.password.length < 12} onClick={() => void create()}>{busy ? 'Saving…' : 'Create employee'}</button>
    </section>
  </div>
}
