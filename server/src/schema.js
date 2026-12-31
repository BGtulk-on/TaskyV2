const CURRENT_SCHEMA_VERSION = 4

async function initDb(sql) {
    try {
        const meta = await sql`
            SELECT
                version,
                to_regclass('public.users') AS t_users,
                to_regclass('public.tsk_list') AS t_tasks,
                to_regclass('public.task_shares') AS t_shares,
                to_regclass('public.task_comments') AS t_comments,
                to_regclass('public.idx_task_comments_task_id_id') AS i_comments,
                to_regclass('public.mcp_tokens') AS t_mcp_tokens,
                to_regclass('public.idx_mcp_tokens_user_id') AS i_mcp_tokens_u,
                to_regclass('public.revoked_tokens') AS t_revoked,
                to_regclass('public.rate_limits') AS t_rates,
                to_regclass('public.idx_tsk_list_user_parent') AS i_tasks_up,
                to_regclass('public.idx_task_shares_user_task') AS i_shares_ut
            FROM schema_meta
            WHERE id = 1
        `
        if (
            meta.length > 0 &&
            Number(meta[0].version) >= CURRENT_SCHEMA_VERSION &&
            meta[0].t_users &&
            meta[0].t_tasks &&
            meta[0].t_shares &&
            meta[0].t_comments &&
            meta[0].i_comments &&
            meta[0].t_mcp_tokens &&
            meta[0].i_mcp_tokens_u &&
            meta[0].t_revoked &&
            meta[0].t_rates &&
            meta[0].i_tasks_up &&
            meta[0].i_shares_ut
        ) {
            return
        }
    } catch (err) {
        if (err?.code !== '42P01') {
            throw err
        }
    }

    await sql`
        CREATE TABLE IF NOT EXISTS users (
            id SERIAL PRIMARY KEY,
            username TEXT NOT NULL UNIQUE,
            email TEXT NOT NULL UNIQUE,
            password TEXT NOT NULL,
            profile_pic TEXT
        )
    `

    await sql`
        CREATE TABLE IF NOT EXISTS tsk_list (
            id SERIAL PRIMARY KEY,
            name TEXT NOT NULL,
            parent_id INTEGER REFERENCES tsk_list(id) ON DELETE CASCADE,
            user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            is_done INTEGER NOT NULL DEFAULT 0,
            is_expanded INTEGER NOT NULL DEFAULT 1,
            description TEXT NOT NULL DEFAULT '',
            start_date TEXT NOT NULL DEFAULT '',
            end_date TEXT NOT NULL DEFAULT '',
            assigned_to TEXT NOT NULL DEFAULT '',
            links TEXT NOT NULL DEFAULT '',
            notes TEXT NOT NULL DEFAULT '',
            priority TEXT NOT NULL DEFAULT ''
        )
    `

    await sql`
        CREATE TABLE IF NOT EXISTS task_shares (
            id SERIAL PRIMARY KEY,
            task_id INTEGER NOT NULL REFERENCES tsk_list(id) ON DELETE CASCADE,
            user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            UNIQUE (task_id, user_id)
        )
    `

    await Promise.all([
        sql`
            CREATE TABLE IF NOT EXISTS task_comments (
                id SERIAL PRIMARY KEY,
                task_id INTEGER NOT NULL REFERENCES tsk_list(id) ON DELETE CASCADE,
                user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                body TEXT NOT NULL,
                created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                edited_at TIMESTAMPTZ
            )
        `,
        sql`
            CREATE TABLE IF NOT EXISTS mcp_tokens (
                id SERIAL PRIMARY KEY,
                user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                name TEXT NOT NULL,
                token_prefix TEXT NOT NULL,
                token_hash TEXT NOT NULL UNIQUE,
                scopes TEXT NOT NULL DEFAULT 'read,write',
                last_used_at TIMESTAMPTZ,
                created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                revoked_at TIMESTAMPTZ
            )
        `,
        sql`
            CREATE TABLE IF NOT EXISTS revoked_tokens (
                jti TEXT PRIMARY KEY,
                expires_at TIMESTAMPTZ NOT NULL
            )
        `,
        sql`
            CREATE TABLE IF NOT EXISTS rate_limits (
                key TEXT PRIMARY KEY,
                count INTEGER NOT NULL,
                reset_at TIMESTAMPTZ NOT NULL
            )
        `,
        sql`
            CREATE TABLE IF NOT EXISTS schema_meta (
                id INTEGER PRIMARY KEY CHECK (id = 1),
                version INTEGER NOT NULL
            )
        `
    ])

    // Clean orphaned or duplicate rows so legacy databases can accept constraints safely
    await sql`
        DELETE FROM task_shares
        WHERE task_id IS NULL
           OR user_id IS NULL
           OR NOT EXISTS (SELECT 1 FROM tsk_list t WHERE t.id = task_shares.task_id)
           OR NOT EXISTS (SELECT 1 FROM users u WHERE u.id = task_shares.user_id)
    `

    await sql`
        DELETE FROM task_shares ts
        USING task_shares dup
        WHERE ts.id > dup.id
          AND ts.task_id = dup.task_id
          AND ts.user_id = dup.user_id
    `

    await sql`
        UPDATE tsk_list t
        SET parent_id = NULL
        WHERE t.parent_id IS NOT NULL
          AND NOT EXISTS (SELECT 1 FROM tsk_list p WHERE p.id = t.parent_id)
    `

    await sql`
        DO $$
        BEGIN
            IF NOT EXISTS (
                SELECT 1
                FROM pg_constraint c
                JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
                WHERE c.conrelid = 'tsk_list'::regclass
                  AND c.contype = 'f'
                  AND array_length(c.conkey, 1) = 1
                  AND a.attname = 'parent_id'
            ) THEN
                ALTER TABLE tsk_list
                    ADD CONSTRAINT fk_tsk_list_parent
                    FOREIGN KEY (parent_id) REFERENCES tsk_list(id) ON DELETE CASCADE;
            END IF;
        EXCEPTION WHEN duplicate_object THEN NULL;
        END $$
    `

    await sql`
        DO $$
        BEGIN
            IF NOT EXISTS (
                SELECT 1
                FROM pg_constraint c
                JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
                WHERE c.conrelid = 'tsk_list'::regclass
                  AND c.contype = 'f'
                  AND array_length(c.conkey, 1) = 1
                  AND a.attname = 'user_id'
            ) THEN
                ALTER TABLE tsk_list
                    ADD CONSTRAINT fk_tsk_list_user
                    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE;
            END IF;
        EXCEPTION WHEN duplicate_object THEN NULL;
        END $$
    `

    await sql`
        DO $$
        BEGIN
            IF NOT EXISTS (
                SELECT 1
                FROM pg_constraint c
                JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
                WHERE c.conrelid = 'task_shares'::regclass
                  AND c.contype = 'f'
                  AND array_length(c.conkey, 1) = 1
                  AND a.attname = 'task_id'
            ) THEN
                ALTER TABLE task_shares
                    ADD CONSTRAINT fk_task_shares_task
                    FOREIGN KEY (task_id) REFERENCES tsk_list(id) ON DELETE CASCADE;
            END IF;
        EXCEPTION WHEN duplicate_object THEN NULL;
        END $$
    `

    await sql`
        DO $$
        BEGIN
            IF NOT EXISTS (
                SELECT 1
                FROM pg_constraint c
                JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
                WHERE c.conrelid = 'task_shares'::regclass
                  AND c.contype = 'f'
                  AND array_length(c.conkey, 1) = 1
                  AND a.attname = 'user_id'
            ) THEN
                ALTER TABLE task_shares
                    ADD CONSTRAINT fk_task_shares_user
                    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE;
            END IF;
        EXCEPTION WHEN duplicate_object THEN NULL;
        END $$
    `

    await sql`
        DO $$
        BEGIN
            IF NOT EXISTS (
                SELECT 1
                FROM pg_constraint c
                WHERE c.conrelid = 'task_shares'::regclass
                  AND c.contype = 'u'
                  AND (
                      SELECT array_agg(a.attname::text ORDER BY a.attname)
                      FROM unnest(c.conkey) AS k(attnum)
                      JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.attnum
                  ) = ARRAY['task_id', 'user_id']
            ) THEN
                ALTER TABLE task_shares
                    ADD CONSTRAINT uq_task_shares_task_user
                    UNIQUE (task_id, user_id);
            END IF;
        EXCEPTION WHEN duplicate_object THEN NULL;
        END $$
    `

    await Promise.all([
        sql`CREATE INDEX IF NOT EXISTS idx_tsk_list_user_id ON tsk_list(user_id)`,
        sql`CREATE INDEX IF NOT EXISTS idx_tsk_list_parent_id ON tsk_list(parent_id)`,
        sql`CREATE INDEX IF NOT EXISTS idx_tsk_list_user_parent ON tsk_list(user_id, parent_id)`,
        sql`CREATE INDEX IF NOT EXISTS idx_task_shares_task_id ON task_shares(task_id)`,
        sql`CREATE INDEX IF NOT EXISTS idx_task_shares_user_id ON task_shares(user_id)`,
        sql`CREATE INDEX IF NOT EXISTS idx_task_shares_user_task ON task_shares(user_id, task_id)`,
        sql`CREATE INDEX IF NOT EXISTS idx_task_comments_task_id_id ON task_comments(task_id, id)`,
        sql`CREATE INDEX IF NOT EXISTS idx_mcp_tokens_user_id ON mcp_tokens(user_id)`,
        sql`CREATE INDEX IF NOT EXISTS idx_revoked_tokens_expires_at ON revoked_tokens(expires_at)`,
        sql`CREATE INDEX IF NOT EXISTS idx_rate_limits_reset_at ON rate_limits(reset_at)`
    ])

    await sql`
        INSERT INTO schema_meta (id, version)
        VALUES (1, ${CURRENT_SCHEMA_VERSION})
        ON CONFLICT (id) DO UPDATE SET version = EXCLUDED.version
    `
}

module.exports = { initDb, CURRENT_SCHEMA_VERSION }
