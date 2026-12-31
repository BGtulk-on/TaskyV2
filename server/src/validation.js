const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const HTTP_URL_RE = /^https?:\/\/\S+$/i
const DATA_IMAGE_RE = /^data:image\/(png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=]+$/i
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/
const ALLOWED_PRIORITIES = new Set(['', 'High', 'Medium', 'Low'])
const ALLOWED_DETAIL_FIELDS = new Set([
    'name',
    'description',
    'start_date',
    'end_date',
    'assigned_to',
    'links',
    'notes',
    'priority'
])

const MAX_PROFILE_PIC_URL_LEN = 2048
const MAX_PROFILE_PIC_DATA_LEN = 350000

function parsePositiveInt(value) {
    if (typeof value === 'number') {
        return Number.isSafeInteger(value) && value > 0 ? value : null
    }
    if (typeof value === 'string' && /^\d+$/.test(value.trim())) {
        const num = Number(value.trim())
        return Number.isSafeInteger(num) && num > 0 ? num : null
    }
    return null
}

function coerceFlag(value) {
    if (value === 0 || value === '0' || value === false || value === 'false' || value === null || value === undefined) {
        return 0
    }
    return value ? 1 : 0
}

function validateUsername(username) {
    if (typeof username !== 'string') {
        return { error: 'Username is required' }
    }
    const trimmed = username.trim()
    if (trimmed.length === 0) {
        return { error: 'Username is required' }
    }
    if (trimmed.length > 10) {
        return { error: 'Username too long (max 10)' }
    }
    return { value: trimmed }
}

function validateEmail(email) {
    if (typeof email !== 'string') {
        return { error: 'Invalid email format' }
    }
    const trimmed = email.trim()
    if (!trimmed || trimmed.length > 254 || !EMAIL_RE.test(trimmed)) {
        return { error: 'Invalid email format' }
    }
    return { value: trimmed }
}

function validatePassword(password) {
    if (typeof password !== 'string' || password.length < 8) {
        return { error: 'Password must be at least 8 characters' }
    }
    if (!/[A-Z]/.test(password)) {
        return { error: 'Password must include an uppercase letter' }
    }
    if (!/[a-z]/.test(password)) {
        return { error: 'Password must include a lowercase letter' }
    }
    if (!/[0-9]/.test(password)) {
        return { error: 'Password must include a digit' }
    }
    if (!/[^A-Za-z0-9]/.test(password)) {
        return { error: 'Password must include a special character' }
    }
    return { value: password }
}

function validateProfilePic(profilePic) {
    if (profilePic === undefined) {
        return { omitted: true, value: undefined }
    }
    if (profilePic === null || profilePic === '') {
        return { omitted: false, value: null }
    }
    if (typeof profilePic !== 'string') {
        return { error: 'Invalid profile picture' }
    }
    const trimmed = profilePic.trim()
    if (!trimmed) {
        return { omitted: false, value: null }
    }
    if (HTTP_URL_RE.test(trimmed)) {
        if (trimmed.length > MAX_PROFILE_PIC_URL_LEN) {
            return { error: 'Profile picture URL too long (max 2048 characters)' }
        }
        return { omitted: false, value: trimmed }
    }
    if (DATA_IMAGE_RE.test(trimmed)) {
        if (trimmed.length > MAX_PROFILE_PIC_DATA_LEN) {
            return { error: 'Profile picture too large (max ~256 KB)' }
        }
        return { omitted: false, value: trimmed }
    }
    return { error: 'Profile picture must be an http(s) URL or valid image data URI' }
}

function validateTaskName(name) {
    if (typeof name !== 'string') {
        return { error: 'Name required' }
    }
    const trimmed = name.trim()
    if (trimmed.length === 0) {
        return { error: 'Name required' }
    }
    if (trimmed.length > 50) {
        return { error: 'Name too long (max 50)' }
    }
    return { value: trimmed }
}

function validateAssignedTo(assignedTo) {
    if (assignedTo === undefined || assignedTo === null) {
        return { value: '' }
    }
    if (typeof assignedTo !== 'string') {
        return { error: 'Invalid assigned_to value' }
    }
    if (assignedTo.length > 500) {
        return { error: 'Assigned to too long (max 500)' }
    }
    return { value: assignedTo }
}

function isValidIsoDate(value) {
    const match = DATE_RE.exec(value)
    if (!match) return false
    const year = Number(match[1])
    const month = Number(match[2])
    const day = Number(match[3])
    const d = new Date(Date.UTC(year, month - 1, day))
    return (
        d.getUTCFullYear() === year &&
        d.getUTCMonth() === month - 1 &&
        d.getUTCDate() === day
    )
}

function validateTaskDetailField(field, value) {
    if (typeof field !== 'string' || !ALLOWED_DETAIL_FIELDS.has(field)) {
        return { error: 'invalid field' }
    }
    if (typeof value !== 'string') {
        return { error: 'Invalid field value' }
    }

    switch (field) {
        case 'name': {
            const res = validateTaskName(value)
            if (res.error) return { error: 'Invalid name (max 50)' }
            return res
        }
        case 'description':
            if (value.length > 1000) return { error: 'Description too long (max 1000)' }
            return { value }
        case 'notes':
            if (value.length > 1000) return { error: 'Notes too long (max 1000)' }
            return { value }
        case 'links':
            if (value.length > 1000) return { error: 'Links too long (max 1000)' }
            return { value }
        case 'assigned_to':
            if (value.length > 500) return { error: 'Assigned to too long (max 500)' }
            return { value }
        case 'priority':
            if (!ALLOWED_PRIORITIES.has(value)) return { error: 'Invalid priority' }
            return { value }
        case 'start_date':
        case 'end_date':
            if (value !== '' && !isValidIsoDate(value)) {
                return { error: 'Invalid date format (expected YYYY-MM-DD)' }
            }
            return { value }
        default:
            return { error: 'invalid field' }
    }
}

function validateMcpTokenName(name) {
    if (typeof name !== 'string') {
        return { error: 'Key name is required' }
    }
    const trimmed = name.trim()
    if (trimmed.length === 0) {
        return { error: 'Key name is required' }
    }
    if (trimmed.length > 50 || trimmed.includes('\0')) {
        return { error: 'Key name must be 1 to 50 characters' }
    }
    return { value: trimmed }
}

function validateMcpTokenScopes(scopes) {
    if (scopes === undefined || scopes === null || scopes === '') {
        return { value: 'read,write' }
    }
    if (typeof scopes !== 'string') {
        return { error: 'Invalid scope (expected "read,write" or "read")' }
    }
    const normalized = scopes.trim().toLowerCase()
    if (normalized === 'full' || normalized === 'read,write') {
        return { value: 'read,write' }
    }
    if (normalized === 'read' || normalized === 'readonly' || normalized === 'read-only') {
        return { value: 'read' }
    }
    return { error: 'Invalid scope (expected "read,write" or "read")' }
}

function validateCommentBody(body) {
    const content = typeof body === 'string' ? body.trim() : ''
    if (!content || content.length > 4000 || content.includes('\0')) {
        return { error: 'Comments must contain 1 to 4000 characters.' }
    }
    return { value: content }
}

module.exports = {
    ALLOWED_DETAIL_FIELDS,
    MAX_PROFILE_PIC_URL_LEN,
    MAX_PROFILE_PIC_DATA_LEN,
    parsePositiveInt,
    coerceFlag,
    isValidIsoDate,
    validateUsername,
    validateEmail,
    validatePassword,
    validateProfilePic,
    validateTaskName,
    validateAssignedTo,
    validateTaskDetailField,
    validateMcpTokenName,
    validateMcpTokenScopes,
    validateCommentBody
}
