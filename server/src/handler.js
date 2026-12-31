const crypto = require('crypto')
const bcrypt = require('bcryptjs')
const jwt = require('jsonwebtoken')
const { OAuth2Client } = require('google-auth-library')
const axios = require('axios')

const { initDb } = require('./schema')
const { AUTH_PATHS, checkRateLimitForRequest, enforceRateLimit } = require('./rateLimit')
const {
    handleMcpJsonRpc,
    DEFAULT_PROTOCOL_VERSION,
    SUPPORTED_PROTOCOL_VERSIONS
} = require('./mcp')
const {
    parsePositiveInt,
    coerceFlag,
    validateUsername,
    validateEmail,
    validatePassword,
    validateProfilePic,
    validateTaskName,
    validateAssignedTo,
    validateTaskDetailField,
    validateMcpTokenName,
    validateMcpTokenScopes
} = require('./validation')
const {
    canAccessTask,
    canDeleteTask,
    getVisibleTasks,
    computeDigestFromTasks,
    computeTreeDigest,
    deleteTaskSubtree,
    propagateUsernameRename
} = require('./queries')

function normalizePath(rawUrl) {
    const parsedUrl = new URL(rawUrl || '/', 'http://localhost')
    let path = parsedUrl.pathname
    if (path === '/api') {
        path = '/'
    } else if (path.startsWith('/api/')) {
        path = path.slice(4)
    }
    if (path.length > 1 && path.endsWith('/')) {
        path = path.slice(0, -1)
    }
    return { path, searchParams: parsedUrl.searchParams }
}

function parseBody(req) {
    if (!req.body) return {}
    if (typeof req.body === 'object') return req.body
    if (typeof req.body === 'string') {
        try {
            const parsed = JSON.parse(req.body)
            return parsed && typeof parsed === 'object' ? parsed : {}
        } catch {
            return null
        }
    }
    return {}
}

function extractBearerToken(headers) {
    if (!headers) return null
    const auth = headers.authorization || headers.Authorization
    if (typeof auth !== 'string') return null
    const parts = auth.trim().split(/\s+/)
    if (parts.length !== 2 || parts[0].toLowerCase() !== 'bearer') return null
    return parts[1] || null
}

function extractApiToken(headers) {
    const bearer = extractBearerToken(headers)
    if (bearer) return bearer
    if (!headers) return null
    const apiKey = headers['x-api-key'] || headers['X-API-Key']
    if (typeof apiKey === 'string' && apiKey.trim()) {
        return apiKey.trim()
    }
    return null
}

function getHeaderValue(headers, name) {
    if (!headers) return ''
    const lower = name.toLowerCase()
    for (const [key, val] of Object.entries(headers)) {
        if (key.toLowerCase() === lower) {
            return Array.isArray(val) ? String(val[0] || '') : String(val || '')
        }
    }
    return ''
}

function getTokenKey(token, decoded) {
    if (decoded && typeof decoded.jti === 'string' && decoded.jti) {
        return decoded.jti
    }
    return crypto.createHash('sha256').update(token).digest('hex')
}

function escapeLikePrefix(str) {
    return str.replace(/[\\%_]/g, '\\$&')
}

async function generateUniqueUsername(sql, rawName) {
    const cleaned = String(rawName || 'user').replace(/\s+/g, '_').toLowerCase()
    const base = (cleaned.length > 10 ? cleaned.substring(0, 10) : cleaned) || 'user'
    const queryPrefix = base.length > 7 ? base.substring(0, 7) : base
    const escapedPrefix = escapeLikePrefix(queryPrefix)

    const rows = await sql`
        SELECT username FROM users
        WHERE username = ${base} OR username LIKE ${escapedPrefix + '%'} ESCAPE '\\'
    `
    const taken = new Set(rows.map(r => r.username))
    if (!taken.has(base)) {
        return base
    }

    for (let suffix = 1; suffix <= 100; suffix++) {
        const suffixStr = String(suffix)
        const availableLen = 10 - suffixStr.length
        const candidate = availableLen > 0
            ? base.substring(0, availableLen) + suffixStr
            : crypto.randomBytes(5).toString('hex').substring(0, 10)
        if (!taken.has(candidate)) {
            return candidate
        }
    }

    return crypto.randomBytes(5).toString('hex').substring(0, 10)
}

function sanitizeOAuthPicture(picture) {
    const check = validateProfilePic(picture || null)
    return check.error ? null : check.value
}

function createApiHandler(options = {}) {
    const {
        sql,
        jwtSecret,
        googleClientId,
        githubClientId,
        githubClientSecret,
        rateLimitEnabled = true,
        verifyGoogleToken,
        exchangeGithubCode
    } = options

    const resolvedJwtSecret = jwtSecret !== undefined ? jwtSecret : process.env.JWT_SECRET
    const resolvedGoogleClientId = googleClientId !== undefined ? googleClientId : process.env.GOOGLE_CLIENT_ID
    const resolvedGithubClientId = githubClientId !== undefined ? githubClientId : process.env.GITHUB_CLIENT_ID
    const resolvedGithubClientSecret = githubClientSecret !== undefined ? githubClientSecret : process.env.GITHUB_CLIENT_SECRET

    let initPromise = null
    async function ensureDb() {
        if (!initPromise) {
            initPromise = initDb(sql).catch(err => {
                initPromise = null
                throw err
            })
        }
        return initPromise
    }

    const googleClient = resolvedGoogleClientId ? new OAuth2Client(resolvedGoogleClientId) : null

    const verifyGoogle = verifyGoogleToken || (async (idToken) => {
        if (!googleClient) {
            const err = new Error('Google login is not configured')
            err.status = 500
            throw err
        }
        const ticket = await googleClient.verifyIdToken({
            idToken,
            audience: resolvedGoogleClientId
        })
        return ticket.getPayload()
    })

    const exchangeGithub = exchangeGithubCode || (async (code) => {
        if (!resolvedGithubClientId || !resolvedGithubClientSecret) {
            const err = new Error('GitHub login is not configured')
            err.status = 500
            throw err
        }
        const tokenRes = await axios.post(
            'https://github.com/login/oauth/access_token',
            {
                client_id: resolvedGithubClientId,
                client_secret: resolvedGithubClientSecret,
                code
            },
            { headers: { Accept: 'application/json' } }
        )

        if (tokenRes.data?.error || !tokenRes.data?.access_token) {
            const err = new Error(tokenRes.data?.error_description || 'GitHub login failed')
            err.status = 400
            throw err
        }

        const accessToken = tokenRes.data.access_token
        const authHeaders = { Authorization: `token ${accessToken}` }

        const [userRes, emailsRes] = await Promise.all([
            axios.get('https://api.github.com/user', { headers: authHeaders }),
            axios.get('https://api.github.com/user/emails', { headers: authHeaders })
        ])

        return { user: userRes.data, emails: emailsRes.data }
    })

    function signToken(user) {
        return jwt.sign(
            { id: user.id, username: user.username, jti: crypto.randomUUID() },
            resolvedJwtSecret,
            { expiresIn: '7d' }
        )
    }

    function verifyJwtStringLocally(token) {
        if (!token) return null

        let decoded
        try {
            decoded = jwt.verify(token, resolvedJwtSecret)
        } catch {
            return null
        }

        if (!decoded || typeof decoded !== 'object' || decoded.id == null) {
            return null
        }

        return { token, decoded, key: getTokenKey(token, decoded) }
    }

    function verifyTokenLocally(req) {
        return verifyJwtStringLocally(extractBearerToken(req.headers))
    }

    async function authenticateMcpToken(token) {
        if (!token) return null

        if (token.startsWith('tsk_')) {
            const tokenHash = crypto.createHash('sha256').update(token).digest('hex')
            const rows = await sql`
                WITH matched AS (
                    SELECT id, user_id, scopes, last_used_at
                    FROM mcp_tokens
                    WHERE token_hash = ${tokenHash}
                      AND revoked_at IS NULL
                    LIMIT 1
                ),
                touched AS (
                    UPDATE mcp_tokens mt
                    SET last_used_at = NOW()
                    FROM matched m
                    WHERE mt.id = m.id
                      AND (m.last_used_at IS NULL OR m.last_used_at < NOW() - INTERVAL '1 minute')
                    RETURNING mt.id
                )
                SELECT
                    m.id AS token_id,
                    m.scopes,
                    u.id,
                    u.username,
                    u.email
                FROM matched m
                JOIN users u ON u.id = m.user_id
            `
            if (rows.length === 0) return null
            const row = rows[0]
            const scopeSet = new Set(
                String(row.scopes || 'read,write')
                    .split(',')
                    .map(s => s.trim().toLowerCase())
                    .filter(Boolean)
            )
            return {
                type: 'api_key',
                tokenId: Number(row.token_id),
                scopes: scopeSet,
                user: {
                    id: Number(row.id),
                    username: row.username,
                    email: row.email
                }
            }
        }

        const localJwt = verifyJwtStringLocally(token)
        if (!localJwt) return null

        const [revokedRows, userRows] = await Promise.all([
            sql`SELECT 1 FROM revoked_tokens WHERE jti = ${localJwt.key}`,
            sql`SELECT id, username, email FROM users WHERE id = ${localJwt.decoded.id}`
        ])
        if (revokedRows.length > 0 || userRows.length === 0) return null

        const userRow = userRows[0]
        return {
            type: 'jwt',
            scopes: new Set(['read', 'write']),
            user: {
                id: Number(userRow.id),
                username: userRow.username,
                email: userRow.email
            }
        }
    }

    async function updateDetailColumn(id, field, value) {
        switch (field) {
            case 'name':
                return sql`UPDATE tsk_list SET name = ${value} WHERE id = ${id}`
            case 'description':
                return sql`UPDATE tsk_list SET description = ${value} WHERE id = ${id}`
            case 'start_date':
                return sql`UPDATE tsk_list SET start_date = ${value} WHERE id = ${id}`
            case 'end_date':
                return sql`UPDATE tsk_list SET end_date = ${value} WHERE id = ${id}`
            case 'assigned_to':
                return sql`UPDATE tsk_list SET assigned_to = ${value} WHERE id = ${id}`
            case 'links':
                return sql`UPDATE tsk_list SET links = ${value} WHERE id = ${id}`
            case 'notes':
                return sql`UPDATE tsk_list SET notes = ${value} WHERE id = ${id}`
            case 'priority':
                return sql`UPDATE tsk_list SET priority = ${value} WHERE id = ${id}`
            default:
                throw new Error(`Unsupported field: ${field}`)
        }
    }

    return async function apiHandler(req, res) {
        const method = (req.method || 'GET').toUpperCase()
        if (method === 'OPTIONS') {
            return res.status(200).end()
        }

        res.setHeader('Cache-Control', 'no-store')

        if (!resolvedJwtSecret || typeof resolvedJwtSecret !== 'string' || !resolvedJwtSecret.trim()) {
            console.error('JWT_SECRET is not configured')
            return res.status(500).json({ error: 'Server authentication is not configured' })
        }

        if (!sql) {
            console.error('Database client is not configured')
            return res.status(500).json({ error: 'Server database is not configured' })
        }

        const { path, searchParams } = normalizePath(req.url)
        const getQueryParam = (name) => {
            if (req.query && req.query[name] !== undefined) {
                return req.query[name]
            }
            return searchParams.get(name)
        }

        if (path === '/mcp') {
            if (method !== 'POST') {
                res.setHeader('Allow', 'POST, OPTIONS')
                return res.status(405).json({
                    error: 'Method Not Allowed. Use POST for stateless Streamable HTTP MCP requests.'
                })
            }

            try {
                await ensureDb()

                const apiToken = extractApiToken(req.headers)
                const [rateLimitResult, mcpAuth] = await Promise.all([
                    rateLimitEnabled
                        ? checkRateLimitForRequest(sql, req, '/mcp')
                        : Promise.resolve({ allowed: true }),
                    authenticateMcpToken(apiToken)
                ])

                if (!rateLimitResult.allowed) {
                    res.setHeader('Retry-After', String(rateLimitResult.retryAfter))
                    return res.status(429).json({
                        jsonrpc: '2.0',
                        id: null,
                        error: { code: -32000, message: 'Too many requests. Please try again later.' }
                    })
                }

                if (!mcpAuth) {
                    res.setHeader('WWW-Authenticate', 'Bearer realm="tasky-mcp"')
                    return res.status(401).json({
                        jsonrpc: '2.0',
                        id: null,
                        error: {
                            code: -32001,
                            message: 'Unauthorized. Provide a valid Tasky MCP API key via Authorization: Bearer tsk_...'
                        }
                    })
                }

                const mcpBody = parseBody(req)
                if (mcpBody === null) {
                    return res.status(400).json({
                        jsonrpc: '2.0',
                        id: null,
                        error: { code: -32700, message: 'Parse error: invalid JSON' }
                    })
                }

                const result = await handleMcpJsonRpc({
                    sql,
                    user: mcpAuth.user,
                    scopes: mcpAuth.scopes,
                    payload: mcpBody
                })

                const requestedHeaderVersion = getHeaderValue(req.headers, 'mcp-protocol-version').trim()
                const responseProtocolVersion = SUPPORTED_PROTOCOL_VERSIONS.includes(requestedHeaderVersion)
                    ? requestedHeaderVersion
                    : (result.protocolVersion || DEFAULT_PROTOCOL_VERSION)
                res.setHeader('MCP-Protocol-Version', responseProtocolVersion)

                if (result.status === 202) {
                    return res.status(202).end()
                }

                const acceptHeader = getHeaderValue(req.headers, 'accept').toLowerCase()
                const wantsSseOnly = acceptHeader.includes('text/event-stream') &&
                    !acceptHeader.includes('application/json') &&
                    !acceptHeader.includes('*/*')

                if (wantsSseOnly) {
                    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8')
                    return res.status(200).end(`event: message\ndata: ${JSON.stringify(result.body)}\n\n`)
                }

                return res.status(200).json(result.body)
            } catch (err) {
                console.error(err)
                return res.status(500).json({
                    jsonrpc: '2.0',
                    id: null,
                    error: { code: -32603, message: 'Internal server error' }
                })
            }
        }

        const body = parseBody(req)
        if (body === null) {
            return res.status(400).json({ error: 'Invalid JSON body' })
        }

        try {
            await ensureDb()

            if (AUTH_PATHS.has(path) && method === 'POST') {
                if (rateLimitEnabled) {
                    const allowed = await enforceRateLimit(sql, req, res, path)
                    if (!allowed) return
                }

                if (path === '/register') {
                    const usernameCheck = validateUsername(body.username)
                    if (usernameCheck.error) return res.status(400).json({ error: usernameCheck.error })

                    const emailCheck = validateEmail(body.email)
                    if (emailCheck.error) return res.status(400).json({ error: emailCheck.error })

                    const passwordCheck = validatePassword(body.password)
                    if (passwordCheck.error) return res.status(400).json({ error: passwordCheck.error })

                    const picCheck = validateProfilePic(body.profile_pic)
                    if (picCheck.error) return res.status(400).json({ error: picCheck.error })

                    const username = usernameCheck.value
                    const email = emailCheck.value
                    const profilePic = picCheck.omitted ? null : picCheck.value

                    const existing = await sql`
                        SELECT username, email FROM users WHERE username = ${username} OR email = ${email}
                    `
                    if (existing.length > 0) {
                        if (existing.some(r => r.username === username)) {
                            return res.status(400).json({ error: 'Username already taken' })
                        }
                        if (existing.some(r => r.email === email)) {
                            return res.status(400).json({ error: 'Email already in use' })
                        }
                    }

                    const hash = await bcrypt.hash(passwordCheck.value, 10)
                    let inserted
                    try {
                        const rows = await sql`
                            INSERT INTO users (username, email, password, profile_pic)
                            VALUES (${username}, ${email}, ${hash}, ${profilePic})
                            RETURNING id, username, email, profile_pic
                        `
                        inserted = rows[0]
                    } catch (err) {
                        if (err && err.code === '23505') {
                            return res.status(400).json({ error: 'Username or email already in use' })
                        }
                        throw err
                    }

                    const token = signToken(inserted)
                    return res.json({ message: 'success', token, user: inserted })
                }

                if (path === '/login') {
                    const identifier = typeof body.username === 'string' ? body.username.trim() : ''
                    const password = typeof body.password === 'string' ? body.password : ''

                    if (!identifier || !password) {
                        return res.status(400).json({ error: 'Username and password are required' })
                    }

                    const rows = await sql`
                        SELECT id, username, email, password, profile_pic
                        FROM users
                        WHERE username = ${identifier} OR email = ${identifier}
                    `
                    if (rows.length === 0) {
                        return res.status(401).json({ error: 'Invalid credentials' })
                    }

                    const row = rows[0]
                    const same = await bcrypt.compare(password, row.password)
                    if (!same) {
                        return res.status(401).json({ error: 'Invalid credentials' })
                    }

                    const user = {
                        id: row.id,
                        username: row.username,
                        email: row.email,
                        profile_pic: row.profile_pic
                    }
                    const token = signToken(user)
                    return res.json({ message: 'success', token, user })
                }

                if (path === '/login_google') {
                    if (typeof body.token !== 'string' || !body.token.trim()) {
                        return res.status(400).json({ error: 'Google token is required' })
                    }

                    let payload
                    try {
                        payload = await verifyGoogle(body.token)
                    } catch (err) {
                        console.error(err)
                        if (err && err.status === 500) {
                            return res.status(500).json({ error: err.message })
                        }
                        return res.status(400).json({ error: 'Google verify failed' })
                    }

                    if (!payload || !payload.email || payload.email_verified === false) {
                        return res.status(400).json({ error: 'Google account email is not verified' })
                    }

                    const emailCheck = validateEmail(payload.email)
                    if (emailCheck.error) {
                        return res.status(400).json({ error: 'Invalid email from Google account' })
                    }
                    const email = emailCheck.value

                    const rows = await sql`
                        SELECT id, username, email, profile_pic FROM users WHERE email = ${email}
                    `
                    let user = rows[0]

                    if (!user) {
                        const randomPassword = crypto.randomBytes(16).toString('hex')
                        const hash = await bcrypt.hash(randomPassword, 10)
                        const username = await generateUniqueUsername(sql, payload.name || email.split('@')[0])
                        const picture = sanitizeOAuthPicture(payload.picture)

                        const inserted = await sql`
                            INSERT INTO users (username, email, password, profile_pic)
                            VALUES (${username}, ${email}, ${hash}, ${picture})
                            RETURNING id, username, email, profile_pic
                        `
                        user = inserted[0]
                    }

                    const appToken = signToken(user)
                    return res.json({ message: 'success', token: appToken, user })
                }

                if (path === '/login_github') {
                    if (typeof body.code !== 'string' || !body.code.trim()) {
                        return res.status(400).json({ error: 'GitHub code is required' })
                    }

                    let ghData
                    try {
                        ghData = await exchangeGithub(body.code)
                    } catch (err) {
                        console.error(err)
                        const status = err && err.status === 400 ? 400 : 500
                        return res.status(status).json({
                            error: status === 400 ? err.message : 'GitHub login server error'
                        })
                    }

                    const emails = Array.isArray(ghData?.emails) ? ghData.emails : []
                    const verifiedEmail =
                        emails.find(e => e && e.primary && e.verified && e.email)?.email ||
                        emails.find(e => e && e.verified && e.email)?.email ||
                        null

                    if (!verifiedEmail) {
                        return res.status(400).json({ error: 'No verified email access on GitHub account' })
                    }

                    const emailCheck = validateEmail(verifiedEmail)
                    if (emailCheck.error) {
                        return res.status(400).json({ error: 'Invalid email from GitHub account' })
                    }
                    const email = emailCheck.value

                    const rows = await sql`
                        SELECT id, username, email, profile_pic FROM users WHERE email = ${email}
                    `
                    let user = rows[0]

                    if (!user) {
                        const randomPassword = crypto.randomBytes(16).toString('hex')
                        const hash = await bcrypt.hash(randomPassword, 10)
                        const username = await generateUniqueUsername(sql, ghData?.user?.login || email.split('@')[0])
                        const picture = sanitizeOAuthPicture(ghData?.user?.avatar_url)

                        const inserted = await sql`
                            INSERT INTO users (username, email, password, profile_pic)
                            VALUES (${username}, ${email}, ${hash}, ${picture})
                            RETURNING id, username, email, profile_pic
                        `
                        user = inserted[0]
                    }

                    const appToken = signToken(user)
                    return res.json({ message: 'success', token: appToken, user })
                }
            }

            const localAuth = verifyTokenLocally(req)
            const [rateLimitResult, revokedRows] = await Promise.all([
                rateLimitEnabled
                    ? checkRateLimitForRequest(sql, req, path)
                    : Promise.resolve({ allowed: true }),
                localAuth
                    ? sql`SELECT 1 FROM revoked_tokens WHERE jti = ${localAuth.key}`
                    : Promise.resolve([])
            ])

            if (!rateLimitResult.allowed) {
                res.setHeader('Retry-After', String(rateLimitResult.retryAfter))
                return res.status(429).json({ error: 'Too many requests. Please try again later.' })
            }

            if (!localAuth || revokedRows.length > 0) {
                return res.status(401).json({ error: 'Unauthorized' })
            }

            const auth = localAuth
            const userId = auth.decoded.id

            if (path === '/logout' && method === 'POST') {
                const expiresAt = auth.decoded.exp
                    ? new Date(auth.decoded.exp * 1000)
                    : new Date(Date.now() + 7 * 24 * 60 * 60 * 1000)

                await sql`
                    WITH pruned AS (
                        DELETE FROM revoked_tokens WHERE expires_at < NOW()
                    )
                    INSERT INTO revoked_tokens (jti, expires_at)
                    VALUES (${auth.key}, ${expiresAt})
                    ON CONFLICT (jti) DO NOTHING
                `

                return res.json({ message: 'logged out' })
            }

            if (path === '/me' && method === 'GET') {
                const rows = await sql`
                    SELECT id, username, email, profile_pic FROM users WHERE id = ${userId}
                `
                if (rows.length === 0) {
                    return res.status(401).json({ error: 'Unauthorized' })
                }
                return res.json({ user: rows[0] })
            }

            if (path === '/get_all' && method === 'GET') {
                const [userRows, data] = await Promise.all([
                    sql`SELECT id, username, email, profile_pic FROM users WHERE id = ${userId}`,
                    getVisibleTasks(sql, userId)
                ])
                if (userRows.length === 0) {
                    return res.status(401).json({ error: 'Unauthorized' })
                }

                const digest = computeDigestFromTasks(data)
                return res.json({ message: 'success', data, digest, user: userRows[0] })
            }

            if (path === '/tree_digest' && method === 'GET') {
                const digest = await computeTreeDigest(sql, userId)
                return res.json({ digest })
            }

            if (path === '/add_tsk' && method === 'POST') {
                const nameCheck = validateTaskName(body.name)
                if (nameCheck.error) return res.status(400).json({ error: nameCheck.error })

                const assignedCheck = validateAssignedTo(body.assigned_to)
                if (assignedCheck.error) return res.status(400).json({ error: assignedCheck.error })

                let parentId = null
                let prevDigest
                if (body.parent_id !== undefined && body.parent_id !== null && body.parent_id !== '') {
                    parentId = parsePositiveInt(body.parent_id)
                    if (!parentId) return res.status(400).json({ error: 'Invalid parent_id' })

                    const [access, digestBefore] = await Promise.all([
                        canAccessTask(sql, parentId, userId),
                        computeTreeDigest(sql, userId)
                    ])
                    if (!access.exists) return res.status(404).json({ error: 'Parent task not found' })
                    if (!access.allowed) return res.status(403).json({ error: 'Not authorized' })
                    prevDigest = digestBefore
                } else {
                    prevDigest = await computeTreeDigest(sql, userId)
                }

                const rows = await sql`
                    INSERT INTO tsk_list (name, parent_id, user_id, assigned_to)
                    VALUES (${nameCheck.value}, ${parentId}, ${userId}, ${assignedCheck.value})
                    RETURNING *
                `
                const digest = await computeTreeDigest(sql, userId)
                const created = rows[0]

                return res.json({
                    message: 'success',
                    data: created,
                    id: created.id,
                    prev_digest: prevDigest,
                    digest
                })
            }

            if (path === '/update_status' && method === 'POST') {
                const id = parsePositiveInt(body.id)
                if (!id) return res.status(400).json({ error: 'Invalid task id' })

                const [access, prevDigest] = await Promise.all([
                    canAccessTask(sql, id, userId),
                    computeTreeDigest(sql, userId)
                ])
                if (!access.exists) return res.status(404).json({ error: 'Task not found' })
                if (!access.allowed) return res.status(403).json({ error: 'Not authorized' })

                const isDone = coerceFlag(body.is_done)
                await sql`UPDATE tsk_list SET is_done = ${isDone} WHERE id = ${id}`
                const digest = await computeTreeDigest(sql, userId)

                return res.json({ message: 'success', prev_digest: prevDigest, digest })
            }

            if (path === '/update_expanded' && method === 'POST') {
                const id = parsePositiveInt(body.id)
                if (!id) return res.status(400).json({ error: 'Invalid task id' })

                const access = await canAccessTask(sql, id, userId)
                if (!access.exists) return res.status(404).json({ error: 'Task not found' })
                if (!access.allowed) return res.status(403).json({ error: 'Not authorized' })

                const isExpanded = coerceFlag(body.is_expanded)
                await sql`UPDATE tsk_list SET is_expanded = ${isExpanded} WHERE id = ${id}`

                return res.json({ message: 'success' })
            }

            if (path === '/update_details' && method === 'POST') {
                const id = parsePositiveInt(body.id)
                if (!id) return res.status(400).json({ error: 'Invalid task id' })

                const detailCheck = validateTaskDetailField(body.field, body.value)
                if (detailCheck.error) return res.status(400).json({ error: detailCheck.error })

                const [access, prevDigest] = await Promise.all([
                    canAccessTask(sql, id, userId),
                    computeTreeDigest(sql, userId)
                ])
                if (!access.exists) return res.status(404).json({ error: 'Task not found' })
                if (!access.allowed) return res.status(403).json({ error: 'Not authorized' })

                await updateDetailColumn(id, body.field, detailCheck.value)
                const digest = await computeTreeDigest(sql, userId)

                return res.json({ message: 'success', prev_digest: prevDigest, digest })
            }

            if (path === '/del_tsk' && method === 'POST') {
                const id = parsePositiveInt(body.id)
                if (!id) return res.status(400).json({ error: 'Invalid task id' })

                const [access, prevDigest] = await Promise.all([
                    canDeleteTask(sql, id, userId),
                    computeTreeDigest(sql, userId)
                ])
                if (!access.exists) return res.status(404).json({ error: 'Task not found' })
                if (!access.allowed) return res.status(403).json({ error: 'Only owner can delete' })

                await deleteTaskSubtree(sql, id)
                const digest = await computeTreeDigest(sql, userId)

                return res.json({ message: 'deleted', prev_digest: prevDigest, digest })
            }

            if (path === '/update_profile' && method === 'POST') {
                const currentRows = await sql`
                    SELECT id, username, email, profile_pic FROM users WHERE id = ${userId}
                `
                if (currentRows.length === 0) {
                    return res.status(401).json({ error: 'Unauthorized' })
                }
                const currentUser = currentRows[0]
                const oldUsername = currentUser.username

                const usernameCheck = validateUsername(body.username)
                if (usernameCheck.error) return res.status(400).json({ error: usernameCheck.error })
                const newUsername = usernameCheck.value

                const picCheck = validateProfilePic(body.profile_pic)
                if (picCheck.error) return res.status(400).json({ error: picCheck.error })
                const newPic = picCheck.omitted ? currentUser.profile_pic : picCheck.value

                const hasPassword = body.password !== undefined && body.password !== null && body.password !== ''
                let passwordHash = null
                if (hasPassword) {
                    const passwordCheck = validatePassword(body.password)
                    if (passwordCheck.error) return res.status(400).json({ error: passwordCheck.error })
                    passwordHash = await bcrypt.hash(passwordCheck.value, 10)
                }

                const existing = await sql`
                    SELECT id FROM users WHERE username = ${newUsername} AND id != ${userId}
                `
                if (existing.length > 0) {
                    return res.status(400).json({ error: 'Username taken' })
                }

                let updatedRows
                try {
                    if (hasPassword) {
                        updatedRows = await sql`
                            UPDATE users
                            SET username = ${newUsername}, profile_pic = ${newPic}, password = ${passwordHash}
                            WHERE id = ${userId}
                            RETURNING id, username, email, profile_pic
                        `
                    } else {
                        updatedRows = await sql`
                            UPDATE users
                            SET username = ${newUsername}, profile_pic = ${newPic}
                            WHERE id = ${userId}
                            RETURNING id, username, email, profile_pic
                        `
                    }
                } catch (err) {
                    if (err && err.code === '23505') {
                        return res.status(400).json({ error: 'Username taken' })
                    }
                    throw err
                }

                if (newUsername !== oldUsername) {
                    await propagateUsernameRename(sql, oldUsername, newUsername)
                }

                const updatedUser = updatedRows[0]
                const token = signToken(updatedUser)
                return res.json({ message: 'success', token, user: updatedUser })
            }

            if ((method === 'GET' && path === '/comments') ||
                (method === 'POST' && ['/comments', '/edit_comment', '/delete_comment'].includes(path))) {
                const taskId = parsePositiveInt(method === 'GET' ? getQueryParam('task_id') : body.task_id)
                if (!taskId || taskId > 2147483647) return res.status(400).json({ error: 'Invalid task_id' })

                const access = await canAccessTask(sql, taskId, userId)
                if (!access.exists) return res.status(404).json({ error: 'Task not found' })
                if (!access.allowed) return res.status(403).json({ error: 'Not authorized' })

                if (method === 'GET') {
                    const cursor = getQueryParam('before')
                    const before = parsePositiveInt(cursor)
                    if (cursor != null && (!before || before > 2147483647)) {
                        return res.status(400).json({ error: 'Invalid comment cursor' })
                    }
                    // Send each author's avatar just once, even on a long conversation.
                    const [page] = await sql`
                        WITH recent AS (
                            SELECT id, user_id, body, created_at, edited_at
                            FROM task_comments
                            WHERE task_id = ${taskId} AND id <= ${before ? before - 1 : 2147483647}
                            ORDER BY id DESC LIMIT 21
                        ), comments AS (
                            SELECT * FROM recent ORDER BY id DESC LIMIT 20
                        )
                        SELECT
                            COALESCE((SELECT json_agg(c ORDER BY c.id) FROM comments c), '[]') AS data,
                            (SELECT count(*) > 20 FROM recent) AS has_more,
                            COALESCE((SELECT json_object_agg(u.id, json_build_object(
                                'username', u.username, 'profile_pic', u.profile_pic))
                                FROM users u WHERE u.id IN (SELECT user_id FROM comments)), '{}') AS authors
                    `
                    return res.json(page)
                }

                const id = parsePositiveInt(body.id)
                if (path !== '/comments' && (!id || id > 2147483647)) {
                    return res.status(400).json({ error: 'Invalid comment id' })
                }
                if (path === '/delete_comment') {
                    const deleted = await sql`
                        DELETE FROM task_comments
                        WHERE id = ${id} AND task_id = ${taskId} AND user_id = ${userId}
                        RETURNING id
                    `
                    if (!deleted.length) return res.status(404).json({ error: 'Comment not found' })
                    return res.json({ message: 'success' })
                }

                const content = typeof body.body === 'string' ? body.body.trim() : ''
                if (!content || content.length > 4000 || content.includes('\0')) {
                    return res.status(400).json({ error: 'Comments must contain 1 to 4000 characters.' })
                }
                const [comment] = path === '/edit_comment'
                    ? await sql`
                        UPDATE task_comments SET body = ${content}, edited_at = NOW()
                        WHERE id = ${id} AND task_id = ${taskId} AND user_id = ${userId}
                        RETURNING id, user_id, body, created_at, edited_at
                    `
                    : await sql`
                        INSERT INTO task_comments (task_id, user_id, body)
                        VALUES (${taskId}, ${userId}, ${content})
                        RETURNING id, user_id, body, created_at, edited_at
                    `
                if (!comment) return res.status(404).json({ error: 'Comment not found' })
                return res.json({ data: comment })
            }

            if (path === '/share_task' && method === 'POST') {
                const taskId = parsePositiveInt(body.task_id)
                if (!taskId) return res.status(400).json({ error: 'Invalid task_id' })

                const targetUsername = typeof body.username === 'string' ? body.username.trim() : ''
                if (!targetUsername) return res.status(400).json({ error: 'Username is required' })

                const [task, targetUser, prevDigest] = await Promise.all([
                    sql`SELECT user_id FROM tsk_list WHERE id = ${taskId}`,
                    sql`SELECT id, username, profile_pic FROM users WHERE username = ${targetUsername}`,
                    computeTreeDigest(sql, userId)
                ])
                if (task.length === 0) return res.status(404).json({ error: 'Task not found' })
                if (task[0].user_id !== userId) return res.status(403).json({ error: 'Not authorized to share' })

                if (targetUser.length === 0) return res.status(400).json({ error: 'User not found' })
                const contributor = targetUser[0]
                if (contributor.id === userId) return res.status(400).json({ error: 'Cannot share with self' })

                try {
                    await sql`
                        INSERT INTO task_shares (task_id, user_id) VALUES (${taskId}, ${contributor.id})
                    `
                } catch (err) {
                    if (err && err.code === '23505') {
                        return res.status(400).json({ error: 'Already shared with user' })
                    }
                    throw err
                }
                const digest = await computeTreeDigest(sql, userId)

                return res.json({ message: 'success', prev_digest: prevDigest, digest, contributor })
            }

            if (path === '/get_contr' && method === 'GET') {
                const taskId = parsePositiveInt(getQueryParam('task_id'))
                if (!taskId) return res.status(400).json({ error: 'Invalid task_id' })

                const access = await canAccessTask(sql, taskId, userId)
                if (!access.exists) return res.status(404).json({ error: 'Task not found' })
                if (!access.allowed) return res.status(403).json({ error: 'Not authorized' })

                const rows = await sql`
                    SELECT u.id, u.username, u.profile_pic
                    FROM task_shares ts
                    JOIN users u ON ts.user_id = u.id
                    WHERE ts.task_id = ${taskId}
                    ORDER BY u.id
                `
                return res.json({ data: rows })
            }

            if (path === '/mcp_tokens' && method === 'GET') {
                const rows = await sql`
                    SELECT id, name, token_prefix, scopes, last_used_at, created_at
                    FROM mcp_tokens
                    WHERE user_id = ${userId} AND revoked_at IS NULL
                    ORDER BY created_at DESC, id DESC
                `
                return res.json({ data: rows })
            }

            if (path === '/mcp_tokens' && method === 'POST') {
                const nameCheck = validateMcpTokenName(body.name)
                if (nameCheck.error) return res.status(400).json({ error: nameCheck.error })

                const scopesCheck = validateMcpTokenScopes(body.scopes)
                if (scopesCheck.error) return res.status(400).json({ error: scopesCheck.error })

                const rawToken = 'tsk_' + crypto.randomBytes(32).toString('base64url')
                const tokenPrefix = rawToken.slice(0, 12)
                const tokenHash = crypto.createHash('sha256').update(rawToken).digest('hex')

                const insertedRows = await sql`
                    INSERT INTO mcp_tokens (user_id, name, token_prefix, token_hash, scopes)
                    SELECT ${userId}, ${nameCheck.value}, ${tokenPrefix}, ${tokenHash}, ${scopesCheck.value}
                    WHERE (
                        SELECT count(*)
                        FROM mcp_tokens
                        WHERE user_id = ${userId} AND revoked_at IS NULL
                    ) < 20
                    RETURNING id, name, token_prefix, scopes, last_used_at, created_at
                `
                if (insertedRows.length === 0) {
                    return res.status(400).json({ error: 'Maximum of 20 active MCP keys reached. Revoke an unused key first.' })
                }

                return res.json({ message: 'success', token: rawToken, key: insertedRows[0] })
            }

            if (path === '/mcp_tokens/revoke' && method === 'POST') {
                const id = parsePositiveInt(body.id)
                if (!id) return res.status(400).json({ error: 'Invalid key id' })

                const rows = await sql`
                    UPDATE mcp_tokens
                    SET revoked_at = NOW()
                    WHERE id = ${id} AND user_id = ${userId} AND revoked_at IS NULL
                    RETURNING id
                `
                if (rows.length === 0) {
                    return res.status(404).json({ error: 'MCP key not found' })
                }
                return res.json({ message: 'revoked', id: Number(rows[0].id) })
            }

            if (path === '/rem_contr' && method === 'POST') {
                const taskId = parsePositiveInt(body.task_id)
                const remUserId = parsePositiveInt(body.user_id)
                if (!taskId || !remUserId) {
                    return res.status(400).json({ error: 'Invalid task_id or user_id' })
                }

                const [task, prevDigest] = await Promise.all([
                    sql`SELECT user_id FROM tsk_list WHERE id = ${taskId}`,
                    computeTreeDigest(sql, userId)
                ])
                if (task.length === 0) return res.status(404).json({ error: 'Task not found' })
                if (task[0].user_id !== userId) return res.status(403).json({ error: 'Not authorized' })

                await sql`
                    DELETE FROM task_shares WHERE task_id = ${taskId} AND user_id = ${remUserId}
                `
                const digest = await computeTreeDigest(sql, userId)

                return res.json({ message: 'deleted', prev_digest: prevDigest, digest })
            }

            return res.status(404).json({ error: 'Not found' })
        } catch (err) {
            console.error(err)
            return res.status(500).json({ error: 'Server error' })
        }
    }
}

module.exports = { createApiHandler }
