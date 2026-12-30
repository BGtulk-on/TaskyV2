async function initDb(sql) {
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

    await sql`
        CREATE TABLE IF NOT EXISTS revoked_tokens (
            jti TEXT PRIMARY KEY,
            expires_at TIMESTAMPTZ NOT NULL
        )
    `

    await sql`
        CREATE TABLE IF NOT EXISTS rate_limits (
            key TEXT PRIMARY KEY,
            count INTEGER NOT NULL,
            reset_at TIMESTAMPTZ NOT NULL
        )
    `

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

    await sql`CREATE INDEX IF NOT EXISTS idx_tsk_list_user_id ON tsk_list(user_id)`
    await sql`CREATE INDEX IF NOT EXISTS idx_tsk_list_parent_id ON tsk_list(parent_id)`
    await sql`CREATE INDEX IF NOT EXISTS idx_task_shares_task_id ON task_shares(task_id)`
    await sql`CREATE INDEX IF NOT EXISTS idx_task_shares_user_id ON task_shares(user_id)`
    await sql`CREATE INDEX IF NOT EXISTS idx_revoked_tokens_expires_at ON revoked_tokens(expires_at)`
    await sql`CREATE INDEX IF NOT EXISTS idx_rate_limits_reset_at ON rate_limits(reset_at)`
}

module.exports = { initDb }
