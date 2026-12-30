require('dotenv').config()
const express = require('express')
const cors = require('cors')
const helmet = require('helmet')

const { createSqlClient } = require('./src/db')
const { initDb } = require('./src/schema')
const { createApiHandler } = require('./src/handler')

if (!process.env.DATABASE_URL || !process.env.DATABASE_URL.trim()) {
    console.error('Error: DATABASE_URL is not set in .env file or environment variables.')
    process.exit(1)
}

if (!process.env.JWT_SECRET || !process.env.JWT_SECRET.trim()) {
    console.error('Error: JWT_SECRET is not set in .env file or environment variables.')
    process.exit(1)
}

const sql = createSqlClient(process.env.DATABASE_URL)

const allowedOrigins = process.env.CORS_ORIGIN
    ? process.env.CORS_ORIGIN.split(',').map(origin => origin.trim()).filter(Boolean)
    : ['http://localhost:5173']

const app = express()
app.use(helmet({
    crossOriginResourcePolicy: false
}))
app.use(cors({
    origin: allowedOrigins,
    methods: ['GET', 'POST'],
    credentials: true
}))
app.use(express.json({ limit: '2mb' }))
app.use(express.urlencoded({ limit: '2mb', extended: true }))

const apiHandler = createApiHandler({
    sql,
    jwtSecret: process.env.JWT_SECRET,
    googleClientId: process.env.GOOGLE_CLIENT_ID,
    githubClientId: process.env.GITHUB_CLIENT_ID,
    githubClientSecret: process.env.GITHUB_CLIENT_SECRET
})

app.use((req, res) => apiHandler(req, res))

app.use((err, _req, res, _next) => {
    void _next
    if (err && err.type === 'entity.too.large') {
        return res.status(413).json({ error: 'Payload too large' })
    }
    if (err && err.type === 'entity.parse.failed') {
        return res.status(400).json({ error: 'Invalid JSON body' })
    }
    console.error(err)
    return res.status(500).json({ error: 'Server error' })
})

const PORT = process.env.PORT || 3001

async function start() {
    try {
        await initDb(sql)
        const server = app.listen(PORT, () => {
            console.log(`Server running on port ${PORT}`)
        })

        const shutdown = async () => {
            server.close(async () => {
                await sql.end().catch(() => {})
                process.exit(0)
            })
        }
        process.on('SIGTERM', shutdown)
        process.on('SIGINT', shutdown)
    } catch (err) {
        console.error('Failed to initialize database:', err)
        await sql.end().catch(() => {})
        process.exit(1)
    }
}

start()
