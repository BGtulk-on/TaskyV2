async function canAccessTask(sql, taskId, userId) {
    const rows = await sql`
        WITH RECURSIVE Ancestors AS (
            SELECT id, parent_id, user_id
            FROM tsk_list
            WHERE id = ${taskId}
            UNION
            SELECT t.id, t.parent_id, t.user_id
            FROM tsk_list t
            JOIN Ancestors a ON t.id = a.parent_id
        )
        SELECT
            EXISTS (SELECT 1 FROM Ancestors WHERE id = ${taskId}) AS exists,
            EXISTS (
                SELECT 1
                FROM Ancestors a
                WHERE a.user_id = ${userId}
                   OR EXISTS (
                       SELECT 1
                       FROM task_shares ts
                       WHERE ts.task_id = a.id AND ts.user_id = ${userId}
                   )
            ) AS allowed
    `
    return {
        exists: Boolean(rows[0]?.exists),
        allowed: Boolean(rows[0]?.allowed)
    }
}

async function canDeleteTask(sql, taskId, userId) {
    const rows = await sql`
        WITH RECURSIVE Ancestors AS (
            SELECT id, parent_id, user_id
            FROM tsk_list
            WHERE id = ${taskId}
            UNION
            SELECT t.id, t.parent_id, t.user_id
            FROM tsk_list t
            JOIN Ancestors a ON t.id = a.parent_id
        )
        SELECT
            EXISTS (SELECT 1 FROM Ancestors WHERE id = ${taskId}) AS exists,
            EXISTS (SELECT 1 FROM Ancestors a WHERE a.user_id = ${userId}) AS allowed
    `
    return {
        exists: Boolean(rows[0]?.exists),
        allowed: Boolean(rows[0]?.allowed)
    }
}

async function getVisibleTasks(sql, userId) {
    const rows = await sql`
        WITH RECURSIVE VisibleTasks AS (
            SELECT t.*
            FROM tsk_list t
            WHERE (
                t.user_id = ${userId}
                AND (
                    t.parent_id IS NULL
                    OR NOT EXISTS (
                        SELECT 1
                        FROM tsk_list p
                        WHERE p.id = t.parent_id AND p.user_id = ${userId}
                    )
                )
            )
            OR EXISTS (
                SELECT 1
                FROM task_shares ts
                WHERE ts.task_id = t.id AND ts.user_id = ${userId}
            )
            UNION
            SELECT t.*
            FROM tsk_list t
            JOIN VisibleTasks vt ON t.parent_id = vt.id
        )
        SELECT vt.*, u.username AS owner_name
        FROM VisibleTasks vt
        LEFT JOIN users u ON u.id = vt.user_id
        ORDER BY vt.id
    `

    const taskIds = rows.map(r => r.id)
    const shares = taskIds.length > 0
        ? await sql`
            SELECT ts.task_id, u.id, u.username, u.profile_pic
            FROM task_shares ts
            JOIN users u ON ts.user_id = u.id
            WHERE ts.task_id = ANY(${taskIds}::int[])
            ORDER BY ts.task_id, u.id
        `
        : []

    const sharesMap = new Map()
    for (const share of shares) {
        if (!sharesMap.has(share.task_id)) {
            sharesMap.set(share.task_id, [])
        }
        sharesMap.get(share.task_id).push(share)
    }

    return rows.map(row => ({
        ...row,
        contributors: sharesMap.get(row.id) || []
    }))
}

async function computeTreeDigest(sql, userId) {
    const rows = await sql`
        WITH RECURSIVE VisibleTasks AS (
            SELECT t.id, t.parent_id, t.name, t.is_done, t.priority, t.description,
                   t.start_date, t.end_date, t.assigned_to, t.links, t.notes
            FROM tsk_list t
            WHERE (
                t.user_id = ${userId}
                AND (
                    t.parent_id IS NULL
                    OR NOT EXISTS (
                        SELECT 1
                        FROM tsk_list p
                        WHERE p.id = t.parent_id AND p.user_id = ${userId}
                    )
                )
            )
            OR EXISTS (
                SELECT 1
                FROM task_shares ts
                WHERE ts.task_id = t.id AND ts.user_id = ${userId}
            )
            UNION
            SELECT t.id, t.parent_id, t.name, t.is_done, t.priority, t.description,
                   t.start_date, t.end_date, t.assigned_to, t.links, t.notes
            FROM tsk_list t
            JOIN VisibleTasks vt ON t.parent_id = vt.id
        ),
        TaskContributors AS (
            SELECT ts.task_id,
                   string_agg(u.id::text || ':' || u.username, ',' ORDER BY u.id) AS contributors
            FROM task_shares ts
            JOIN users u ON ts.user_id = u.id
            WHERE ts.task_id IN (SELECT id FROM VisibleTasks)
            GROUP BY ts.task_id
        )
        SELECT md5(COALESCE(string_agg(
            vt.id::text || '|' ||
            COALESCE(vt.parent_id::text, '') || '|' ||
            COALESCE(vt.name, '') || '|' ||
            COALESCE(vt.is_done::text, '0') || '|' ||
            COALESCE(vt.priority, '') || '|' ||
            COALESCE(vt.description, '') || '|' ||
            COALESCE(vt.start_date, '') || '|' ||
            COALESCE(vt.end_date, '') || '|' ||
            COALESCE(vt.assigned_to, '') || '|' ||
            COALESCE(vt.links, '') || '|' ||
            COALESCE(vt.notes, '') || '|' ||
            COALESCE(tc.contributors, ''),
            E'\n' ORDER BY vt.id
        ), '')) AS digest
        FROM VisibleTasks vt
        LEFT JOIN TaskContributors tc ON tc.task_id = vt.id
    `
    return rows[0]?.digest || ''
}

async function deleteTaskSubtree(sql, taskId) {
    await sql`
        WITH RECURSIVE SubTasks AS (
            SELECT id FROM tsk_list WHERE id = ${taskId}
            UNION
            SELECT t.id FROM tsk_list t
            JOIN SubTasks st ON t.parent_id = st.id
        )
        DELETE FROM task_shares
        WHERE task_id IN (SELECT id FROM SubTasks)
    `

    await sql`
        WITH RECURSIVE SubTasks AS (
            SELECT id FROM tsk_list WHERE id = ${taskId}
            UNION
            SELECT t.id FROM tsk_list t
            JOIN SubTasks st ON t.parent_id = st.id
        )
        DELETE FROM tsk_list
        WHERE id IN (SELECT id FROM SubTasks)
    `
}

async function propagateUsernameRename(sql, oldUsername, newUsername) {
    await sql`
        UPDATE tsk_list
        SET assigned_to = (
            SELECT string_agg(
                CASE WHEN trim(tok) = ${oldUsername} THEN ${newUsername} ELSE trim(tok) END,
                ', ' ORDER BY ord
            )
            FROM unnest(string_to_array(assigned_to, ',')) WITH ORDINALITY AS u(tok, ord)
        )
        WHERE assigned_to <> ''
          AND EXISTS (
              SELECT 1
              FROM unnest(string_to_array(assigned_to, ',')) AS tok
              WHERE trim(tok) = ${oldUsername}
          )
    `
}

module.exports = {
    canAccessTask,
    canDeleteTask,
    getVisibleTasks,
    computeTreeDigest,
    deleteTaskSubtree,
    propagateUsernameRename
}
