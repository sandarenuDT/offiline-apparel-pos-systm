import { useCallback, useEffect, useMemo, useState, type FormEvent, type ReactNode } from 'react'
import './AuthGate.css'
import { AuthContext, type Employee } from './employeeAuthContext'
const API_URL = (import.meta.env.VITE_API_URL as string | undefined) ?? ''
const VERIFIER_KEY = 'darimac_offline_employee'

interface OfflineVerifier {
  employee: Employee
  username: string
  salt: string
  hash: string
  sessionToken: string
  expiresAt: number
}

function isOfflineVerifier(value: unknown): value is OfflineVerifier {
  if (!value || typeof value !== 'object') return false
  const verifier = value as Partial<OfflineVerifier>
  return typeof verifier.username === 'string'
    && typeof verifier.salt === 'string'
    && typeof verifier.hash === 'string'
    && typeof verifier.sessionToken === 'string'
    && typeof verifier.expiresAt === 'number'
    && Boolean(verifier.employee)
}

function readOfflineVerifiers(): Record<string, OfflineVerifier> {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(VERIFIER_KEY) ?? '{}')
    if (isOfflineVerifier(saved)) return { [saved.username.toLowerCase()]: saved }
    if (!saved || typeof saved !== 'object' || Array.isArray(saved)) return {}
    return Object.fromEntries(Object.entries(saved)
      .filter((entry): entry is [string, OfflineVerifier] => isOfflineVerifier(entry[1])))
  } catch {
    return {}
  }
}

async function deriveVerifier(password: string, salt: string) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits'])
  const bits = await crypto.subtle.deriveBits({
    name: 'PBKDF2',
    salt: Uint8Array.from(salt.match(/.{2}/g) ?? [], (byte) => Number.parseInt(byte, 16)),
    iterations: 210_000,
    hash: 'SHA-256',
  }, key, 256)
  return Array.from(new Uint8Array(bits), (byte) => byte.toString(16).padStart(2, '0')).join('')
}

export function AuthGate({ children }: { children: ReactNode }) {
  const [apiUrl, setApiUrl] = useState(() => localStorage.getItem('darimac_api') ?? API_URL)
  const [deviceToken, setDeviceToken] = useState(() => localStorage.getItem('darimac_token') ?? '')
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [displayName, setDisplayName] = useState('')
  const [register, setRegister] = useState<{ store: { name: string }; device: { code: string }; bootstrapAllowed: boolean } | null>(null)
  const [active, setActive] = useState<{ employee: Employee; sessionToken: string } | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [offline, setOffline] = useState(!navigator.onLine)
  const [restoring, setRestoring] = useState(() => Boolean(
    localStorage.getItem('darimac_employee_session') && localStorage.getItem('darimac_token') && navigator.onLine,
  ))
  const baseUrl = apiUrl.trim().replace(/\/+$/, '')

  useEffect(() => {
    const online = () => setOffline(false)
    const offline = () => setOffline(true)
    window.addEventListener('online', online)
    window.addEventListener('offline', offline)
    return () => {
      window.removeEventListener('online', online)
      window.removeEventListener('offline', offline)
    }
  }, [])

  useEffect(() => {
    const token = localStorage.getItem('darimac_employee_session')
    if (!token || !deviceToken || offline) return
    let cancelled = false
    void fetch(`${baseUrl}/api/auth/me`, {
      headers: { Authorization: `Bearer ${deviceToken}`, 'X-Employee-Session': token },
    }).then(async (response) => {
      const body = await response.json()
      if (!response.ok) throw new Error(body.error ?? 'Session expired')
      if (!cancelled) setActive({ employee: body.employee, sessionToken: token })
    }).catch((error: unknown) => {
      if (!cancelled && !(error instanceof TypeError)) {
        localStorage.removeItem('darimac_employee_session')
        setError('Your employee session expired. Sign in again to continue.')
      }
    }).finally(() => {
      if (!cancelled) setRestoring(false)
    })
    return () => { cancelled = true }
  }, [baseUrl, deviceToken, offline])

  const checkRegister = useCallback(async () => {
    if (!deviceToken.trim()) throw new Error('Enter the device token issued for this register.')
    const response = await fetch(`${baseUrl}/api/auth/status`, {
      headers: { Authorization: `Bearer ${deviceToken.trim()}` },
    })
    const body = await response.json()
    if (!response.ok) throw new Error(body.error ?? 'Could not identify this register.')
    setRegister(body)
    localStorage.setItem('darimac_api', baseUrl)
    localStorage.setItem('darimac_token', deviceToken.trim())
    return body as typeof register
  }, [baseUrl, deviceToken])

  const identifyRegister = async () => {
    setError('')
    setBusy(true)
    try {
      await checkRegister()
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not identify this register.')
    } finally {
      setBusy(false)
    }
  }

  const cacheOfflineVerifier = async (employee: Employee, sessionToken: string, expiresAt: string) => {
    const salt = crypto.getRandomValues(new Uint8Array(16))
    const saltHex = Array.from(salt, (byte) => byte.toString(16).padStart(2, '0')).join('')
    const hash = await deriveVerifier(password, saltHex)
    const verifier: OfflineVerifier = {
      employee,
      username: employee.username,
      salt: saltHex,
      hash,
      sessionToken,
      expiresAt: new Date(expiresAt).getTime(),
    }
    localStorage.setItem(VERIFIER_KEY, JSON.stringify({
      ...readOfflineVerifiers(),
      [employee.username.toLowerCase()]: verifier,
    }))
  }

  const authenticate = async (event: FormEvent) => {
    event.preventDefault()
    setError('')
    setBusy(true)
    try {
      let state = register
      if (!state && navigator.onLine) {
        state = await checkRegister()
        if (state?.bootstrapAllowed) {
          setPassword('')
          return
        }
      }
      if (navigator.onLine && state) {
        const path = state.bootstrapAllowed ? '/api/auth/bootstrap' : '/api/auth/login'
        if (state.bootstrapAllowed && !displayName.trim()) throw new Error('Enter the administrator display name to set up this register.')
        const response = await fetch(`${baseUrl}${path}`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${deviceToken.trim()}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ username: username.trim(), password, ...(state.bootstrapAllowed ? { displayName: displayName.trim() } : {}) }),
        })
        const body = await response.json()
        if (!response.ok) throw new Error(body.error === 'invalid_credentials' ? 'Username or password is incorrect.' : body.error ?? 'Sign in failed.')
        localStorage.setItem('darimac_api', baseUrl)
        localStorage.setItem('darimac_token', deviceToken.trim())
        localStorage.setItem('darimac_employee_session', body.sessionToken)
        localStorage.setItem('darimac_cashier', body.employee.displayName)
        setActive({ employee: body.employee, sessionToken: body.sessionToken })
        try {
          await cacheOfflineVerifier(body.employee, body.sessionToken, body.expiresAt)
        } catch {
          setError('Signed in, but this browser cannot save offline login credentials.')
        }
        return
      }

      const cached = readOfflineVerifiers()[username.trim().toLowerCase()]
      if (!cached) throw new Error('Offline login is available only for employees who have signed in on this register before.')
      if (cached.expiresAt <= Date.now()) throw new Error('Offline login authorization has expired. Connect and sign in again.')
      const calculated = await deriveVerifier(password, cached.salt)
      if (calculated !== cached.hash) throw new Error('Username or password is incorrect.')
      localStorage.setItem('darimac_employee_session', cached.sessionToken)
      localStorage.setItem('darimac_cashier', cached.employee.displayName)
      setActive({ employee: cached.employee, sessionToken: cached.sessionToken })
      setError('')
    } catch (reason) {
      if (reason instanceof TypeError) {
        try {
          const cached = readOfflineVerifiers()[username.trim().toLowerCase()]
          if (!cached) throw new Error('Offline login is available only for employees who have signed in on this register before.', { cause: reason })
          if (cached.expiresAt <= Date.now()) throw new Error('Offline login authorization has expired. Connect and sign in again.', { cause: reason })
          if (await deriveVerifier(password, cached.salt) !== cached.hash) throw new Error('Username or password is incorrect.', { cause: reason })
          localStorage.setItem('darimac_employee_session', cached.sessionToken)
          setActive({ employee: cached.employee, sessionToken: cached.sessionToken })
        } catch (offlineError) {
          setError(offlineError instanceof Error ? offlineError.message : 'Offline sign in failed.')
        }
      } else {
        setError(reason instanceof Error ? reason.message : 'Sign in failed.')
      }
    } finally {
      setBusy(false)
    }
  }

  const logout = useCallback(async () => {
    const sessionToken = active?.sessionToken
    let logoutFailure: Error | null = null
    if (sessionToken && navigator.onLine && deviceToken) {
      try {
        const response = await fetch(`${baseUrl}/api/auth/logout`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${deviceToken}`, 'X-Employee-Session': sessionToken },
        })
        if (!response.ok) logoutFailure = new Error('Could not revoke the server session. It will expire automatically.')
      } catch (error) {
        logoutFailure = new Error('Could not revoke the server session. It will expire automatically.', { cause: error })
      }
    }
    localStorage.removeItem('darimac_employee_session')
    localStorage.removeItem('darimac_cashier')
    setActive(null)
    setRegister(null)
    setPassword('')
    setError('')
    if (logoutFailure) throw logoutFailure
  }, [active, baseUrl, deviceToken])

  const value = useMemo(() => active ? { ...active, logout } : null, [active, logout])
  if (value) return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>

  return <main className="login-screen">
    <section className="login-card">
      <div className="login-brand"><span className="login-brand-mark">D</span><div><strong>DARIMAC</strong><small>POINT OF SALE</small></div></div>
      <div className="login-heading"><span className="login-eyebrow">{register?.store.name ?? 'SECURE REGISTER ACCESS'}</span><h1>{register?.bootstrapAllowed ? 'Set up your store' : 'Welcome back'}</h1><p>{register?.bootstrapAllowed ? 'Create the first administrator account to get started.' : 'Sign in with your employee account to continue.'}</p></div>
      <form className="login-form" onSubmit={(event) => void authenticate(event)}>
        {!register && <><label>API server address<input value={apiUrl} onChange={(event) => setApiUrl(event.target.value)} placeholder="Leave blank to use this host"/></label><label>Device token<input type="password" autoComplete="off" value={deviceToken} onChange={(event) => setDeviceToken(event.target.value)} required/></label><button className="identify-register" type="button" onClick={() => void identifyRegister()} disabled={busy || !deviceToken.trim()}>{busy ? 'Checking register…' : 'Identify register'}</button></>}
        {register && <div className="register-chip">Register {register.device.code} · {register.store.name}</div>}
        {register?.bootstrapAllowed && <label>Administrator name<input value={displayName} onChange={(event) => setDisplayName(event.target.value)} autoComplete="name" required/></label>}
        <label>Employee username<input value={username} onChange={(event) => setUsername(event.target.value)} autoComplete="username" required/></label>
        <label>Password<input type="password" value={password} onChange={(event) => setPassword(event.target.value)} autoComplete="current-password" minLength={register?.bootstrapAllowed ? 12 : 1} required/></label>
        {register?.bootstrapAllowed && <small className="password-hint">Use at least 12 characters for the first administrator password.</small>}
        {error && <div className="login-error" role="alert">{error}</div>}
        <button className="login-submit" type="submit" disabled={busy || restoring}>{busy ? 'Signing in…' : register?.bootstrapAllowed ? 'Create administrator account' : 'Sign in'}</button>
      </form>
      <div className={`login-connectivity ${offline ? 'offline' : ''}`}><i/>{offline ? 'Offline · previously authorized employees only' : register ? `Connected · Register ${register.device.code}` : 'Device token required to identify this register'}</div>
      {register && <button className="change-register" onClick={() => setRegister(null)}>Change register or API settings</button>}
      <footer>Employee access is protected by your store administrator.</footer>
    </section>
  </main>
}
