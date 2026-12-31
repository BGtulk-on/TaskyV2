const { createSqlClient } = require('../server/src/db')
const { createApiHandler } = require('../server/src/handler')

let cachedHandler = null

function getHandler() {
    if (!cachedHandler) {
        const sql = createSqlClient(process.env.DATABASE_URL)
        cachedHandler = createApiHandler({
            sql,
            jwtSecret: process.env.JWT_SECRET,
            googleClientId: process.env.GOOGLE_CLIENT_ID,
            githubClientId: process.env.GITHUB_CLIENT_ID,
            githubClientSecret: process.env.GITHUB_CLIENT_SECRET
        })
    }
    return cachedHandler
}

module.exports = async (req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('X-Frame-Options', 'DENY')
    res.setHeader('Referrer-Policy', 'no-referrer')

    res.setHeader('Access-Control-Allow-Origin', process.env.CORS_ORIGIN || '*')
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS')
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-API-Key, Accept, MCP-Protocol-Version, Mcp-Session-Id')
    res.setHeader('Access-Control-Expose-Headers', 'MCP-Protocol-Version')

    if ((req.method || 'GET').toUpperCase() === 'OPTIONS') {
        return res.status(200).end()
    }

    if (!process.env.DATABASE_URL) {
        console.error('DATABASE_URL is not configured')
        return res.status(500).json({ error: 'Server database is not configured' })
    }

    if (!process.env.JWT_SECRET || !process.env.JWT_SECRET.trim()) {
        console.error('JWT_SECRET is not configured')
        return res.status(500).json({ error: 'Server authentication is not configured' })
    }

    try {
        const handler = getHandler()
        return await handler(req, res)
    } catch (err) {
        console.error(err)
        return res.status(500).json({ error: 'Server error' })
    }
}
