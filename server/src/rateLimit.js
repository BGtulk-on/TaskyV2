const AUTH_PATHS = new Set(['/login', '/register', '/login_google', '/login_github'])
const MCP_PATHS = new Set(['/mcp'])
const AUTH_LIMIT = { max: 10, windowMs: 60 * 1000 }
const MCP_LIMIT = { max: 600, windowMs: 15 * 60 * 1000 }
const GENERAL_LIMIT = { max: 300, windowMs: 15 * 60 * 1000 }

function getClientIp(req) {
    const forwarded = req.headers && req.headers['x-forwarded-for']
    if (typeof forwarded === 'string' && forwarded.trim()) {
        return forwarded.split(',')[0].trim().slice(0, 100)
    }
    if (Array.isArray(forwarded) && forwarded.length > 0 && typeof forwarded[0] === 'string') {
        return forwarded[0].split(',')[0].trim().slice(0, 100)
    }
    const raw = req.ip || req.socket?.remoteAddress || req.connection?.remoteAddress || 'unknown'
    return String(raw).slice(0, 100)
}

async function checkRateLimit(sql, { key, max, windowMs }) {
    const windowSeconds = Math.max(1, Math.ceil(windowMs / 1000))

    const rows = Math.random() < 0.02
        ? await sql`
            WITH pruned AS (
                DELETE FROM rate_limits WHERE reset_at < NOW() AND key <> ${key}
            )
            INSERT INTO rate_limits (key, count, reset_at)
            VALUES (${key}, 1, NOW() + (${windowSeconds} * INTERVAL '1 second'))
            ON CONFLICT (key) DO UPDATE SET
                count = CASE WHEN rate_limits.reset_at <= NOW() THEN 1 ELSE rate_limits.count + 1 END,
                reset_at = CASE WHEN rate_limits.reset_at <= NOW() THEN NOW() + (${windowSeconds} * INTERVAL '1 second') ELSE rate_limits.reset_at END
            RETURNING count, GREATEST(1, CEIL(EXTRACT(EPOCH FROM (reset_at - NOW()))))::int AS retry_after
        `
        : await sql`
            INSERT INTO rate_limits (key, count, reset_at)
            VALUES (${key}, 1, NOW() + (${windowSeconds} * INTERVAL '1 second'))
            ON CONFLICT (key) DO UPDATE SET
                count = CASE WHEN rate_limits.reset_at <= NOW() THEN 1 ELSE rate_limits.count + 1 END,
                reset_at = CASE WHEN rate_limits.reset_at <= NOW() THEN NOW() + (${windowSeconds} * INTERVAL '1 second') ELSE rate_limits.reset_at END
            RETURNING count, GREATEST(1, CEIL(EXTRACT(EPOCH FROM (reset_at - NOW()))))::int AS retry_after
        `

    const row = rows[0]
    return {
        allowed: row.count <= max,
        count: row.count,
        retryAfter: row.retry_after
    }
}

async function checkRateLimitForRequest(sql, req, path) {
    const ip = getClientIp(req)
    let limit = GENERAL_LIMIT
    let bucket = 'gen'

    if (AUTH_PATHS.has(path)) {
        limit = AUTH_LIMIT
        bucket = 'auth'
    } else if (MCP_PATHS.has(path)) {
        limit = MCP_LIMIT
        bucket = 'mcp'
    }

    const key = `${bucket}:${ip}`

    return checkRateLimit(sql, {
        key,
        max: limit.max,
        windowMs: limit.windowMs
    })
}

async function enforceRateLimit(sql, req, res, path) {
    const result = await checkRateLimitForRequest(sql, req, path)

    if (!result.allowed) {
        res.setHeader('Retry-After', String(result.retryAfter))
        res.status(429).json({ error: 'Too many requests. Please try again later.' })
        return false
    }

    return true
}

module.exports = {
    AUTH_PATHS,
    MCP_PATHS,
    AUTH_LIMIT,
    MCP_LIMIT,
    GENERAL_LIMIT,
    getClientIp,
    checkRateLimit,
    checkRateLimitForRequest,
    enforceRateLimit
}
