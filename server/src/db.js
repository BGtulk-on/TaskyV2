const { neon } = require('@neondatabase/serverless')
const { Pool } = require('pg')

function createSqlClient(databaseUrl) {
    if (!databaseUrl || typeof databaseUrl !== 'string' || !databaseUrl.trim()) {
        throw new Error('DATABASE_URL environment variable is required')
    }

    let hostname = ''
    try {
        hostname = new URL(databaseUrl).hostname.toLowerCase()
    } catch {
        throw new Error('DATABASE_URL must be a valid PostgreSQL connection URL')
    }

    if (hostname.endsWith('.neon.tech')) {
        const sql = neon(databaseUrl)
        if (typeof sql.end !== 'function') {
            sql.end = async () => {}
        }
        return sql
    }

    const pool = new Pool({
        connectionString: databaseUrl,
        max: 10,
        idleTimeoutMillis: 30000,
        connectionTimeoutMillis: 5000
    })

    async function sql(strings, ...values) {
        if (!Array.isArray(strings) || strings.length === 0) {
            throw new Error('sql must be called as a tagged template literal')
        }

        let text = strings[0]
        for (let i = 0; i < values.length; i++) {
            text += `$${i + 1}${strings[i + 1]}`
        }

        const result = await pool.query(text, values)
        return result.rows
    }

    sql.end = () => pool.end()
    return sql
}

module.exports = { createSqlClient }
