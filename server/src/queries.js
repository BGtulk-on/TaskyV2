const crypto = require('crypto')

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
        ),
        TaskContributors AS (
            SELECT
                ts.task_id,
                json_agg(
                    json_build_object(
                        'task_id', ts.task_id,
                        'id', u.id,
                        'username', u.username,
                        'profile_pic', u.profile_pic
                    )
                    ORDER BY u.id
                ) AS contributors
            FROM task_shares ts
            JOIN users u ON ts.user_id = u.id
            WHERE ts.task_id IN (SELECT id FROM VisibleTasks)
            GROUP BY ts.task_id
        )
        SELECT
            vt.*,
            u.username AS owner_name,
            COALESCE(tc.contributors, '[]'::json) AS contributors
        FROM VisibleTasks vt
        LEFT JOIN users u ON u.id = vt.user_id
        LEFT JOIN TaskContributors tc ON tc.task_id = vt.id
        ORDER BY vt.id
    `

    return rows.map(row => ({
        ...row,
        contributors: Array.isArray(row.contributors) ? row.contributors : []
    }))
}

function computeDigestFromTasks(tasks) {
    const list = Array.isArray(tasks) ? [...tasks] : []
    list.sort((a, b) => Number(a.id) - Number(b.id))

    const joined = list.map(t => {
        const contributors = Array.isArray(t.contributors) ? [...t.contributors] : []
        contributors.sort((a, b) => Number(a.id) - Number(b.id))
        const contributorsStr = contributors.map(c => `${c.id}:${c.username}`).join(',')
        return `${t.id}|${t.parent_id ?? ''}|${t.name ?? ''}|${t.is_done ?? 0}|${t.priority ?? ''}|${t.description ?? ''}|${t.start_date ?? ''}|${t.end_date ?? ''}|${t.assigned_to ?? ''}|${t.links ?? ''}|${t.notes ?? ''}|${contributorsStr}`
    }).join('\n')

    return crypto.createHash('md5').update(joined).digest('hex')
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
    const rows = await sql`
        WITH RECURSIVE SubTasks AS (
            SELECT id FROM tsk_list WHERE id = ${taskId}
            UNION
            SELECT t.id FROM tsk_list t
            JOIN SubTasks st ON t.parent_id = st.id
        ),
        del_shares AS (
            DELETE FROM task_shares
            WHERE task_id IN (SELECT id FROM SubTasks)
        )
        DELETE FROM tsk_list
        WHERE id IN (SELECT id FROM SubTasks)
        RETURNING id
    `
    return rows.map(r => Number(r.id))
}

async function isDescendantTask(sql, ancestorId, candidateId) {
    if (Number(ancestorId) === Number(candidateId)) return true
    const rows = await sql`
        WITH RECURSIVE SubTasks AS (
            SELECT id FROM tsk_list WHERE id = ${ancestorId}
            UNION
            SELECT t.id FROM tsk_list t
            JOIN SubTasks st ON t.parent_id = st.id
        )
        SELECT EXISTS (SELECT 1 FROM SubTasks WHERE id = ${candidateId}) AS is_descendant
    `
    return Boolean(rows[0]?.is_descendant)
}

async function updateSubtreeDone(sql, taskId, isDone) {
    const rows = await sql`
        WITH RECURSIVE SubTasks AS (
            SELECT id FROM tsk_list WHERE id = ${taskId}
            UNION
            SELECT t.id FROM tsk_list t
            JOIN SubTasks st ON t.parent_id = st.id
        )
        UPDATE tsk_list
        SET is_done = ${isDone}
        WHERE id IN (SELECT id FROM SubTasks)
          AND id <> ${taskId}
        RETURNING id
    `
    return rows.map(r => Number(r.id))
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
    computeDigestFromTasks,
    computeTreeDigest,
    deleteTaskSubtree,
    isDescendantTask,
    updateSubtreeDone,
    propagateUsernameRename
}
