const { describe, it, before, after, beforeEach } = require('node:test')
const assert = require('node:assert/strict')
const { execFileSync } = require('node:child_process')
const fs = require('node:fs')
const net = require('node:net')
const os = require('node:os')
const path = require('node:path')

const { createSqlClient } = require('../src/db')
const { initDb } = require('../src/schema')
const { createApiHandler } = require('../src/handler')

const PG_BIN_DIR = '/usr/lib/postgresql/16/bin'
const TEST_JWT_SECRET = 'test-secret-key-for-tasky-mcp-integration-tests-32b'
const FAKE_AVATAR = 'data:image/png;base64,' + 'A'.repeat(256)

function getFreePort() {
    return new Promise((resolve, reject) => {
        const srv = net.createServer()
        srv.unref()
        srv.on('error', reject)
        srv.listen(0, '127.0.0.1', () => {
            const addr = srv.address()
            srv.close(() => resolve(addr.port))
        })
    })
}

async function startTempPostgres() {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tasky-mcp-pg-test-'))
    const dataDir = path.join(tmpDir, 'data')
    const logFile = path.join(tmpDir, 'pg.log')
    const port = await getFreePort()

    try {
        execFileSync(path.join(PG_BIN_DIR, 'initdb'), [
            '-D', dataDir,
            '-U', 'postgres',
            '--auth=trust',
            '--encoding=UTF8',
            '--locale=C'
        ], { stdio: 'pipe' })

        execFileSync(path.join(PG_BIN_DIR, 'pg_ctl'), [
            '-D', dataDir,
            '-l', logFile,
            '-o', `-p ${port} -h 127.0.0.1 -k ${tmpDir}`,
            '-w',
            'start'
        ], { stdio: 'pipe' })
    } catch (err) {
        fs.rmSync(tmpDir, { recursive: true, force: true })
        throw err
    }

    return {
        databaseUrl: `postgresql://postgres@127.0.0.1:${port}/postgres`,
        stop() {
            try {
                execFileSync(path.join(PG_BIN_DIR, 'pg_ctl'), [
                    '-D', dataDir,
                    '-m', 'immediate',
                    '-w',
                    'stop'
                ], { stdio: 'pipe' })
            } catch {
                // Already stopped
            } finally {
                fs.rmSync(tmpDir, { recursive: true, force: true })
            }
        }
    }
}

function invokeHandler(handler, { method = 'GET', url = '/', body = undefined, headers = {}, query = undefined, ip = '127.0.0.1' }) {
    return new Promise((resolve, reject) => {
        const resHeaders = {}
        let statusCode = 200
        let finished = false

        const res = {
            setHeader(name, value) {
                resHeaders[name.toLowerCase()] = value
            },
            getHeader(name) {
                return resHeaders[name.toLowerCase()]
            },
            status(code) {
                statusCode = code
                return res
            },
            json(payload) {
                if (finished) return res
                finished = true
                resolve({ status: statusCode, headers: resHeaders, body: payload })
                return res
            },
            end(payload) {
                if (finished) return res
                finished = true
                resolve({ status: statusCode, headers: resHeaders, body: payload })
                return res
            }
        }

        const req = {
            method,
            url,
            body,
            headers,
            query,
            ip,
            socket: { remoteAddress: ip }
        }

        Promise.resolve(handler(req, res)).catch(reject)
    })
}

function utcDateOffset(days) {
    const d = new Date()
    d.setUTCHours(0, 0, 0, 0)
    d.setUTCDate(d.getUTCDate() + days)
    return d.toISOString().slice(0, 10)
}

describe('TaskyV2 MCP integration tests', () => {
    let tempPg = null
    let sql = null
    let handler = null

    before(async () => {
        if (process.env.TEST_DATABASE_URL) {
            sql = createSqlClient(process.env.TEST_DATABASE_URL)
        } else {
            tempPg = await startTempPostgres()
            sql = createSqlClient(tempPg.databaseUrl)
        }
        await initDb(sql)
        handler = createApiHandler({
            sql,
            jwtSecret: TEST_JWT_SECRET,
            rateLimitEnabled: false
        })
    })

    after(async () => {
        if (sql && typeof sql.end === 'function') {
            await sql.end()
        }
        if (tempPg) {
            tempPg.stop()
        }
    })

    beforeEach(async () => {
        await sql`TRUNCATE TABLE task_comments, task_shares, tsk_list, mcp_tokens, revoked_tokens, rate_limits, users RESTART IDENTITY CASCADE`
    })

    async function registerUser(username, email, profile_pic = null) {
        const res = await invokeHandler(handler, {
            method: 'POST',
            url: '/api/register',
            body: { username, email, password: 'Password1!', profile_pic }
        })
        assert.equal(res.status, 200, JSON.stringify(res.body))
        return res.body
    }

    function authHeaders(token) {
        return { authorization: `Bearer ${token}` }
    }

    async function createMcpKey(jwtToken, name = 'Agent', scopes = 'read,write') {
        const res = await invokeHandler(handler, {
            method: 'POST',
            url: '/api/mcp_tokens',
            headers: authHeaders(jwtToken),
            body: { name, scopes }
        })
        assert.equal(res.status, 200, JSON.stringify(res.body))
        return res.body
    }

    async function mcpCall(token, method, params = {}, { id = 1, headers = {} } = {}) {
        const res = await invokeHandler(handler, {
            method: 'POST',
            url: '/api/mcp',
            headers: {
                ...authHeaders(token),
                ...headers
            },
            body: { jsonrpc: '2.0', id, method, params }
        })
        return res
    }

    async function callTool(token, name, args = {}) {
        const res = await mcpCall(token, 'tools/call', { name, arguments: args })
        assert.equal(res.status, 200)
        assert.equal(res.body.error, undefined, JSON.stringify(res.body))
        return res.body.result
    }

    it('manages MCP API key lifecycle, blocks REST access for tsk_ tokens, and updates last_used_at', async () => {
        const alice = await registerUser('alice', 'alice@test.com')
        const bob = await registerUser('bob', 'bob@test.com')

        // Validation checks
        const emptyName = await invokeHandler(handler, {
            method: 'POST',
            url: '/api/mcp_tokens',
            headers: authHeaders(alice.token),
            body: { name: '   ' }
        })
        assert.equal(emptyName.status, 400)

        const longName = await invokeHandler(handler, {
            method: 'POST',
            url: '/api/mcp_tokens',
            headers: authHeaders(alice.token),
            body: { name: 'x'.repeat(51) }
        })
        assert.equal(longName.status, 400)

        const badScope = await invokeHandler(handler, {
            method: 'POST',
            url: '/api/mcp_tokens',
            headers: authHeaders(alice.token),
            body: { name: 'Bad', scopes: 'admin' }
        })
        assert.equal(badScope.status, 400)

        // Create keys
        const full = await createMcpKey(alice.token, 'Claude Code', 'read,write')
        const readOnly = await createMcpKey(alice.token, 'Reader', 'read')
        assert.match(full.token, /^tsk_/)
        assert.equal(full.key.scopes, 'read,write')
        assert.equal(readOnly.key.scopes, 'read')
        assert.equal(full.key.token_prefix, full.token.slice(0, 12))
        assert.equal(full.key.token_hash, undefined)

        // List keys never leaks raw token or hash
        const listRes = await invokeHandler(handler, {
            method: 'GET',
            url: '/api/mcp_tokens',
            headers: authHeaders(alice.token)
        })
        assert.equal(listRes.status, 200)
        assert.equal(listRes.body.data.length, 2)
        for (const item of listRes.body.data) {
            assert.equal(item.token, undefined)
            assert.equal(item.token_hash, undefined)
            assert.equal(item.last_used_at, null)
        }

        // tsk_ token CANNOT access REST management endpoints
        for (const [method, url] of [
            ['GET', '/api/mcp_tokens'],
            ['POST', '/api/update_profile'],
            ['GET', '/api/get_all']
        ]) {
            const blocked = await invokeHandler(handler, {
                method,
                url,
                headers: authHeaders(full.token),
                body: method === 'POST' ? { username: 'hacked' } : undefined
            })
            assert.equal(blocked.status, 401, `Expected 401 for ${method} ${url} with tsk_ token`)
        }

        // First MCP call updates last_used_at
        const pingRes = await mcpCall(full.token, 'ping')
        assert.equal(pingRes.status, 200)
        const afterUse = await invokeHandler(handler, {
            method: 'GET',
            url: '/api/mcp_tokens',
            headers: authHeaders(alice.token)
        })
        const usedKey = afterUse.body.data.find(k => k.id === full.key.id)
        assert.ok(usedKey.last_used_at, 'last_used_at should be populated after MCP call')

        // Bob cannot revoke Alice's key
        const crossRevoke = await invokeHandler(handler, {
            method: 'POST',
            url: '/api/mcp_tokens/revoke',
            headers: authHeaders(bob.token),
            body: { id: full.key.id }
        })
        assert.equal(crossRevoke.status, 404)

        // Revoke key -> subsequent MCP calls return 401 with WWW-Authenticate
        const revokeRes = await invokeHandler(handler, {
            method: 'POST',
            url: '/api/mcp_tokens/revoke',
            headers: authHeaders(alice.token),
            body: { id: full.key.id }
        })
        assert.equal(revokeRes.status, 200)
        assert.equal(revokeRes.body.message, 'revoked')

        const rejected = await mcpCall(full.token, 'ping')
        assert.equal(rejected.status, 401)
        assert.equal(rejected.headers['www-authenticate'], 'Bearer realm="tasky-mcp"')

        // Enforce 20 active key cap
        for (let i = 0; i < 19; i++) {
            await createMcpKey(alice.token, `Key ${i}`, 'read')
        }
        const overCap = await invokeHandler(handler, {
            method: 'POST',
            url: '/api/mcp_tokens',
            headers: authHeaders(alice.token),
            body: { name: 'Key 21', scopes: 'read' }
        })
        assert.equal(overCap.status, 400)
        assert.match(overCap.body.error, /20/)
    })

    it('implements stateless Streamable HTTP compliance, SSE fallback, X-API-Key, batching, and rate limiting', async () => {
        const alice = await registerUser('alice', 'alice@test.com')
        const key = await createMcpKey(alice.token, 'Protocol Client', 'read,write')

        // GET & DELETE return 405
        for (const method of ['GET', 'DELETE']) {
            const res = await invokeHandler(handler, {
                method,
                url: '/api/mcp',
                headers: authHeaders(key.token)
            })
            assert.equal(res.status, 405)
            assert.equal(res.headers.allow, 'POST, OPTIONS')
        }

        // Initialize handshake + protocol version negotiation
        const initRes = await mcpCall(key.token, 'initialize', {
            protocolVersion: '2025-11-25',
            capabilities: {},
            clientInfo: { name: 'test-client', version: '1.0' }
        })
        assert.equal(initRes.status, 200)
        assert.equal(initRes.headers['mcp-protocol-version'], '2025-11-25')
        assert.equal(initRes.body.result.protocolVersion, '2025-11-25')
        assert.ok(initRes.body.result.capabilities.tools)
        assert.ok(initRes.body.result.capabilities.resources)
        assert.ok(initRes.body.result.capabilities.prompts)
        assert.ok(initRes.body.result.instructions.includes('get_workspace'))

        // Notification returns 202 empty body
        const notifRes = await invokeHandler(handler, {
            method: 'POST',
            url: '/api/mcp',
            headers: authHeaders(key.token),
            body: { jsonrpc: '2.0', method: 'notifications/initialized' }
        })
        assert.equal(notifRes.status, 202)
        assert.equal(notifRes.body, undefined)

        // Batch request
        const batchRes = await invokeHandler(handler, {
            method: 'POST',
            url: '/api/mcp',
            headers: authHeaders(key.token),
            body: [
                { jsonrpc: '2.0', id: 1, method: 'ping' },
                { jsonrpc: '2.0', method: 'notifications/initialized' },
                { jsonrpc: '2.0', id: 2, method: 'unknown/method' }
            ]
        })
        assert.equal(batchRes.status, 200)
        assert.equal(Array.isArray(batchRes.body), true)
        assert.equal(batchRes.body.length, 2)
        assert.deepEqual(batchRes.body[0], { jsonrpc: '2.0', id: 1, result: {} })
        assert.equal(batchRes.body[1].error.code, -32601)

        // Invalid JSON string returns -32700
        const parseErr = await invokeHandler(handler, {
            method: 'POST',
            url: '/api/mcp',
            headers: authHeaders(key.token),
            body: '{not-valid-json'
        })
        assert.equal(parseErr.status, 400)
        assert.equal(parseErr.body.error.code, -32700)

        // X-API-Key header fallback + SSE-only Accept header
        const sseRes = await invokeHandler(handler, {
            method: 'POST',
            url: '/api/mcp',
            headers: {
                'x-api-key': key.token,
                accept: 'text/event-stream'
            },
            body: { jsonrpc: '2.0', id: 9, method: 'ping' }
        })
        assert.equal(sseRes.status, 200)
        assert.match(sseRes.headers['content-type'], /^text\/event-stream/)
        assert.match(sseRes.body, /^event: message\ndata: \{"jsonrpc":"2\.0","id":9,"result":\{\}\}\n\n$/)

        // Dedicated MCP rate limiting returns 429 JSON-RPC error
        const limitedHandler = createApiHandler({
            sql,
            jwtSecret: TEST_JWT_SECRET,
            rateLimitEnabled: true
        })
        await sql`
            INSERT INTO rate_limits (key, count, reset_at)
            VALUES ('mcp:203.0.113.77', 600, NOW() + INTERVAL '5 minutes')
        `
        const limitedRes = await invokeHandler(limitedHandler, {
            method: 'POST',
            url: '/api/mcp',
            headers: {
                'x-forwarded-for': '203.0.113.77',
                ...authHeaders(key.token)
            },
            body: { jsonrpc: '2.0', id: 1, method: 'ping' }
        })
        assert.equal(limitedRes.status, 429)
        assert.ok(Number(limitedRes.headers['retry-after']) >= 1)
        assert.equal(limitedRes.body.error.code, -32000)
    })

    it('enforces read-only scope across tools/list and tools/call', async () => {
        const alice = await registerUser('alice', 'alice@test.com')
        const fullKey = await createMcpKey(alice.token, 'Full', 'read,write')
        const readKey = await createMcpKey(alice.token, 'ReadOnly', 'read')

        const fullToolsRes = await mcpCall(fullKey.token, 'tools/list')
        assert.equal(fullToolsRes.body.result.tools.length, 15)

        const readToolsRes = await mcpCall(readKey.token, 'tools/list')
        const readNames = readToolsRes.body.result.tools.map(t => t.name).sort()
        assert.deepEqual(readNames, [
            'get_digest',
            'get_task',
            'get_workspace',
            'list_comments',
            'search_tasks'
        ])

        for (const [toolName, args] of [
            ['create_task', { name: 'Blocked' }],
            ['update_task', { task_id: 1, name: 'Blocked' }],
            ['batch_update_tasks', { updates: [{ task_id: 1, is_done: true }] }],
            ['move_task', { task_id: 1, new_parent_id: null }],
            ['delete_task', { task_id: 1 }],
            ['add_comment', { task_id: 1, body: 'Blocked' }],
            ['share_task', { task_id: 1, username: 'bob' }],
            ['unshare_task', { task_id: 1, username: 'bob' }]
        ]) {
            const res = await callTool(readKey.token, toolName, args)
            assert.equal(res.isError, true, `Expected read-only key to block ${toolName}`)
            assert.match(res.content[0].text, /read-only scope/i)
        }

        const tasks = await sql`SELECT count(*)::int AS cnt FROM tsk_list`
        assert.equal(tasks[0].cnt, 0)
    })

    it('supports all 15 tools end-to-end with zero profile_pic leakage, cycle protection, batch safety, and ancestor isolation', async () => {
        const alice = await registerUser('alice', 'alice@test.com', FAKE_AVATAR)
        const bob = await registerUser('bob', 'bob@test.com', FAKE_AVATAR)
        const carol = await registerUser('carol', 'carol@test.com', FAKE_AVATAR)

        const aliceKey = await createMcpKey(alice.token, 'Alice Agent', 'read,write')
        const bobKey = await createMcpKey(bob.token, 'Bob Agent', 'read,write')

        const overdueDate = utcDateOffset(-2)
        const todayDate = utcDateOffset(0)
        const soonDate = utcDateOffset(3)

        // create_task rejects invalid nested child BEFORE inserting anything
        const badTree = await callTool(aliceKey.token, 'create_task', {
            name: 'Valid Root',
            children: [
                { name: 'Valid Child' },
                { name: 'x'.repeat(55) }
            ]
        })
        assert.equal(badTree.isError, true)
        assert.match(badTree.content[0].text, /children\[1\]\.name/)
        assert.equal((await sql`SELECT count(*)::int AS cnt FROM tsk_list`)[0].cnt, 0)

        // create_task rejects >50 tasks upfront
        const bigTree = await callTool(aliceKey.token, 'create_task', {
            name: 'Too Big',
            children: Array.from({ length: 50 }, (_, i) => ({ name: `Task ${i}` }))
        })
        assert.equal(bigTree.isError, true)
        assert.equal((await sql`SELECT count(*)::int AS cnt FROM tsk_list`)[0].cnt, 0)

        // create_task creates nested tree in 1 call
        const createdTree = await callTool(aliceKey.token, 'create_task', {
            name: 'Secret Parent',
            priority: 'High',
            description: 'Private root description',
            notes: 'Keep secret',
            links: 'https://example.com/spec',
            children: [
                {
                    name: 'Shared Milestone',
                    priority: 'High',
                    end_date: overdueDate,
                    assigned_to: 'alice, bob',
                    children: [
                        { name: 'Ship API', priority: 'Medium', end_date: todayDate, assigned_to: 'bob' },
                        { name: 'Write Docs', priority: 'Low', end_date: soonDate }
                    ]
                },
                {
                    name: 'Done Item',
                    is_done: true
                }
            ]
        })
        assert.equal(createdTree.isError, undefined)
        const treeData = createdTree.structuredContent
        assert.equal(treeData.created_count, 5)
        const rootId = treeData.task.id
        const milestoneId = treeData.task.children[0].id
        const shipApiId = treeData.task.children[0].children[0].id
        const writeDocsId = treeData.task.children[0].children[1].id
        const doneItemId = treeData.task.children[1].id

        // get_digest parity with GET /api/tree_digest
        const restDigest = await invokeHandler(handler, {
            method: 'GET',
            url: '/api/tree_digest',
            headers: authHeaders(alice.token)
        })
        const mcpDigest = (await callTool(aliceKey.token, 'get_digest')).structuredContent.digest
        assert.equal(mcpDigest, restDigest.body.digest)
        assert.equal(treeData.digest, restDigest.body.digest)

        // share_task + verify zero profile_pic leakage + private ancestor isolation
        const shareRes = await callTool(aliceKey.token, 'share_task', { task_id: milestoneId, username: 'bob' })
        assert.equal(shareRes.structuredContent.shared, true)
        assert.deepEqual(shareRes.structuredContent.contributor, { id: bob.user.id, username: 'bob' })
        assert.equal(JSON.stringify(shareRes).includes('profile_pic'), false)
        assert.equal(JSON.stringify(shareRes).includes('AAAA'), false)

        const shareCarol = await callTool(aliceKey.token, 'share_task', { task_id: milestoneId, username: 'carol' })
        assert.equal(shareCarol.structuredContent.shared, true)

        // Bob tries to share (owner-only) -> error
        const bobShare = await callTool(bobKey.token, 'share_task', { task_id: milestoneId, username: 'alice' })
        assert.equal(bobShare.isError, true)

        // get_workspace compact mode + stats + no profile_pic
        const wsCompact = (await callTool(aliceKey.token, 'get_workspace', {
            include_completed: false,
            include_details: false,
            max_depth: 1
        })).structuredContent
        assert.equal(wsCompact.stats.total_tasks, 5)
        assert.equal(wsCompact.stats.open_tasks, 4)
        assert.equal(wsCompact.stats.completed_tasks, 1)
        assert.equal(wsCompact.stats.overdue_tasks, 1)
        assert.equal(wsCompact.stats.due_today_tasks, 1)
        assert.equal(wsCompact.stats.due_soon_tasks, 1)
        assert.equal(wsCompact.stats.assigned_to_me_open, 1)
        assert.equal(wsCompact.my_projects[0].description, undefined)
        assert.equal(wsCompact.my_projects[0].has_description, true)
        assert.equal(wsCompact.my_projects[0].children[0].truncated_children_count, 2)
        assert.equal(JSON.stringify(wsCompact).includes('profile_pic'), false)
        assert.equal(JSON.stringify(wsCompact).includes('AAAA'), false)

        // search_tasks filters
        const overdueSearch = (await callTool(aliceKey.token, 'search_tasks', { due: 'overdue' })).structuredContent
        assert.equal(overdueSearch.total_matches, 1)
        assert.equal(overdueSearch.tasks[0].id, milestoneId)
        assert.equal(overdueSearch.tasks[0].path, 'Secret Parent')

        const unassignedSearch = (await callTool(aliceKey.token, 'search_tasks', { assigned_to: 'unassigned', status: 'open' })).structuredContent
        assert.deepEqual(unassignedSearch.tasks.map(t => t.id).sort((a, b) => a - b), [rootId, writeDocsId].sort((a, b) => a - b))

        const bobMine = (await callTool(bobKey.token, 'search_tasks', { assigned_to: 'me', status: 'open' })).structuredContent
        assert.equal(bobMine.total_matches, 2)
        assert.equal(bobMine.tasks.every(t => t.is_shared === true), true)

        // get_task for Bob on shared child does NOT leak "Secret Parent"
        const bobChildDetail = (await callTool(bobKey.token, 'get_task', { task_id: shipApiId })).structuredContent
        assert.equal(bobChildDetail.path, 'Shared Milestone')
        assert.deepEqual(bobChildDetail.ancestors, [{ id: milestoneId, name: 'Shared Milestone' }])
        assert.equal(JSON.stringify(bobChildDetail).includes('Secret Parent'), false)
        assert.equal(bobChildDetail.permissions.can_delete, false)
        assert.equal(bobChildDetail.permissions.can_share, false)
        assert.equal(bobChildDetail.contributors.inherited.some(c => c.username === 'carol' && c.from_task_id === milestoneId), true)
        assert.equal(bobChildDetail.contributors.assignable_usernames.includes('bob'), true)
        assert.equal(JSON.stringify(bobChildDetail).includes('profile_pic'), false)

        // Comments lifecycle
        const c1 = (await callTool(aliceKey.token, 'add_comment', { task_id: shipApiId, body: 'First note' })).structuredContent.comment
        const c2 = (await callTool(bobKey.token, 'add_comment', { task_id: shipApiId, body: 'Second note' })).structuredContent.comment
        assert.equal(c1.username, 'alice')
        assert.equal(c2.username, 'bob')

        const commentsList = (await callTool(bobKey.token, 'list_comments', { task_id: shipApiId, limit: 10 })).structuredContent
        assert.deepEqual(commentsList.comments.map(c => c.id), [c1.id, c2.id])
        assert.equal(JSON.stringify(commentsList).includes('profile_pic'), false)

        // Bob cannot edit/delete Alice's comment
        assert.equal((await callTool(bobKey.token, 'update_comment', { task_id: shipApiId, comment_id: c1.id, body: 'Nope' })).isError, true)
        assert.equal((await callTool(bobKey.token, 'delete_comment', { task_id: shipApiId, comment_id: c1.id })).isError, true)

        // Bob edits own comment & Alice deletes own comment
        const edited = (await callTool(bobKey.token, 'update_comment', { task_id: shipApiId, comment_id: c2.id, body: 'Updated note' })).structuredContent.comment
        assert.equal(edited.body, 'Updated note')
        assert.ok(edited.edited_at)

        const delComment = (await callTool(aliceKey.token, 'delete_comment', { task_id: shipApiId, comment_id: c1.id })).structuredContent
        assert.equal(delComment.deleted, true)

        // update_task with cascade_done
        const updMilestone = (await callTool(aliceKey.token, 'update_task', {
            task_id: milestoneId,
            is_done: true,
            cascade_done: true,
            notes: 'All wrapped up'
        })).structuredContent
        assert.equal(updMilestone.task.is_done, true)
        assert.deepEqual(updMilestone.cascaded_subtask_ids.sort((a, b) => a - b), [shipApiId, writeDocsId].sort((a, b) => a - b))

        // batch_update_tasks rejects whole batch if one ID is unauthorized/missing (zero partial writes)
        const badBatch = await callTool(bobKey.token, 'batch_update_tasks', {
            updates: [
                { task_id: shipApiId, priority: 'High' },
                { task_id: rootId, priority: 'Low' }
            ]
        })
        assert.equal(badBatch.isError, true)
        const shipRowAfterBadBatch = (await sql`SELECT priority FROM tsk_list WHERE id = ${shipApiId}`)[0]
        assert.equal(shipRowAfterBadBatch.priority, 'Medium')

        // batch_update_tasks valid multi-update
        const goodBatch = (await callTool(aliceKey.token, 'batch_update_tasks', {
            updates: [
                { task_id: shipApiId, is_done: false, priority: 'High' },
                { task_id: writeDocsId, is_done: false, notes: 'Ready' }
            ]
        })).structuredContent
        assert.equal(goodBatch.updated_count, 2)

        // move_task cycle & ownership protection
        assert.equal((await callTool(aliceKey.token, 'move_task', { task_id: rootId, new_parent_id: rootId })).isError, true)
        assert.equal((await callTool(aliceKey.token, 'move_task', { task_id: rootId, new_parent_id: shipApiId })).isError, true)

        // Bob has his own project -> cannot move Alice's shared task into Bob's private project or to root
        const bobRoot = (await callTool(bobKey.token, 'create_task', { name: 'Bob Private' })).structuredContent.task.id
        assert.equal((await callTool(bobKey.token, 'move_task', { task_id: shipApiId, new_parent_id: null })).isError, true)
        assert.equal((await callTool(bobKey.token, 'move_task', { task_id: shipApiId, new_parent_id: bobRoot })).isError, true)

        // Alice promotes writeDocsId to root
        const promoted = (await callTool(aliceKey.token, 'move_task', { task_id: writeDocsId, new_parent_id: null })).structuredContent
        assert.equal(promoted.moved, true)
        assert.equal(promoted.task.parent_id, null)

        // unshare_task by username and user_id
        const unshareBob = (await callTool(aliceKey.token, 'unshare_task', { task_id: milestoneId, username: 'bob' })).structuredContent
        assert.equal(unshareBob.unshared, true)
        assert.equal(unshareBob.removed_user_id, bob.user.id)

        const unshareCarol = (await callTool(aliceKey.token, 'unshare_task', { task_id: milestoneId, user_id: carol.user.id })).structuredContent
        assert.equal(unshareCarol.unshared, true)
        assert.equal(unshareCarol.removed_user_id, carol.user.id)

        // delete_task owner-only
        assert.equal((await callTool(bobKey.token, 'delete_task', { task_id: doneItemId })).isError, true)
        const deleted = (await callTool(aliceKey.token, 'delete_task', { task_id: rootId })).structuredContent
        assert.equal(deleted.deleted, true)
        assert.equal(deleted.deleted_count, 4) // root + milestone + shipApi + doneItem (writeDocs was moved to root)

        const finalRestDigest = await invokeHandler(handler, {
            method: 'GET',
            url: '/api/tree_digest',
            headers: authHeaders(alice.token)
        })
        assert.equal(deleted.digest, finalRestDigest.body.digest)
    })

    it('exposes all resources, resource templates, and prompts accurately', async () => {
        const alice = await registerUser('alice', 'alice@test.com')
        const bob = await registerUser('bob', 'bob@test.com')
        const aliceKey = await createMcpKey(alice.token, 'Alice', 'read,write')
        const bobKey = await createMcpKey(bob.token, 'Bob', 'read')

        const created = (await callTool(aliceKey.token, 'create_task', {
            name: 'Launch Plan',
            assigned_to: 'alice',
            end_date: utcDateOffset(1),
            priority: 'High'
        })).structuredContent.task
        await callTool(aliceKey.token, 'add_comment', { task_id: created.id, body: 'Initial kickoff' })

        // Static resources & templates lists
        const rList = await mcpCall(aliceKey.token, 'resources/list')
        assert.equal(rList.body.result.resources.length, 4)

        const rtList = await mcpCall(aliceKey.token, 'resources/templates/list')
        assert.equal(rtList.body.result.resourceTemplates.length, 2)

        for (const uri of [
            'tasky://workspace',
            'tasky://tasks/open',
            'tasky://tasks/due',
            'tasky://tasks/mine',
            `tasky://task/${created.id}`,
            `tasky://task/${created.id}/comments`
        ]) {
            const readRes = await mcpCall(aliceKey.token, 'resources/read', { uri })
            assert.equal(readRes.body.error, undefined, `Error reading ${uri}: ${JSON.stringify(readRes.body)}`)
            assert.equal(readRes.body.result.contents[0].uri, uri)
            assert.equal(readRes.body.result.contents[0].mimeType, 'application/json')
            JSON.parse(readRes.body.result.contents[0].text)
        }

        // Bob cannot read Alice's private task URI
        const forbiddenRead = await mcpCall(bobKey.token, 'resources/read', { uri: `tasky://task/${created.id}` })
        assert.equal(forbiddenRead.body.error.code, -32002)

        // Prompts
        const pList = await mcpCall(aliceKey.token, 'prompts/list')
        assert.deepEqual(
            pList.body.result.prompts.map(p => p.name),
            ['daily_briefing', 'plan_project', 'work_on_task', 'triage_workspace']
        )

        const briefing = await mcpCall(aliceKey.token, 'prompts/get', { name: 'daily_briefing' })
        assert.equal(briefing.body.result.messages.length, 1)

        const planPrompt = await mcpCall(aliceKey.token, 'prompts/get', { name: 'plan_project', arguments: { goal: 'Ship v2' } })
        assert.match(planPrompt.body.result.messages[0].content.text, /Ship v2/)

        const missingGoal = await mcpCall(aliceKey.token, 'prompts/get', { name: 'plan_project', arguments: {} })
        assert.equal(missingGoal.body.error.code, -32602)

        const workPrompt = await mcpCall(aliceKey.token, 'prompts/get', { name: 'work_on_task', arguments: { task_id: String(created.id) } })
        assert.match(workPrompt.body.result.messages[0].content.text, new RegExp(String(created.id)))

        const triagePrompt = await mcpCall(aliceKey.token, 'prompts/get', { name: 'triage_workspace', arguments: { project_id: String(created.id) } })
        assert.match(triagePrompt.body.result.messages[0].content.text, /batch_update_tasks/)
    })
})
