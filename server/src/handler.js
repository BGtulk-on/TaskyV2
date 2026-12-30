const crypto = require('crypto')
const bcrypt = require('bcryptjs')
const jwt = require('jsonwebtoken')
const { OAuth2Client } = require('google-auth-library')
const axios = require('axios')

const { initDb } = require('./schema')
const { enforceRateLimit } = require('./rateLimit')
const {
    parsePositiveInt,
    coerceFlag,
    validateUsername,
    validateEmail,
    validatePassword,
    validateProfilePic,
    validateTaskName,
    validateAssignedTo,
    validateTaskDetailField
} = require('./validation')
const {
    canAccessTask,
    canDeleteTask,
    getVisibleTasks,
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

function getTokenKey(token, decoded) {
    if (decoded && typeof decoded.jti === 'string' && decoded.jti) {
        return decoded.jti
    }
    return crypto.createHash('sha256').update(token).digest('hex')
}

async function generateUniqueUsername(sql, rawName) {
    const cleaned = String(rawName || 'user').replace(/\s+/g, '_').toLowerCase()
    const base = (cleaned.length > 10 ? cleaned.substring(0, 10) : cleaned) || 'user'
    let candidate = base

    let existing = await sql`SELECT id FROM users WHERE username = ${candidate}`
    let suffix = 1

    while (existing.length > 0 && suffix <= 100) {
        const suffixStr = String(suffix)
        const availableLen = 10 - suffixStr.length
        candidate = availableLen > 0
            ? base.substring(0, availableLen) + suffixStr
            : crypto.randomBytes(5).toString('hex').substring(0, 10)
        existing = await sql`SELECT id FROM users WHERE username = ${candidate}`
        suffix++
    }

    if (existing.length > 0) {
        candidate = crypto.randomBytes(5).toString('hex').substring(0, 10)
    }

    return candidate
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

    async function authenticateRequest(req) {
        const token = extractBearerToken(req.headers)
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

        const key = getTokenKey(token, decoded)
        const revoked = await sql`SELECT 1 FROM revoked_tokens WHERE jti = ${key}`
        if (revoked.length > 0) return null

        return { token, decoded, key }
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

        const body = parseBody(req)
        if (body === null) {
            return res.status(400).json({ error: 'Invalid JSON body' })
        }

        try {
            await ensureDb()

            if (rateLimitEnabled) {
                const allowed = await enforceRateLimit(sql, req, res, path)
                if (!allowed) return
            }

            if (path === '/register' && method === 'POST') {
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

            if (path === '/login' && method === 'POST') {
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

            if (path === '/login_google' && method === 'POST') {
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

            if (path === '/login_github' && method === 'POST') {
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

            const auth = await authenticateRequest(req)
            if (!auth) {
                return res.status(401).json({ error: 'Unauthorized' })
            }
            const userId = auth.decoded.id

            if (path === '/logout' && method === 'POST') {
                const expiresAt = auth.decoded.exp
                    ? new Date(auth.decoded.exp * 1000)
                    : new Date(Date.now() + 7 * 24 * 60 * 60 * 1000)

                await sql`
                    INSERT INTO revoked_tokens (jti, expires_at)
                    VALUES (${auth.key}, ${expiresAt})
                    ON CONFLICT (jti) DO NOTHING
                `
                await sql`DELETE FROM revoked_tokens WHERE expires_at < NOW()`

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
                const userRows = await sql`
                    SELECT id, username, email, profile_pic FROM users WHERE id = ${userId}
                `
                if (userRows.length === 0) {
                    return res.status(401).json({ error: 'Unauthorized' })
                }

                const [data, digest] = await Promise.all([
                    getVisibleTasks(sql, userId),
                    computeTreeDigest(sql, userId)
                ])
                return res.json({ message: 'success', data, digest, user: userRows[0] })
            }

            if (path === '/tree_digest' && method === 'GET') {
                const digest = await computeTreeDigest(sql, userId)
                return res.json({ digest })
            }

            if (path === '/add_tsk' && method === 'POST') {
                const nameCheck = validateTaskName(body.name)
                if (nameCheck.error) return res.status(400).json({ error: nameCheck.error })

                let parentId = null
                if (body.parent_id !== undefined && body.parent_id !== null && body.parent_id !== '') {
                    parentId = parsePositiveInt(body.parent_id)
                    if (!parentId) return res.status(400).json({ error: 'Invalid parent_id' })

                    const access = await canAccessTask(sql, parentId, userId)
                    if (!access.exists) return res.status(404).json({ error: 'Parent task not found' })
                    if (!access.allowed) return res.status(403).json({ error: 'Not authorized' })
                }

                const assignedCheck = validateAssignedTo(body.assigned_to)
                if (assignedCheck.error) return res.status(400).json({ error: assignedCheck.error })

                const prevDigest = await computeTreeDigest(sql, userId)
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

                const access = await canAccessTask(sql, id, userId)
                if (!access.exists) return res.status(404).json({ error: 'Task not found' })
                if (!access.allowed) return res.status(403).json({ error: 'Not authorized' })

                const isDone = coerceFlag(body.is_done)
                const prevDigest = await computeTreeDigest(sql, userId)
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

                const access = await canAccessTask(sql, id, userId)
                if (!access.exists) return res.status(404).json({ error: 'Task not found' })
                if (!access.allowed) return res.status(403).json({ error: 'Not authorized' })

                const prevDigest = await computeTreeDigest(sql, userId)
                await updateDetailColumn(id, body.field, detailCheck.value)
                const digest = await computeTreeDigest(sql, userId)

                return res.json({ message: 'success', prev_digest: prevDigest, digest })
            }

            if (path === '/del_tsk' && method === 'POST') {
                const id = parsePositiveInt(body.id)
                if (!id) return res.status(400).json({ error: 'Invalid task id' })

                const access = await canDeleteTask(sql, id, userId)
                if (!access.exists) return res.status(404).json({ error: 'Task not found' })
                if (!access.allowed) return res.status(403).json({ error: 'Only owner can delete' })

                const prevDigest = await computeTreeDigest(sql, userId)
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

            if (path === '/share_task' && method === 'POST') {
                const taskId = parsePositiveInt(body.task_id)
                if (!taskId) return res.status(400).json({ error: 'Invalid task_id' })

                const targetUsername = typeof body.username === 'string' ? body.username.trim() : ''
                if (!targetUsername) return res.status(400).json({ error: 'Username is required' })

                const task = await sql`SELECT user_id FROM tsk_list WHERE id = ${taskId}`
                if (task.length === 0) return res.status(404).json({ error: 'Task not found' })
                if (task[0].user_id !== userId) return res.status(403).json({ error: 'Not authorized to share' })

                const targetUser = await sql`SELECT id FROM users WHERE username = ${targetUsername}`
                if (targetUser.length === 0) return res.status(400).json({ error: 'User not found' })
                const targetUid = targetUser[0].id
                if (targetUid === userId) return res.status(400).json({ error: 'Cannot share with self' })

                const existingShare = await sql`
                    SELECT id FROM task_shares WHERE task_id = ${taskId} AND user_id = ${targetUid}
                `
                if (existingShare.length > 0) {
                    return res.status(400).json({ error: 'Already shared with user' })
                }

                const prevDigest = await computeTreeDigest(sql, userId)
                try {
                    await sql`
                        INSERT INTO task_shares (task_id, user_id) VALUES (${taskId}, ${targetUid})
                    `
                } catch (err) {
                    if (err && err.code === '23505') {
                        return res.status(400).json({ error: 'Already shared with user' })
                    }
                    throw err
                }
                const digest = await computeTreeDigest(sql, userId)

                return res.json({ message: 'success', prev_digest: prevDigest, digest })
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

            if (path === '/rem_contr' && method === 'POST') {
                const taskId = parsePositiveInt(body.task_id)
                const remUserId = parsePositiveInt(body.user_id)
                if (!taskId || !remUserId) {
                    return res.status(400).json({ error: 'Invalid task_id or user_id' })
                }

                const task = await sql`SELECT user_id FROM tsk_list WHERE id = ${taskId}`
                if (task.length === 0) return res.status(404).json({ error: 'Task not found' })
                if (task[0].user_id !== userId) return res.status(403).json({ error: 'Not authorized' })

                const prevDigest = await computeTreeDigest(sql, userId)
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
