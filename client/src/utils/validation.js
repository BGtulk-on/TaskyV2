export function validateUsername(u) {
  if (typeof u !== 'string') return 'Invalid username'
  const trimmed = u.trim()
  if (trimmed.length < 1 || trimmed.length > 10) {
    return 'Username must be 1-10 characters'
  }
  return null
}

export function validatePassword(p) {
  if (typeof p !== 'string' || p.length < 8) {
    return 'Password must be at least 8 characters'
  }
  if (!/[A-Z]/.test(p)) return 'Password needs an uppercase letter'
  if (!/[a-z]/.test(p)) return 'Password needs a lowercase letter'
  if (!/[0-9]/.test(p)) return 'Password needs a number'
  if (!/[^A-Za-z0-9]/.test(p)) return 'Password needs a special symbol'
  return null
}

export function validateEmail(e) {
  if (typeof e !== 'string') return 'Invalid email format'
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e.trim())) {
    return 'Invalid email format'
  }
  return null
}
