const {
    canAccessTask,
    canDeleteTask,
    getVisibleTasks,
    computeDigestFromTasks,
    computeTreeDigest,
    deleteTaskSubtree,
    isDescendantTask,
    updateSubtreeDone
} = require('./queries')
const {
    parsePositiveInt,
    coerceFlag,
    isValidIsoDate,
    validateTaskName,
    validateAssignedTo,
    validateTaskDetailField,
    validateCommentBody
} = require('./validation')

const MAX_PG_INT = 2147483647
const MAX_CREATE_TREE_NODES = 50
const MAX_CREATE_TREE_DEPTH = 10
const MAX_BATCH_UPDATES = 50

const SUPPORTED_PROTOCOL_VERSIONS = [
    '2025-11-25',
    '2025-06-18',
    '2025-03-26',
    '2024-11-05'
]
const DEFAULT_PROTOCOL_VERSION = '2025-06-18'

const MCP_SERVER_INFO = {
    name: 'tasky',
    title: 'Tasky MCP Server',
    version: '1.0.0'
}

const MCP_INSTRUCTIONS = [
    'Tasky organizes work as a recursive task tree: root tasks are projects and nested children are subtasks.',
    'Field rules: name max 50 chars; description (Markdown), notes, and links (newline-separated URLs) max 1000 chars each; priority is "", "High", "Medium", or "Low"; start_date/end_date are YYYY-MM-DD; assigned_to is comma-separated usernames; comments support Markdown up to 4000 chars.',
    'Workflow tips: start with get_workspace (include_details=false by default) for compact tree orientation; use get_task for full single-task context (ancestors, subtree, contributors, comments in one call); use create_task with nested children to scaffold an entire project or subtree in one call; use batch_update_tasks to update multiple tasks in one call; log progress summaries with add_comment; use get_digest to detect external changes.',
    'Permissions: contributors can edit, add subtasks, and comment inside shared subtrees; only owners (or ancestor owners) can delete tasks or manage sharing.'
].join(' ')

const PRIORITY_RANK = { High: 0, Medium: 1, Low: 2 }

const STATIC_RESOURCES = [
    {
        uri: 'tasky://workspace',
        name: 'workspace',
        title: 'Tasky Workspace Overview',
        description: 'Compact recursive overview of owned and shared projects, digest, and workspace stats.',
        mimeType: 'application/json'
    },
    {
        uri: 'tasky://tasks/open',
        name: 'open-tasks',
        title: 'Open Tasks',
        description: 'All incomplete tasks across owned and shared projects with breadcrumb paths.',
        mimeType: 'application/json'
    },
    {
        uri: 'tasky://tasks/due',
        name: 'due-tasks',
        title: 'Due & Overdue Tasks',
        description: 'Open tasks that are overdue or due within the next 7 days, sorted by due date.',
        mimeType: 'application/json'
    },
    {
        uri: 'tasky://tasks/mine',
        name: 'my-assigned-tasks',
        title: 'Assigned to Me',
        description: 'Open tasks assigned to the authenticated user.',
        mimeType: 'application/json'
    }
]

const RESOURCE_TEMPLATES = [
    {
        uriTemplate: 'tasky://task/{taskId}',
        name: 'task-detail',
        title: 'Task Details',
        description: 'Full task details including ancestors, permissions, contributors, subtasks, and comments.',
        mimeType: 'application/json'
    },
    {
        uriTemplate: 'tasky://task/{taskId}/comments',
        name: 'task-comments',
        title: 'Task Comments',
        description: 'Chronological comments timeline for a specific task.',
        mimeType: 'application/json'
    }
]

const PROMPTS = [
    {
        name: 'daily_briefing',
        title: 'Daily Briefing',
        description: 'Inspect the workspace and produce a prioritized daily execution plan.',
        arguments: []
    },
    {
        name: 'plan_project',
        title: 'Plan Project Tree',
        description: 'Decompose a goal into a clean Tasky task tree and create it in one call.',
        arguments: [
            {
                name: 'goal',
                description: 'Project or feature goal to decompose into tasks and subtasks.',
                required: true
            },
            {
                name: 'parent_id',
                description: 'Optional existing task ID to attach the new subtree under.',
                required: false
            }
        ]
    },
    {
        name: 'work_on_task',
        title: 'Work on Task',
        description: 'Load full context for a task, execute subtasks, update statuses, and post a summary comment.',
        arguments: [
            {
                name: 'task_id',
                description: 'ID of the Tasky task to work on.',
                required: true
            }
        ]
    },
    {
        name: 'triage_workspace',
        title: 'Triage Workspace',
        description: 'Audit open tasks for overdue items, missing priorities, or unclear descriptions and clean them up.',
        arguments: [
            {
                name: 'project_id',
                description: 'Optional root project/task ID to limit triage scope.',
                required: false
            }
        ]
    }
]

function hasWriteScope(scopes) {
    if (!scopes) return false
    if (scopes instanceof Set) return scopes.has('write')
    if (Array.isArray(scopes)) return scopes.includes('write')
    if (typeof scopes === 'string') {
        return scopes.split(',').map(s => s.trim().toLowerCase()).includes('write')
    }
    return false
}

function parsePgInt(value) {
    const parsed = parsePositiveInt(value)
    return parsed && parsed <= MAX_PG_INT ? parsed : null
}

function parseAssignees(raw) {
    if (!raw || typeof raw !== 'string') return []
    return raw.split(',').map(s => s.trim()).filter(Boolean)
}

function getUtcTodayMs() {
    const now = new Date()
    return Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())
}

function parseUtcDateMs(value) {
    if (!value || typeof value !== 'string' || !isValidIsoDate(value)) return null
    const [y, m, d] = value.split('-').map(Number)
    return Date.UTC(y, m - 1, d)
}

function computeDueMeta(endDate, isDone) {
    if (isDone || !endDate) {
        return { due_status: null, days_until_due: null }
    }
    const endMs = parseUtcDateMs(endDate)
    if (endMs === null) {
        return { due_status: null, days_until_due: null }
    }
    const days = Math.round((endMs - getUtcTodayMs()) / 86400000)
    if (days < 0) return { due_status: 'overdue', days_until_due: days }
    if (days === 0) return { due_status: 'due_today', days_until_due: 0 }
    if (days <= 3) return { due_status: 'due_soon', days_until_due: days }
    return { due_status: 'upcoming', days_until_due: days }
}

function sanitizeContributors(contributors) {
    if (!Array.isArray(contributors)) return []
    return contributors.map(c => ({
        id: Number(c.id),
        username: String(c.username || '')
    }))
}

function sanitizeTaskRow(row, { includeDetails = true, includeUiFlags = false } = {}) {
    const isDone = Boolean(Number(row.is_done))
    const endDate = row.end_date || ''
    const { due_status, days_until_due } = computeDueMeta(endDate, isDone)

    const out = {
        id: Number(row.id),
        parent_id: row.parent_id == null ? null : Number(row.parent_id),
        name: row.name || '',
        owner_id: Number(row.user_id),
        is_done: isDone,
        priority: row.priority || '',
        start_date: row.start_date || '',
        end_date: endDate,
        assigned_to: row.assigned_to || '',
        due_status,
        days_until_due
    }

    if (row.owner_name !== undefined) {
        out.owner_name = row.owner_name || ''
    }
    if (Array.isArray(row.contributors)) {
        out.contributors = sanitizeContributors(row.contributors)
    }
    if (includeUiFlags) {
        out.is_expanded = Boolean(Number(row.is_expanded))
    }

    if (includeDetails) {
        out.description = row.description || ''
        out.notes = row.notes || ''
        out.links = row.links || ''
    } else {
        out.has_description = Boolean(row.description && String(row.description).trim().length > 0)
        out.has_notes = Boolean(row.notes && String(row.notes).trim().length > 0)
        out.has_links = Boolean(row.links && String(row.links).trim().length > 0)
    }

    return out
}

function compareTasksForTree(a, b) {
    const rankA = PRIORITY_RANK[a.priority] ?? 3
    const rankB = PRIORITY_RANK[b.priority] ?? 3
    if (rankA !== rankB) return rankA - rankB
    return Number(b.id) - Number(a.id)
}

function buildAncestorMap(rows) {
    const byId = new Map()
    for (const row of rows) {
        byId.set(Number(row.id), row)
    }

    const ancestorMap = new Map()
    for (const row of rows) {
        const id = Number(row.id)
        const ancestors = []
        const seen = new Set([id])
        let parentId = row.parent_id == null ? null : Number(row.parent_id)

        while (parentId !== null && byId.has(parentId) && !seen.has(parentId)) {
            seen.add(parentId)
            const parent = byId.get(parentId)
            ancestors.push({ id: Number(parent.id), name: parent.name || '' })
            parentId = parent.parent_id == null ? null : Number(parent.parent_id)
        }

        ancestors.reverse()
        ancestorMap.set(id, {
            ancestors,
            path: ancestors.map(a => a.name).join(' > ')
        })
    }

    return ancestorMap
}

function buildChildrenByParent(rows) {
    const byId = new Map()
    const childrenByParent = new Map()
    const roots = []

    for (const row of rows) {
        byId.set(Number(row.id), row)
        childrenByParent.set(Number(row.id), [])
    }

    for (const row of rows) {
        const pid = row.parent_id == null ? null : Number(row.parent_id)
        if (pid !== null && byId.has(pid)) {
            childrenByParent.get(pid).push(row)
        } else {
            roots.push(row)
        }
    }

    roots.sort(compareTasksForTree)
    for (const children of childrenByParent.values()) {
        children.sort(compareTasksForTree)
    }

    return { byId, childrenByParent, roots }
}

function collectVisibleSubtreeIds(childrenByParent, rootId) {
    const ids = new Set()
    const stack = [Number(rootId)]
    while (stack.length > 0) {
        const curr = stack.pop()
        if (ids.has(curr)) continue
        ids.add(curr)
        const children = childrenByParent.get(curr) || []
        for (const child of children) {
            stack.push(Number(child.id))
        }
    }
    return ids
}

function computeDescendantProgress(childrenByParent, rootId) {
    let done = 0
    let total = 0
    const stack = [...(childrenByParent.get(Number(rootId)) || [])]
    const seen = new Set()
    while (stack.length > 0) {
        const node = stack.pop()
        const id = Number(node.id)
        if (seen.has(id)) continue
        seen.add(id)
        total++
        if (Boolean(Number(node.is_done))) done++
        const kids = childrenByParent.get(id)
        if (kids) {
            for (const kid of kids) stack.push(kid)
        }
    }
    return { done, total }
}

function formatSubtreeNode(row, childrenByParent, { includeCompleted, includeDetails, maxDepth, depth }) {
    const childRows = childrenByParent.get(Number(row.id)) || []
    const isDone = Boolean(Number(row.is_done))

    const childNodes = []
    let truncatedChildrenCount = 0

    for (const childRow of childRows) {
        const formatted = formatSubtreeNode(childRow, childrenByParent, {
            includeCompleted,
            includeDetails,
            maxDepth,
            depth: depth + 1
        })
        if (formatted) {
            if (maxDepth !== null && depth >= maxDepth) {
                truncatedChildrenCount++
            } else {
                childNodes.push(formatted)
            }
        }
    }

    if (!includeCompleted && isDone && childNodes.length === 0 && truncatedChildrenCount === 0) {
        return null
    }

    const base = sanitizeTaskRow(row, { includeDetails })
    const progress = computeDescendantProgress(childrenByParent, row.id)
    base.progress = progress
    base.children = childNodes
    if (truncatedChildrenCount > 0) {
        base.truncated_children_count = truncatedChildrenCount
    }
    return base
}

function computeWorkspaceStats(rows, user, myProjectsCount, sharedProjectsCount) {
    const usernameLower = String(user.username || '').toLowerCase()
    let open = 0
    let completed = 0
    let overdue = 0
    let dueToday = 0
    let dueSoon = 0
    let assignedToMeOpen = 0

    for (const row of rows) {
        const isDone = Boolean(Number(row.is_done))
        if (isDone) {
            completed++
            continue
        }
        open++
        const { due_status } = computeDueMeta(row.end_date || '', false)
        if (due_status === 'overdue') overdue++
        else if (due_status === 'due_today') dueToday++
        else if (due_status === 'due_soon') dueSoon++

        if (usernameLower) {
            const assignees = parseAssignees(row.assigned_to).map(a => a.toLowerCase())
            if (assignees.includes(usernameLower)) {
                assignedToMeOpen++
            }
        }
    }

    return {
        total_tasks: rows.length,
        open_tasks: open,
        completed_tasks: completed,
        overdue_tasks: overdue,
        due_today_tasks: dueToday,
        due_soon_tasks: dueSoon,
        assigned_to_me_open: assignedToMeOpen,
        owned_projects_count: myProjectsCount,
        shared_projects_count: sharedProjectsCount
    }
}

function buildWorkspacePayload(rows, user, { includeCompleted = true, includeDetails = false, maxDepth = null } = {}) {
    const userId = Number(user.id)
    const { childrenByParent, roots } = buildChildrenByParent(rows)
    const myRoots = []
    const sharedRoots = []

    for (const root of roots) {
        if (Number(root.user_id) === userId) {
            myRoots.push(root)
        } else {
            sharedRoots.push(root)
        }
    }

    const buildList = (list) => list
        .map(row => formatSubtreeNode(row, childrenByParent, {
            includeCompleted,
            includeDetails,
            maxDepth,
            depth: 0
        }))
        .filter(Boolean)

    const myProjects = buildList(myRoots)
    const sharedProjects = buildList(sharedRoots)
    const stats = computeWorkspaceStats(rows, user, myRoots.length, sharedRoots.length)
    const digest = computeDigestFromTasks(rows)

    return {
        user: {
            id: userId,
            username: user.username,
            email: user.email
        },
        digest,
        stats,
        my_projects: myProjects,
        shared_projects: sharedProjects
    }
}

function runSearchOnRows(rows, user, args = {}) {
    const userId = Number(user.id)
    const usernameLower = String(user.username || '').toLowerCase()
    const { childrenByParent } = buildChildrenByParent(rows)
    const ancestorMap = buildAncestorMap(rows)

    const query = typeof args.query === 'string' ? args.query.trim().toLowerCase() : ''
    const status = args.status || 'all'
    const priority = args.priority || 'all'
    const assignedFilter = typeof args.assigned_to === 'string' ? args.assigned_to.trim() : ''
    const assignedLower = assignedFilter.toLowerCase()
    const due = args.due || 'all'
    const dueBefore = typeof args.due_before === 'string' && args.due_before.trim() ? args.due_before.trim() : null
    const dueAfter = typeof args.due_after === 'string' && args.due_after.trim() ? args.due_after.trim() : null
    const ownership = args.ownership || 'all'
    const sort = args.sort || 'priority'

    let limit = 50
    if (args.limit !== undefined && args.limit !== null) {
        const parsedLimit = parsePositiveInt(args.limit)
        if (!parsedLimit || parsedLimit > 200) {
            return { error: 'limit must be an integer between 1 and 200' }
        }
        limit = parsedLimit
    }

    if (dueBefore && !isValidIsoDate(dueBefore)) {
        return { error: 'Invalid due_before date format (expected YYYY-MM-DD)' }
    }
    if (dueAfter && !isValidIsoDate(dueAfter)) {
        return { error: 'Invalid due_after date format (expected YYYY-MM-DD)' }
    }

    let allowedIds = null
    if (args.subtree_of !== undefined && args.subtree_of !== null) {
        const rootId = parsePgInt(args.subtree_of)
        if (!rootId) return { error: 'Invalid subtree_of task ID' }
        if (!rows.some(r => Number(r.id) === rootId)) {
            return { error: `Task ${rootId} not found or not accessible` }
        }
        allowedIds = collectVisibleSubtreeIds(childrenByParent, rootId)
    }

    const matches = []
    for (const row of rows) {
        const id = Number(row.id)
        if (allowedIds && !allowedIds.has(id)) continue

        const isDone = Boolean(Number(row.is_done))
        if (status === 'open' && isDone) continue
        if (status === 'done' && !isDone) continue

        const rowPriority = row.priority || ''
        if (priority !== 'all') {
            if (priority === 'none') {
                if (rowPriority !== '') continue
            } else if (rowPriority !== priority) {
                continue
            }
        }

        const isShared = Number(row.user_id) !== userId
        if (ownership === 'owned' && isShared) continue
        if (ownership === 'shared' && !isShared) continue

        if (assignedFilter) {
            const assignees = parseAssignees(row.assigned_to).map(a => a.toLowerCase())
            if (assignedLower === 'unassigned') {
                if (assignees.length > 0) continue
            } else if (assignedLower === 'me') {
                if (!usernameLower || !assignees.includes(usernameLower)) continue
            } else if (!assignees.includes(assignedLower)) {
                continue
            }
        }

        const endDate = row.end_date || ''
        const dueMeta = computeDueMeta(endDate, isDone)
        if (due !== 'all') {
            if (due === 'has_date' && !endDate) continue
            if (due === 'no_date' && endDate) continue
            if (due === 'overdue' && dueMeta.due_status !== 'overdue') continue
            if (due === 'today' && dueMeta.due_status !== 'due_today') continue
            if (due === 'week') {
                if (dueMeta.days_until_due === null || dueMeta.days_until_due > 7) continue
            }
        }

        if (dueBefore && (!endDate || endDate > dueBefore)) continue
        if (dueAfter && (!endDate || endDate < dueAfter)) continue

        if (query) {
            const haystack = [
                row.name || '',
                row.description || '',
                row.notes || '',
                row.links || '',
                row.assigned_to || ''
            ].join('\n').toLowerCase()
            if (!haystack.includes(query)) continue
        }

        const children = childrenByParent.get(id) || []
        const openSubtaskCount = children.filter(c => !Boolean(Number(c.is_done))).length
        const item = sanitizeTaskRow(row, { includeDetails: true })
        item.path = ancestorMap.get(id)?.path || ''
        item.subtask_count = children.length
        item.open_subtask_count = openSubtaskCount
        item.is_shared = isShared
        matches.push(item)
    }

    matches.sort((a, b) => {
        if (sort === 'due_date') {
            const da = a.end_date || '9999-99-99'
            const db = b.end_date || '9999-99-99'
            if (da !== db) return da < db ? -1 : 1
            return (PRIORITY_RANK[a.priority] ?? 3) - (PRIORITY_RANK[b.priority] ?? 3)
        }
        if (sort === 'newest') return b.id - a.id
        if (sort === 'id') return a.id - b.id
        const rankA = PRIORITY_RANK[a.priority] ?? 3
        const rankB = PRIORITY_RANK[b.priority] ?? 3
        if (rankA !== rankB) return rankA - rankB
        return b.id - a.id
    })

    const sliced = matches.slice(0, limit)
    return {
        data: {
            total_matches: matches.length,
            returned: sliced.length,
            truncated: matches.length > sliced.length,
            tasks: sliced
        }
    }
}

async function fetchTaskComments(sql, taskId, { before = null, limit = 20 } = {}) {
    const safeLimit = Math.min(Math.max(1, Number(limit) || 20), 50)
    const fetchCount = safeLimit + 1
    const upperBound = before ? before - 1 : MAX_PG_INT

    const rows = await sql`
        SELECT tc.id, tc.task_id, tc.user_id, u.username, tc.body, tc.created_at, tc.edited_at
        FROM task_comments tc
        JOIN users u ON u.id = tc.user_id
        WHERE tc.task_id = ${taskId}
          AND tc.id <= ${upperBound}
        ORDER BY tc.id DESC
        LIMIT ${fetchCount}
    `

    const hasMore = rows.length > safeLimit
    const items = rows
        .slice(0, safeLimit)
        .reverse()
        .map(r => ({
            id: Number(r.id),
            task_id: Number(r.task_id),
            user_id: Number(r.user_id),
            username: r.username,
            body: r.body,
            created_at: r.created_at,
            edited_at: r.edited_at || null
        }))

    return { items, has_more: hasMore }
}

async function buildTaskDetailPayload(sql, user, taskId, { includeSubtasks = true, includeComments = true, commentsLimit = 20 } = {}) {
    const access = await canAccessTask(sql, taskId, user.id)
    if (!access.exists) return { error: `Task ${taskId} not found` }
    if (!access.allowed) return { error: `Not authorized to access task ${taskId}` }

    const queries = [
        canDeleteTask(sql, taskId, user.id),
        getVisibleTasks(sql, user.id)
    ]
    if (includeComments) {
        queries.push(fetchTaskComments(sql, taskId, { limit: commentsLimit }))
    }

    const [deleteAccess, visibleRows, commentsResult] = await Promise.all(queries)
    const { byId, childrenByParent } = buildChildrenByParent(visibleRows)
    const row = byId.get(Number(taskId))
    if (!row) {
        return { error: `Task ${taskId} not found or not accessible` }
    }

    const ancestorMap = buildAncestorMap(visibleRows)
    const { ancestors, path } = ancestorMap.get(Number(taskId)) || { ancestors: [], path: '' }

    const direct = sanitizeContributors(row.contributors)
    const inherited = []
    const seenInherited = new Set()
    const assignableSet = new Set()

    if (row.owner_name) assignableSet.add(row.owner_name)
    for (const c of direct) {
        if (c.username) assignableSet.add(c.username)
    }

    for (const anc of ancestors) {
        const ancRow = byId.get(Number(anc.id))
        if (!ancRow) continue
        if (ancRow.owner_name) assignableSet.add(ancRow.owner_name)
        for (const c of sanitizeContributors(ancRow.contributors)) {
            if (c.username) assignableSet.add(c.username)
            const key = `${c.id}:${anc.id}`
            if (!seenInherited.has(key)) {
                seenInherited.add(key)
                inherited.push({
                    id: c.id,
                    username: c.username,
                    from_task_id: anc.id,
                    from_task_name: anc.name
                })
            }
        }
    }

    if (user.username) assignableSet.add(user.username)

    const progress = computeDescendantProgress(childrenByParent, taskId)
    const result = {
        task: sanitizeTaskRow(row, { includeDetails: true, includeUiFlags: true }),
        ancestors,
        path,
        permissions: {
            can_edit: true,
            can_delete: deleteAccess.allowed,
            can_share: Number(row.user_id) === Number(user.id)
        },
        contributors: {
            direct,
            inherited,
            assignable_usernames: Array.from(assignableSet).sort((a, b) => a.localeCompare(b))
        },
        progress
    }

    if (includeSubtasks) {
        const childRows = childrenByParent.get(Number(taskId)) || []
        result.subtasks = childRows
            .map(childRow => formatSubtreeNode(childRow, childrenByParent, {
                includeCompleted: true,
                includeDetails: true,
                maxDepth: null,
                depth: 0
            }))
            .filter(Boolean)
    }

    if (includeComments) {
        result.comments = commentsResult
    }

    return { data: result }
}

function validateCreateNode(node, path, depth, counter) {
    if (!node || typeof node !== 'object' || Array.isArray(node)) {
        return { error: `${path}: task node must be an object` }
    }
    if (depth > MAX_CREATE_TREE_DEPTH) {
        return { error: `${path}: maximum nesting depth of ${MAX_CREATE_TREE_DEPTH} exceeded` }
    }

    counter.count++
    if (counter.count > MAX_CREATE_TREE_NODES) {
        return { error: `Cannot create more than ${MAX_CREATE_TREE_NODES} tasks in a single call` }
    }

    const nameCheck = validateTaskName(node.name)
    if (nameCheck.error) return { error: `${path}.name: ${nameCheck.error}` }

    const assignedCheck = validateAssignedTo(node.assigned_to)
    if (assignedCheck.error) return { error: `${path}.assigned_to: ${assignedCheck.error}` }

    const detailFields = ['description', 'start_date', 'end_date', 'links', 'notes', 'priority']
    const normalized = {
        name: nameCheck.value,
        assigned_to: assignedCheck.value,
        description: '',
        start_date: '',
        end_date: '',
        links: '',
        notes: '',
        priority: '',
        is_done: node.is_done === undefined ? 0 : coerceFlag(node.is_done),
        is_expanded: node.is_expanded === undefined ? 1 : coerceFlag(node.is_expanded),
        children: []
    }

    for (const field of detailFields) {
        if (node[field] === undefined || node[field] === null) continue
        const check = validateTaskDetailField(field, node[field])
        if (check.error) return { error: `${path}.${field}: ${check.error}` }
        normalized[field] = check.value
    }

    if (node.children !== undefined && node.children !== null) {
        if (!Array.isArray(node.children)) {
            return { error: `${path}.children: must be an array` }
        }
        for (let i = 0; i < node.children.length; i++) {
            const childRes = validateCreateNode(node.children[i], `${path}.children[${i}]`, depth + 1, counter)
            if (childRes.error) return childRes
            normalized.children.push(childRes.value)
        }
    }

    return { value: normalized }
}

async function insertTaskTree(sql, node, parentId, userId, ownerName) {
    const rows = await sql`
        INSERT INTO tsk_list (
            name, parent_id, user_id, is_done, is_expanded,
            description, start_date, end_date, assigned_to, links, notes, priority
        )
        VALUES (
            ${node.name}, ${parentId}, ${userId}, ${node.is_done}, ${node.is_expanded},
            ${node.description}, ${node.start_date}, ${node.end_date}, ${node.assigned_to},
            ${node.links}, ${node.notes}, ${node.priority}
        )
        RETURNING *
    `
    const created = sanitizeTaskRow({ ...rows[0], owner_name: ownerName }, { includeDetails: true, includeUiFlags: true })
    created.children = []

    for (const child of node.children) {
        const createdChild = await insertTaskTree(sql, child, created.id, userId, ownerName)
        created.children.push(createdChild)
    }

    return created
}

const UPDATABLE_TEXT_FIELDS = ['name', 'description', 'start_date', 'end_date', 'assigned_to', 'links', 'notes', 'priority']

function validateUpdatePayload(item, prefix = '') {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
        return { error: `${prefix}Update item must be an object` }
    }
    const taskId = parsePgInt(item.task_id)
    if (!taskId) {
        return { error: `${prefix}Invalid task_id` }
    }

    const fields = {}
    let changeCount = 0

    for (const field of UPDATABLE_TEXT_FIELDS) {
        if (item[field] === undefined) continue
        const check = validateTaskDetailField(field, item[field])
        if (check.error) {
            return { error: `${prefix}${field}: ${check.error}` }
        }
        fields[field] = check.value
        changeCount++
    }

    if (item.is_done !== undefined) {
        fields.is_done = coerceFlag(item.is_done)
        changeCount++
    }
    if (item.is_expanded !== undefined) {
        fields.is_expanded = coerceFlag(item.is_expanded)
        changeCount++
    }

    if (changeCount === 0) {
        return { error: `${prefix}Provide at least one field to update` }
    }

    return {
        value: {
            task_id: taskId,
            fields,
            cascade_done: Boolean(item.cascade_done) && item.is_done !== undefined
        }
    }
}

async function applyTaskUpdate(sql, updateSpec) {
    const [existing] = await sql`SELECT * FROM tsk_list WHERE id = ${updateSpec.task_id}`
    if (!existing) {
        return { error: `Task ${updateSpec.task_id} not found` }
    }

    const f = updateSpec.fields
    const next = {
        name: f.name !== undefined ? f.name : existing.name,
        description: f.description !== undefined ? f.description : (existing.description || ''),
        start_date: f.start_date !== undefined ? f.start_date : (existing.start_date || ''),
        end_date: f.end_date !== undefined ? f.end_date : (existing.end_date || ''),
        assigned_to: f.assigned_to !== undefined ? f.assigned_to : (existing.assigned_to || ''),
        links: f.links !== undefined ? f.links : (existing.links || ''),
        notes: f.notes !== undefined ? f.notes : (existing.notes || ''),
        priority: f.priority !== undefined ? f.priority : (existing.priority || ''),
        is_done: f.is_done !== undefined ? f.is_done : Number(existing.is_done),
        is_expanded: f.is_expanded !== undefined ? f.is_expanded : Number(existing.is_expanded)
    }

    const [updated] = await sql`
        UPDATE tsk_list
        SET name = ${next.name},
            description = ${next.description},
            start_date = ${next.start_date},
            end_date = ${next.end_date},
            assigned_to = ${next.assigned_to},
            links = ${next.links},
            notes = ${next.notes},
            priority = ${next.priority},
            is_done = ${next.is_done},
            is_expanded = ${next.is_expanded}
        WHERE id = ${updateSpec.task_id}
        RETURNING *
    `

    let cascadedIds = []
    if (updateSpec.cascade_done) {
        cascadedIds = await updateSubtreeDone(sql, updateSpec.task_id, next.is_done)
    }

    return {
        task: sanitizeTaskRow(updated, { includeDetails: true, includeUiFlags: true }),
        cascaded_subtask_ids: cascadedIds
    }
}

function makeToolResult(data) {
    return {
        content: [{ type: 'text', text: JSON.stringify(data) }],
        structuredContent: data
    }
}

function makeToolError(message) {
    return {
        isError: true,
        content: [{ type: 'text', text: String(message) }]
    }
}

const CREATE_NODE_PROPERTIES = {
    name: { type: 'string', description: 'Task title (1 to 50 characters).' },
    description: { type: 'string', description: 'Markdown description (max 1000 characters).' },
    priority: { type: 'string', enum: ['', 'High', 'Medium', 'Low'], description: 'Task priority.' },
    start_date: { type: 'string', description: 'Start date in YYYY-MM-DD format or empty string.' },
    end_date: { type: 'string', description: 'Due date in YYYY-MM-DD format or empty string.' },
    assigned_to: { type: 'string', description: 'Comma-separated assignee usernames (max 500 chars).' },
    links: { type: 'string', description: 'Newline-separated URLs (max 1000 chars).' },
    notes: { type: 'string', description: 'Additional notes (max 1000 chars).' },
    is_done: { type: 'boolean', description: 'Completion flag (default false).' },
    is_expanded: { type: 'boolean', description: 'Whether branch is expanded in UI (default true).' }
}

const UPDATE_TASK_PROPERTIES = {
    task_id: { type: 'integer', minimum: 1, description: 'Task ID to update.' },
    name: { type: 'string', description: 'New task title (1 to 50 characters).' },
    description: { type: 'string', description: 'Markdown description (max 1000 characters).' },
    priority: { type: 'string', enum: ['', 'High', 'Medium', 'Low'], description: 'Task priority.' },
    start_date: { type: 'string', description: 'Start date in YYYY-MM-DD format or empty string.' },
    end_date: { type: 'string', description: 'Due date in YYYY-MM-DD format or empty string.' },
    assigned_to: { type: 'string', description: 'Comma-separated assignee usernames (max 500 chars).' },
    links: { type: 'string', description: 'Newline-separated URLs (max 1000 chars).' },
    notes: { type: 'string', description: 'Additional notes (max 1000 chars).' },
    is_done: { type: 'boolean', description: 'Mark task completed (true) or open (false).' },
    cascade_done: { type: 'boolean', description: 'When changing is_done, also apply the same status to all subtasks.' },
    is_expanded: { type: 'boolean', description: 'Expand or collapse this task branch in the UI.' }
}

const TOOLS = [
    {
        name: 'get_workspace',
        description: 'Return the user’s complete recursive Tasky workspace (owned & shared projects, summary stats, and sync digest). Keep include_details=false (default) for compact orientation.',
        write: false,
        annotations: {
            title: 'Get Workspace',
            readOnlyHint: true,
            destructiveHint: false,
            idempotentHint: true,
            openWorldHint: false
        },
        inputSchema: {
            type: 'object',
            properties: {
                include_completed: { type: 'boolean', description: 'Include completed tasks (default true).' },
                include_details: { type: 'boolean', description: 'Include description, notes, and links text (default false).' },
                max_depth: { type: 'integer', minimum: 0, description: 'Optional max subtask depth from each root project (0 = roots only).' }
            },
            additionalProperties: false
        },
        handler: async ({ sql, user, args }) => {
            const includeCompleted = args.include_completed !== false
            const includeDetails = Boolean(args.include_details)
            let maxDepth = null
            if (args.max_depth !== undefined && args.max_depth !== null) {
                if (!Number.isInteger(args.max_depth) || args.max_depth < 0) {
                    return makeToolError('max_depth must be an integer >= 0')
                }
                maxDepth = args.max_depth
            }
            const rows = await getVisibleTasks(sql, user.id)
            return makeToolResult(buildWorkspacePayload(rows, user, { includeCompleted, includeDetails, maxDepth }))
        }
    },
    {
        name: 'search_tasks',
        description: 'Filter and search visible tasks across text fields, status, priority, assignee, due dates, ownership, or subtree.',
        write: false,
        annotations: {
            title: 'Search Tasks',
            readOnlyHint: true,
            destructiveHint: false,
            idempotentHint: true,
            openWorldHint: false
        },
        inputSchema: {
            type: 'object',
            properties: {
                query: { type: 'string', description: 'Case-insensitive substring match against name, description, notes, links, and assigned_to.' },
                status: { type: 'string', enum: ['open', 'done', 'all'], description: 'Filter by completion state (default all).' },
                priority: { type: 'string', enum: ['High', 'Medium', 'Low', 'none', 'all'], description: 'Filter by priority (default all).' },
                assigned_to: { type: 'string', description: '"me", "unassigned", or a username token.' },
                due: { type: 'string', enum: ['overdue', 'today', 'week', 'has_date', 'no_date', 'all'], description: 'Filter by due date window (default all).' },
                due_before: { type: 'string', description: 'Include tasks due on or before YYYY-MM-DD.' },
                due_after: { type: 'string', description: 'Include tasks due on or after YYYY-MM-DD.' },
                subtree_of: { type: 'integer', minimum: 1, description: 'Limit results to this task and its descendants.' },
                ownership: { type: 'string', enum: ['owned', 'shared', 'all'], description: 'Filter owned vs shared tasks (default all).' },
                sort: { type: 'string', enum: ['priority', 'due_date', 'newest', 'id'], description: 'Sort order (default priority).' },
                limit: { type: 'integer', minimum: 1, maximum: 200, description: 'Max tasks to return (default 50).' }
            },
            additionalProperties: false
        },
        handler: async ({ sql, user, args }) => {
            const rows = await getVisibleTasks(sql, user.id)
            const res = runSearchOnRows(rows, user, args)
            if (res.error) return makeToolError(res.error)
            return makeToolResult(res.data)
        }
    },
    {
        name: 'get_task',
        description: 'Fetch full context for one task in a single call: details, visible ancestors/breadcrumb, permissions, direct & inherited contributors, progress, nested subtasks, and comments.',
        write: false,
        annotations: {
            title: 'Get Task',
            readOnlyHint: true,
            destructiveHint: false,
            idempotentHint: true,
            openWorldHint: false
        },
        inputSchema: {
            type: 'object',
            properties: {
                task_id: { type: 'integer', minimum: 1, description: 'ID of the task to inspect.' },
                include_subtasks: { type: 'boolean', description: 'Include nested subtasks (default true).' },
                include_comments: { type: 'boolean', description: 'Include latest comments (default true).' },
                comments_limit: { type: 'integer', minimum: 1, maximum: 50, description: 'Max comments to return (default 20).' }
            },
            required: ['task_id'],
            additionalProperties: false
        },
        handler: async ({ sql, user, args }) => {
            const taskId = parsePgInt(args.task_id)
            if (!taskId) return makeToolError('Invalid task_id')

            let commentsLimit = 20
            if (args.comments_limit !== undefined && args.comments_limit !== null) {
                const parsed = parsePositiveInt(args.comments_limit)
                if (!parsed || parsed > 50) return makeToolError('comments_limit must be between 1 and 50')
                commentsLimit = parsed
            }

            const res = await buildTaskDetailPayload(sql, user, taskId, {
                includeSubtasks: args.include_subtasks !== false,
                includeComments: args.include_comments !== false,
                commentsLimit
            })
            if (res.error) return makeToolError(res.error)
            return makeToolResult(res.data)
        }
    },
    {
        name: 'list_comments',
        description: 'List chronological comments on a task with optional cursor pagination.',
        write: false,
        annotations: {
            title: 'List Comments',
            readOnlyHint: true,
            destructiveHint: false,
            idempotentHint: true,
            openWorldHint: false
        },
        inputSchema: {
            type: 'object',
            properties: {
                task_id: { type: 'integer', minimum: 1, description: 'Task ID.' },
                before: { type: 'integer', minimum: 1, description: 'Return comments older than this comment ID.' },
                limit: { type: 'integer', minimum: 1, maximum: 50, description: 'Max comments to return (default 20).' }
            },
            required: ['task_id'],
            additionalProperties: false
        },
        handler: async ({ sql, user, args }) => {
            const taskId = parsePgInt(args.task_id)
            if (!taskId) return makeToolError('Invalid task_id')

            let before = null
            if (args.before !== undefined && args.before !== null) {
                before = parsePgInt(args.before)
                if (!before) return makeToolError('Invalid before cursor')
            }

            let limit = 20
            if (args.limit !== undefined && args.limit !== null) {
                const parsed = parsePositiveInt(args.limit)
                if (!parsed || parsed > 50) return makeToolError('limit must be between 1 and 50')
                limit = parsed
            }

            const access = await canAccessTask(sql, taskId, user.id)
            if (!access.exists) return makeToolError(`Task ${taskId} not found`)
            if (!access.allowed) return makeToolError(`Not authorized to access task ${taskId}`)

            const { items, has_more } = await fetchTaskComments(sql, taskId, { before, limit })
            return makeToolResult({ task_id: taskId, comments: items, has_more })
        }
    },
    {
        name: 'get_digest',
        description: 'Return the current tree MD5 digest for lightweight change detection.',
        write: false,
        annotations: {
            title: 'Get Tree Digest',
            readOnlyHint: true,
            destructiveHint: false,
            idempotentHint: true,
            openWorldHint: false
        },
        inputSchema: {
            type: 'object',
            properties: {},
            additionalProperties: false
        },
        handler: async ({ sql, user }) => {
            const digest = await computeTreeDigest(sql, user.id)
            return makeToolResult({ digest })
        }
    },
    {
        name: 'create_task',
        description: 'Create a project/task with all metadata fields and optional nested children (up to 50 total tasks, depth 10) in one call. All nodes are validated upfront before inserting.',
        write: true,
        annotations: {
            title: 'Create Task / Subtree',
            readOnlyHint: false,
            destructiveHint: false,
            idempotentHint: false,
            openWorldHint: false
        },
        inputSchema: {
            type: 'object',
            properties: {
                ...CREATE_NODE_PROPERTIES,
                parent_id: { type: ['integer', 'null'], description: 'Optional parent task ID. Omit or null to create a root project.' },
                children: {
                    type: 'array',
                    description: 'Optional nested child tasks to create recursively in order.',
                    items: {
                        type: 'object',
                        properties: {
                            ...CREATE_NODE_PROPERTIES,
                            children: { type: 'array', items: { type: 'object' } }
                        },
                        required: ['name']
                    }
                }
            },
            required: ['name'],
            additionalProperties: false
        },
        handler: async ({ sql, user, args }) => {
            let parentId = null
            if (args.parent_id !== undefined && args.parent_id !== null && args.parent_id !== '') {
                parentId = parsePgInt(args.parent_id)
                if (!parentId) return makeToolError('Invalid parent_id')
            }

            const counter = { count: 0 }
            const validated = validateCreateNode(args, 'task', 0, counter)
            if (validated.error) return makeToolError(validated.error)

            if (parentId !== null) {
                const access = await canAccessTask(sql, parentId, user.id)
                if (!access.exists) return makeToolError(`Parent task ${parentId} not found`)
                if (!access.allowed) return makeToolError(`Not authorized to add subtasks to task ${parentId}`)
            }

            const created = await insertTaskTree(sql, validated.value, parentId, user.id, user.username)
            const digest = await computeTreeDigest(sql, user.id)
            return makeToolResult({
                created_count: counter.count,
                task: created,
                digest
            })
        }
    },
    {
        name: 'update_task',
        description: 'Update one or more fields on a task in a single call, optionally cascading is_done to all subtasks.',
        write: true,
        annotations: {
            title: 'Update Task',
            readOnlyHint: false,
            destructiveHint: false,
            idempotentHint: true,
            openWorldHint: false
        },
        inputSchema: {
            type: 'object',
            properties: UPDATE_TASK_PROPERTIES,
            required: ['task_id'],
            additionalProperties: false
        },
        handler: async ({ sql, user, args }) => {
            const specRes = validateUpdatePayload(args)
            if (specRes.error) return makeToolError(specRes.error)
            const spec = specRes.value

            const access = await canAccessTask(sql, spec.task_id, user.id)
            if (!access.exists) return makeToolError(`Task ${spec.task_id} not found`)
            if (!access.allowed) return makeToolError(`Not authorized to update task ${spec.task_id}`)

            const applied = await applyTaskUpdate(sql, spec)
            if (applied.error) return makeToolError(applied.error)
            const digest = await computeTreeDigest(sql, user.id)

            return makeToolResult({
                task: applied.task,
                cascaded_subtask_ids: applied.cascaded_subtask_ids,
                digest
            })
        }
    },
    {
        name: 'batch_update_tasks',
        description: 'Update up to 50 tasks in one call. Validates every item and checks permissions for all task IDs upfront before writing.',
        write: true,
        annotations: {
            title: 'Batch Update Tasks',
            readOnlyHint: false,
            destructiveHint: false,
            idempotentHint: true,
            openWorldHint: false
        },
        inputSchema: {
            type: 'object',
            properties: {
                updates: {
                    type: 'array',
                    minItems: 1,
                    maxItems: MAX_BATCH_UPDATES,
                    description: 'List of task updates to apply.',
                    items: {
                        type: 'object',
                        properties: UPDATE_TASK_PROPERTIES,
                        required: ['task_id'],
                        additionalProperties: false
                    }
                }
            },
            required: ['updates'],
            additionalProperties: false
        },
        handler: async ({ sql, user, args }) => {
            if (!Array.isArray(args.updates) || args.updates.length === 0) {
                return makeToolError('updates must be a non-empty array')
            }
            if (args.updates.length > MAX_BATCH_UPDATES) {
                return makeToolError(`Cannot update more than ${MAX_BATCH_UPDATES} tasks in a single batch`)
            }

            const specs = []
            const distinctIds = new Set()
            for (let i = 0; i < args.updates.length; i++) {
                const res = validateUpdatePayload(args.updates[i], `updates[${i}]: `)
                if (res.error) return makeToolError(res.error)
                specs.push(res.value)
                distinctIds.add(res.value.task_id)
            }

            const checks = await Promise.all(
                Array.from(distinctIds).map(async (id) => ({
                    id,
                    access: await canAccessTask(sql, id, user.id)
                }))
            )
            for (const { id, access } of checks) {
                if (!access.exists) return makeToolError(`Task ${id} not found`)
                if (!access.allowed) return makeToolError(`Not authorized to update task ${id}`)
            }

            const updatedTasks = []
            for (const spec of specs) {
                const applied = await applyTaskUpdate(sql, spec)
                if (applied.error) return makeToolError(applied.error)
                updatedTasks.push(applied.task)
            }

            const digest = await computeTreeDigest(sql, user.id)
            return makeToolResult({
                updated_count: updatedTasks.length,
                tasks: updatedTasks,
                digest
            })
        }
    },
    {
        name: 'move_task',
        description: 'Move a task (and its entire subtree) under a different parent task or promote an owned task to top-level root (new_parent_id=null). Prevents cycles and cross-owner escapes.',
        write: true,
        annotations: {
            title: 'Move Task',
            readOnlyHint: false,
            destructiveHint: false,
            idempotentHint: true,
            openWorldHint: false
        },
        inputSchema: {
            type: 'object',
            properties: {
                task_id: { type: 'integer', minimum: 1, description: 'Task ID to move.' },
                new_parent_id: { type: ['integer', 'null'], description: 'Destination parent task ID, or null to make it a top-level project.' }
            },
            required: ['task_id', 'new_parent_id'],
            additionalProperties: false
        },
        handler: async ({ sql, user, args }) => {
            const taskId = parsePgInt(args.task_id)
            if (!taskId) return makeToolError('Invalid task_id')

            let newParentId = null
            if (args.new_parent_id !== null && args.new_parent_id !== undefined && args.new_parent_id !== '') {
                newParentId = parsePgInt(args.new_parent_id)
                if (!newParentId) return makeToolError('Invalid new_parent_id')
            }

            const access = await canAccessTask(sql, taskId, user.id)
            if (!access.exists) return makeToolError(`Task ${taskId} not found`)
            if (!access.allowed) return makeToolError(`Not authorized to move task ${taskId}`)

            const [taskRow] = await sql`SELECT * FROM tsk_list WHERE id = ${taskId}`
            if (!taskRow) return makeToolError(`Task ${taskId} not found`)

            const currentParentId = taskRow.parent_id == null ? null : Number(taskRow.parent_id)
            if (currentParentId === newParentId) {
                const digest = await computeTreeDigest(sql, user.id)
                return makeToolResult({
                    moved: false,
                    task: sanitizeTaskRow(taskRow, { includeDetails: true, includeUiFlags: true }),
                    digest
                })
            }

            if (newParentId === null) {
                if (Number(taskRow.user_id) !== Number(user.id)) {
                    return makeToolError('Only the task owner can move a task to top-level root')
                }
            } else {
                if (newParentId === taskId) {
                    return makeToolError('Cannot move a task inside itself')
                }
                const targetAccess = await canAccessTask(sql, newParentId, user.id)
                if (!targetAccess.exists) return makeToolError(`Target parent task ${newParentId} not found`)
                if (!targetAccess.allowed) return makeToolError(`Not authorized to move into task ${newParentId}`)

                const createsCycle = await isDescendantTask(sql, taskId, newParentId)
                if (createsCycle) {
                    return makeToolError('Cannot move a task into one of its own descendants')
                }

                if (Number(taskRow.user_id) !== Number(user.id)) {
                    const [deleteAccess, targetRows] = await Promise.all([
                        canDeleteTask(sql, taskId, user.id),
                        sql`SELECT user_id FROM tsk_list WHERE id = ${newParentId}`
                    ])
                    const targetOwnerId = Number(targetRows[0]?.user_id)
                    if (!deleteAccess.allowed && targetOwnerId !== Number(taskRow.user_id)) {
                        return makeToolError('Contributors can only move a shared task within the same owner’s tree')
                    }
                }
            }

            const [updated] = await sql`
                UPDATE tsk_list SET parent_id = ${newParentId} WHERE id = ${taskId} RETURNING *
            `
            const digest = await computeTreeDigest(sql, user.id)
            return makeToolResult({
                moved: true,
                task: sanitizeTaskRow(updated, { includeDetails: true, includeUiFlags: true }),
                digest
            })
        }
    },
    {
        name: 'delete_task',
        description: 'Permanently delete a task and its entire subtree (plus associated shares and comments). Only owners or ancestor owners can delete.',
        write: true,
        annotations: {
            title: 'Delete Task Subtree',
            readOnlyHint: false,
            destructiveHint: true,
            idempotentHint: false,
            openWorldHint: false
        },
        inputSchema: {
            type: 'object',
            properties: {
                task_id: { type: 'integer', minimum: 1, description: 'ID of the task to delete.' }
            },
            required: ['task_id'],
            additionalProperties: false
        },
        handler: async ({ sql, user, args }) => {
            const taskId = parsePgInt(args.task_id)
            if (!taskId) return makeToolError('Invalid task_id')

            const access = await canDeleteTask(sql, taskId, user.id)
            if (!access.exists) return makeToolError(`Task ${taskId} not found`)
            if (!access.allowed) return makeToolError('Only the task owner (or an ancestor owner) can delete this task')

            const deletedIds = await deleteTaskSubtree(sql, taskId)
            const digest = await computeTreeDigest(sql, user.id)
            return makeToolResult({
                deleted: true,
                deleted_count: deletedIds.length,
                deleted_ids: deletedIds,
                digest
            })
        }
    },
    {
        name: 'add_comment',
        description: 'Post a Markdown comment on a task timeline (great for logging agent progress, decisions, and completion summaries).',
        write: true,
        annotations: {
            title: 'Add Comment',
            readOnlyHint: false,
            destructiveHint: false,
            idempotentHint: false,
            openWorldHint: false
        },
        inputSchema: {
            type: 'object',
            properties: {
                task_id: { type: 'integer', minimum: 1, description: 'Task ID.' },
                body: { type: 'string', description: 'Comment text in Markdown (1 to 4000 characters).' }
            },
            required: ['task_id', 'body'],
            additionalProperties: false
        },
        handler: async ({ sql, user, args }) => {
            const taskId = parsePgInt(args.task_id)
            if (!taskId) return makeToolError('Invalid task_id')

            const bodyCheck = validateCommentBody(args.body)
            if (bodyCheck.error) return makeToolError(bodyCheck.error)

            const access = await canAccessTask(sql, taskId, user.id)
            if (!access.exists) return makeToolError(`Task ${taskId} not found`)
            if (!access.allowed) return makeToolError(`Not authorized to comment on task ${taskId}`)

            const [comment] = await sql`
                INSERT INTO task_comments (task_id, user_id, body)
                VALUES (${taskId}, ${user.id}, ${bodyCheck.value})
                RETURNING id, task_id, user_id, body, created_at, edited_at
            `
            return makeToolResult({
                comment: {
                    id: Number(comment.id),
                    task_id: Number(comment.task_id),
                    user_id: Number(comment.user_id),
                    username: user.username,
                    body: comment.body,
                    created_at: comment.created_at,
                    edited_at: comment.edited_at || null
                }
            })
        }
    },
    {
        name: 'update_comment',
        description: 'Edit an existing comment authored by the authenticated user.',
        write: true,
        annotations: {
            title: 'Update Comment',
            readOnlyHint: false,
            destructiveHint: false,
            idempotentHint: true,
            openWorldHint: false
        },
        inputSchema: {
            type: 'object',
            properties: {
                task_id: { type: 'integer', minimum: 1, description: 'Task ID.' },
                comment_id: { type: 'integer', minimum: 1, description: 'Comment ID to edit.' },
                body: { type: 'string', description: 'Updated comment text (1 to 4000 characters).' }
            },
            required: ['task_id', 'comment_id', 'body'],
            additionalProperties: false
        },
        handler: async ({ sql, user, args }) => {
            const taskId = parsePgInt(args.task_id)
            const commentId = parsePgInt(args.comment_id)
            if (!taskId || !commentId) return makeToolError('Invalid task_id or comment_id')

            const bodyCheck = validateCommentBody(args.body)
            if (bodyCheck.error) return makeToolError(bodyCheck.error)

            const access = await canAccessTask(sql, taskId, user.id)
            if (!access.exists) return makeToolError(`Task ${taskId} not found`)
            if (!access.allowed) return makeToolError(`Not authorized to access task ${taskId}`)

            const [comment] = await sql`
                UPDATE task_comments
                SET body = ${bodyCheck.value}, edited_at = NOW()
                WHERE id = ${commentId} AND task_id = ${taskId} AND user_id = ${user.id}
                RETURNING id, task_id, user_id, body, created_at, edited_at
            `
            if (!comment) return makeToolError('Comment not found or you are not its author')

            return makeToolResult({
                comment: {
                    id: Number(comment.id),
                    task_id: Number(comment.task_id),
                    user_id: Number(comment.user_id),
                    username: user.username,
                    body: comment.body,
                    created_at: comment.created_at,
                    edited_at: comment.edited_at || null
                }
            })
        }
    },
    {
        name: 'delete_comment',
        description: 'Delete a comment authored by the authenticated user.',
        write: true,
        annotations: {
            title: 'Delete Comment',
            readOnlyHint: false,
            destructiveHint: true,
            idempotentHint: false,
            openWorldHint: false
        },
        inputSchema: {
            type: 'object',
            properties: {
                task_id: { type: 'integer', minimum: 1, description: 'Task ID.' },
                comment_id: { type: 'integer', minimum: 1, description: 'Comment ID to delete.' }
            },
            required: ['task_id', 'comment_id'],
            additionalProperties: false
        },
        handler: async ({ sql, user, args }) => {
            const taskId = parsePgInt(args.task_id)
            const commentId = parsePgInt(args.comment_id)
            if (!taskId || !commentId) return makeToolError('Invalid task_id or comment_id')

            const access = await canAccessTask(sql, taskId, user.id)
            if (!access.exists) return makeToolError(`Task ${taskId} not found`)
            if (!access.allowed) return makeToolError(`Not authorized to access task ${taskId}`)

            const deleted = await sql`
                DELETE FROM task_comments
                WHERE id = ${commentId} AND task_id = ${taskId} AND user_id = ${user.id}
                RETURNING id
            `
            if (!deleted.length) return makeToolError('Comment not found or you are not its author')

            return makeToolResult({
                deleted: true,
                task_id: taskId,
                comment_id: commentId
            })
        }
    },
    {
        name: 'share_task',
        description: 'Share a task subtree with another Tasky user by username. Only the task owner can share.',
        write: true,
        annotations: {
            title: 'Share Task',
            readOnlyHint: false,
            destructiveHint: false,
            idempotentHint: false,
            openWorldHint: false
        },
        inputSchema: {
            type: 'object',
            properties: {
                task_id: { type: 'integer', minimum: 1, description: 'Task ID to share.' },
                username: { type: 'string', description: 'Username of the teammate to add as contributor.' }
            },
            required: ['task_id', 'username'],
            additionalProperties: false
        },
        handler: async ({ sql, user, args }) => {
            const taskId = parsePgInt(args.task_id)
            if (!taskId) return makeToolError('Invalid task_id')

            const targetUsername = typeof args.username === 'string' ? args.username.trim() : ''
            if (!targetUsername) return makeToolError('username is required')

            const [taskRows, targetRows] = await Promise.all([
                sql`SELECT user_id FROM tsk_list WHERE id = ${taskId}`,
                sql`SELECT id, username FROM users WHERE username = ${targetUsername}`
            ])
            if (taskRows.length === 0) return makeToolError(`Task ${taskId} not found`)
            if (Number(taskRows[0].user_id) !== Number(user.id)) {
                return makeToolError('Only the task owner can share this task')
            }
            if (targetRows.length === 0) return makeToolError(`User "${targetUsername}" not found`)

            const contributor = {
                id: Number(targetRows[0].id),
                username: targetRows[0].username
            }
            if (contributor.id === Number(user.id)) {
                return makeToolError('Cannot share a task with yourself')
            }

            try {
                await sql`
                    INSERT INTO task_shares (task_id, user_id) VALUES (${taskId}, ${contributor.id})
                `
            } catch (err) {
                if (err && err.code === '23505') {
                    return makeToolError(`Task ${taskId} is already shared with "${contributor.username}"`)
                }
                throw err
            }

            const digest = await computeTreeDigest(sql, user.id)
            return makeToolResult({
                shared: true,
                task_id: taskId,
                contributor,
                digest
            })
        }
    },
    {
        name: 'unshare_task',
        description: 'Remove a contributor from a shared task by username or user_id. Only the task owner can unshare.',
        write: true,
        annotations: {
            title: 'Unshare Task',
            readOnlyHint: false,
            destructiveHint: true,
            idempotentHint: false,
            openWorldHint: false
        },
        inputSchema: {
            type: 'object',
            properties: {
                task_id: { type: 'integer', minimum: 1, description: 'Task ID.' },
                username: { type: 'string', description: 'Username of contributor to remove.' },
                user_id: { type: 'integer', minimum: 1, description: 'User ID of contributor to remove.' }
            },
            required: ['task_id'],
            additionalProperties: false
        },
        handler: async ({ sql, user, args }) => {
            const taskId = parsePgInt(args.task_id)
            if (!taskId) return makeToolError('Invalid task_id')

            const hasUserId = args.user_id !== undefined && args.user_id !== null
            const targetUsername = typeof args.username === 'string' ? args.username.trim() : ''
            if (!hasUserId && !targetUsername) {
                return makeToolError('Provide username or user_id to remove')
            }

            const [taskRows] = await Promise.all([
                sql`SELECT user_id FROM tsk_list WHERE id = ${taskId}`
            ])
            if (taskRows.length === 0) return makeToolError(`Task ${taskId} not found`)
            if (Number(taskRows[0].user_id) !== Number(user.id)) {
                return makeToolError('Only the task owner can unshare this task')
            }

            let targetUserId = null
            if (hasUserId) {
                targetUserId = parsePgInt(args.user_id)
                if (!targetUserId) return makeToolError('Invalid user_id')
            } else {
                const targetRows = await sql`SELECT id FROM users WHERE username = ${targetUsername}`
                if (targetRows.length === 0) return makeToolError(`User "${targetUsername}" not found`)
                targetUserId = Number(targetRows[0].id)
            }

            const removed = await sql`
                DELETE FROM task_shares
                WHERE task_id = ${taskId} AND user_id = ${targetUserId}
                RETURNING user_id
            `
            if (removed.length === 0) {
                return makeToolError(`User is not a contributor on task ${taskId}`)
            }

            const digest = await computeTreeDigest(sql, user.id)
            return makeToolResult({
                unshared: true,
                task_id: taskId,
                removed_user_id: targetUserId,
                digest
            })
        }
    }
]

const TOOLS_BY_NAME = new Map(TOOLS.map(t => [t.name, t]))

function listToolsForScopes(scopes) {
    const canWrite = hasWriteScope(scopes)
    return TOOLS
        .filter(t => canWrite || !t.write)
        .map(t => ({
            name: t.name,
            description: t.description,
            inputSchema: t.inputSchema,
            annotations: t.annotations
        }))
}

async function readResource(sql, user, uri) {
    if (typeof uri !== 'string' || !uri.trim()) {
        return { error: { code: -32602, message: 'Resource uri is required' } }
    }
    const cleanUri = uri.trim()

    if (cleanUri === 'tasky://workspace') {
        const rows = await getVisibleTasks(sql, user.id)
        const payload = buildWorkspacePayload(rows, user, { includeCompleted: true, includeDetails: false })
        return { data: { contents: [{ uri: cleanUri, mimeType: 'application/json', text: JSON.stringify(payload) }] } }
    }

    if (cleanUri === 'tasky://tasks/open') {
        const rows = await getVisibleTasks(sql, user.id)
        const res = runSearchOnRows(rows, user, { status: 'open', limit: 200 })
        return { data: { contents: [{ uri: cleanUri, mimeType: 'application/json', text: JSON.stringify(res.data) }] } }
    }

    if (cleanUri === 'tasky://tasks/due') {
        const rows = await getVisibleTasks(sql, user.id)
        const res = runSearchOnRows(rows, user, { status: 'open', due: 'week', sort: 'due_date', limit: 200 })
        return { data: { contents: [{ uri: cleanUri, mimeType: 'application/json', text: JSON.stringify(res.data) }] } }
    }

    if (cleanUri === 'tasky://tasks/mine') {
        const rows = await getVisibleTasks(sql, user.id)
        const res = runSearchOnRows(rows, user, { status: 'open', assigned_to: 'me', limit: 200 })
        return { data: { contents: [{ uri: cleanUri, mimeType: 'application/json', text: JSON.stringify(res.data) }] } }
    }

    const commentsMatch = /^tasky:\/\/task\/(\d+)\/comments$/.exec(cleanUri)
    if (commentsMatch) {
        const taskId = parsePgInt(commentsMatch[1])
        if (!taskId) return { error: { code: -32602, message: 'Invalid task ID in URI' } }
        const access = await canAccessTask(sql, taskId, user.id)
        if (!access.exists) return { error: { code: -32002, message: `Task ${taskId} not found` } }
        if (!access.allowed) return { error: { code: -32002, message: `Not authorized to access task ${taskId}` } }
        const { items, has_more } = await fetchTaskComments(sql, taskId, { limit: 50 })
        const payload = { task_id: taskId, comments: items, has_more }
        return { data: { contents: [{ uri: cleanUri, mimeType: 'application/json', text: JSON.stringify(payload) }] } }
    }

    const taskMatch = /^tasky:\/\/task\/(\d+)$/.exec(cleanUri)
    if (taskMatch) {
        const taskId = parsePgInt(taskMatch[1])
        if (!taskId) return { error: { code: -32602, message: 'Invalid task ID in URI' } }
        const res = await buildTaskDetailPayload(sql, user, taskId, {
            includeSubtasks: true,
            includeComments: true,
            commentsLimit: 20
        })
        if (res.error) return { error: { code: -32002, message: res.error } }
        return { data: { contents: [{ uri: cleanUri, mimeType: 'application/json', text: JSON.stringify(res.data) }] } }
    }

    return { error: { code: -32002, message: `Unknown resource URI: ${cleanUri}` } }
}

function getPrompt(name, rawArgs) {
    const args = rawArgs && typeof rawArgs === 'object' ? rawArgs : {}

    if (name === 'daily_briefing') {
        return {
            data: {
                description: 'Inspect the workspace and produce a prioritized daily execution plan.',
                messages: [{
                    role: 'user',
                    content: {
                        type: 'text',
                        text: 'Call get_workspace (include_completed=false) and search_tasks for overdue/today/week tasks and tasks assigned to "me". Present a concise, prioritized daily plan grouped by Overdue, Due Today, High Priority, and Assigned to Me, referencing task IDs and breadcrumb paths.'
                    }
                }]
            }
        }
    }

    if (name === 'plan_project') {
        const goal = typeof args.goal === 'string' ? args.goal.trim() : ''
        if (!goal) {
            return { error: { code: -32602, message: 'Argument "goal" is required for plan_project' } }
        }
        const parentNote = args.parent_id !== undefined && args.parent_id !== null && String(args.parent_id).trim() !== ''
            ? ` Attach the new subtree under parent_id=${String(args.parent_id).trim()}.`
            : ' Create it as a new root project (parent_id=null).'
        return {
            data: {
                description: 'Decompose a goal into a Tasky project tree and create it in one call.',
                messages: [{
                    role: 'user',
                    content: {
                        type: 'text',
                        text: `Plan the following goal as a structured Tasky task tree: "${goal}".${parentNote} Keep every task name <= 50 characters, add concise Markdown descriptions (<= 1000 chars) and appropriate priorities ("High", "Medium", "Low"), then create the whole hierarchy in a single create_task call using nested children.`
                    }
                }]
            }
        }
    }

    if (name === 'work_on_task') {
        const taskId = args.task_id !== undefined && args.task_id !== null ? String(args.task_id).trim() : ''
        if (!taskId) {
            return { error: { code: -32602, message: 'Argument "task_id" is required for work_on_task' } }
        }
        return {
            data: {
                description: 'Work through a Tasky task with full context and comment summary.',
                messages: [{
                    role: 'user',
                    content: {
                        type: 'text',
                        text: `Start by calling get_task with task_id=${taskId} to inspect its ancestors, description, links, subtasks, contributors, and comments. Work through the open subtasks, update progress with update_task or batch_update_tasks as you complete items, and finish by posting a concise Markdown summary via add_comment.`
                    }
                }]
            }
        }
    }

    if (name === 'triage_workspace') {
        const scope = args.project_id !== undefined && args.project_id !== null && String(args.project_id).trim() !== ''
            ? ` Limit the audit to subtree_of=${String(args.project_id).trim()}.`
            : ''
        return {
            data: {
                description: 'Audit and clean up open tasks across the workspace.',
                messages: [{
                    role: 'user',
                    content: {
                        type: 'text',
                        text: `Call search_tasks (status="open") to review open tasks.${scope} Flag overdue items, tasks missing priority or due dates, unassigned tasks, and vague titles/descriptions. Propose concrete improvements and apply approved edits together using batch_update_tasks.`
                    }
                }]
            }
        }
    }

    return { error: { code: -32602, message: `Unknown prompt: ${name}` } }
}

function negotiateProtocolVersion(requested) {
    if (typeof requested === 'string' && SUPPORTED_PROTOCOL_VERSIONS.includes(requested)) {
        return requested
    }
    return DEFAULT_PROTOCOL_VERSION
}

async function handleSingleMessage({ sql, user, scopes, msg }) {
    if (!msg || typeof msg !== 'object' || Array.isArray(msg) || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') {
        return {
            protocolVersion: null,
            response: {
                jsonrpc: '2.0',
                id: msg && typeof msg === 'object' && Object.prototype.hasOwnProperty.call(msg, 'id') ? msg.id : null,
                error: { code: -32600, message: 'Invalid Request' }
            }
        }
    }

    const isNotification = !Object.prototype.hasOwnProperty.call(msg, 'id') || msg.id === undefined
    const id = isNotification ? null : msg.id
    const method = msg.method
    const params = msg.params && typeof msg.params === 'object' && !Array.isArray(msg.params) ? msg.params : {}

    const ok = (result, protocolVersion = null) => ({
        protocolVersion,
        response: isNotification ? null : { jsonrpc: '2.0', id, result }
    })

    const fail = (code, message, data = undefined) => ({
        protocolVersion: null,
        response: isNotification
            ? null
            : {
                jsonrpc: '2.0',
                id,
                error: data === undefined ? { code, message } : { code, message, data }
            }
    })

    if (method === 'initialize') {
        const protocolVersion = negotiateProtocolVersion(params.protocolVersion)
        return ok({
            protocolVersion,
            capabilities: {
                tools: { listChanged: false },
                resources: { subscribe: false, listChanged: false },
                prompts: { listChanged: false }
            },
            serverInfo: MCP_SERVER_INFO,
            instructions: MCP_INSTRUCTIONS
        }, protocolVersion)
    }

    if (method === 'ping' || method === 'logging/setLevel') {
        return ok({})
    }

    if (
        method === 'notifications/initialized' ||
        method === 'notifications/cancelled' ||
        method === 'notifications/roots/list_changed' ||
        method === 'notifications/progress'
    ) {
        return ok({})
    }

    if (method === 'tools/list') {
        return ok({ tools: listToolsForScopes(scopes) })
    }

    if (method === 'tools/call') {
        const toolName = typeof params.name === 'string' ? params.name : ''
        const tool = TOOLS_BY_NAME.get(toolName)
        if (!tool) {
            return fail(-32602, `Unknown tool: ${toolName || '(missing)'}`)
        }
        if (tool.write && !hasWriteScope(scopes)) {
            return ok(makeToolError('This MCP key has read-only scope. Create a full-access key in Tasky to modify tasks.'))
        }
        const toolArgs = params.arguments && typeof params.arguments === 'object' && !Array.isArray(params.arguments)
            ? params.arguments
            : {}
        try {
            const result = await tool.handler({ sql, user, scopes, args: toolArgs })
            return ok(result)
        } catch (err) {
            console.error(`MCP tool "${toolName}" error:`, err)
            return ok(makeToolError('Internal server error while executing tool.'))
        }
    }

    if (method === 'resources/list') {
        return ok({ resources: STATIC_RESOURCES })
    }

    if (method === 'resources/templates/list') {
        return ok({ resourceTemplates: RESOURCE_TEMPLATES })
    }

    if (method === 'resources/read') {
        try {
            const res = await readResource(sql, user, params.uri)
            if (res.error) return fail(res.error.code, res.error.message)
            return ok(res.data)
        } catch (err) {
            console.error('MCP resources/read error:', err)
            return fail(-32603, 'Internal server error while reading resource')
        }
    }

    if (method === 'prompts/list') {
        return ok({ prompts: PROMPTS })
    }

    if (method === 'prompts/get') {
        const promptName = typeof params.name === 'string' ? params.name : ''
        const res = getPrompt(promptName, params.arguments)
        if (res.error) return fail(res.error.code, res.error.message)
        return ok(res.data)
    }

    if (isNotification) {
        return { protocolVersion: null, response: null }
    }

    return fail(-32601, `Method not found: ${method}`)
}

async function handleMcpJsonRpc({ sql, user, scopes, payload }) {
    if (Array.isArray(payload)) {
        if (payload.length === 0) {
            return {
                status: 200,
                protocolVersion: DEFAULT_PROTOCOL_VERSION,
                body: { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request' } }
            }
        }

        const results = await Promise.all(payload.map(msg => handleSingleMessage({ sql, user, scopes, msg })))
        const negotiated = results.find(r => r.protocolVersion)?.protocolVersion || DEFAULT_PROTOCOL_VERSION
        const responses = results.map(r => r.response).filter(Boolean)

        if (responses.length === 0) {
            return { status: 202, protocolVersion: negotiated, body: null }
        }
        return { status: 200, protocolVersion: negotiated, body: responses }
    }

    const single = await handleSingleMessage({ sql, user, scopes, msg: payload })
    const negotiated = single.protocolVersion || DEFAULT_PROTOCOL_VERSION
    if (!single.response) {
        return { status: 202, protocolVersion: negotiated, body: null }
    }
    return { status: 200, protocolVersion: negotiated, body: single.response }
}

module.exports = {
    SUPPORTED_PROTOCOL_VERSIONS,
    DEFAULT_PROTOCOL_VERSION,
    MCP_SERVER_INFO,
    MCP_INSTRUCTIONS,
    TOOLS,
    STATIC_RESOURCES,
    RESOURCE_TEMPLATES,
    PROMPTS,
    hasWriteScope,
    handleMcpJsonRpc
}
