const { describe, it, before, after, beforeEach } = require('node:test')
const assert = require('node:assert/strict')
const { execFileSync } = require('node:child_process')
const fs = require('node:fs')
const net = require('node:net')
const os = require('node:os')
const path = require('node:path')
const jwt = require('jsonwebtoken')
const axios = require('axios')

const { createSqlClient } = require('../src/db')
const { initDb, CURRENT_SCHEMA_VERSION } = require('../src/schema')
const { computeDigestFromTasks, deleteTaskSubtree } = require('../src/queries')
const { createApiHandler } = require('../src/handler')

const PG_BIN_DIR = '/usr/lib/postgresql/16/bin'
const TEST_JWT_SECRET = 'test-secret-key-for-tasky-integration-tests-32bytes'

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
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tasky-pg-test-'))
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

    const databaseUrl = `postgresql://postgres@127.0.0.1:${port}/postgres`

    return {
        databaseUrl,
        stop() {
            try {
                execFileSync(path.join(PG_BIN_DIR, 'pg_ctl'), [
                    '-D', dataDir,
                    '-m', 'immediate',
                    '-w',
                    'stop'
                ], { stdio: 'pipe' })
            } catch {
                // Already stopped or failed to start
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

describe('TaskyV2 Backend API integration tests', () => {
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

    async function registerUser(username, email, password = 'Password1!', profile_pic) {
        const res = await invokeHandler(handler, {
            method: 'POST',
            url: '/api/register',
            body: { username, email, password, profile_pic }
        })
        assert.equal(res.status, 200, JSON.stringify(res.body))
        return res.body
    }

    function authHeaders(token) {
        return { authorization: `Bearer ${token}` }
    }

    it('throws clearly when DATABASE_URL is missing and refuses missing JWT_SECRET', async () => {
        assert.throws(() => createSqlClient(''), /DATABASE_URL/)
        assert.throws(() => createSqlClient(undefined), /DATABASE_URL/)

        const noSecretHandler = createApiHandler({
            sql,
            jwtSecret: '',
            rateLimitEnabled: false
        })
        const res = await invokeHandler(noSecretHandler, {
            method: 'GET',
            url: '/api/me'
        })
        assert.equal(res.status, 500)
        assert.match(res.body.error, /not configured/i)

        const apiIndex = require('../../api/index.js')
        const prevSecret = process.env.JWT_SECRET
        const prevDb = process.env.DATABASE_URL
        try {
            process.env.DATABASE_URL = 'postgresql://localhost:5432/postgres'
            delete process.env.JWT_SECRET
            const apiRes = await invokeHandler(apiIndex, { method: 'GET', url: '/api/me' })
            assert.equal(apiRes.status, 500)
            assert.equal(apiRes.headers['x-content-type-options'], 'nosniff')
            assert.equal(apiRes.headers['x-frame-options'], 'DENY')
            assert.equal(apiRes.headers['referrer-policy'], 'no-referrer')
        } finally {
            if (prevSecret === undefined) delete process.env.JWT_SECRET
            else process.env.JWT_SECRET = prevSecret
            if (prevDb === undefined) delete process.env.DATABASE_URL
            else process.env.DATABASE_URL = prevDb
        }
    })

    it('initializes schema idempotently, cleans orphan/duplicate shares, and cascades deletes', async () => {
        // Legacy-style tables missing FKs & unique constraint
        await sql`DROP TABLE IF EXISTS mcp_tokens`
        await sql`DROP TABLE IF EXISTS task_comments`
        await sql`DROP TABLE IF EXISTS task_shares`
        await sql`DROP TABLE IF EXISTS tsk_list`
        await sql`DROP TABLE IF EXISTS users`

        await sql`CREATE TABLE users (id SERIAL PRIMARY KEY, username TEXT UNIQUE, email TEXT UNIQUE, password TEXT, profile_pic TEXT)`
        await sql`CREATE TABLE tsk_list (id SERIAL PRIMARY KEY, name TEXT, parent_id INTEGER, user_id INTEGER, is_done INTEGER DEFAULT 0, is_expanded INTEGER DEFAULT 1, description TEXT DEFAULT '', start_date TEXT DEFAULT '', end_date TEXT DEFAULT '', assigned_to TEXT DEFAULT '', links TEXT DEFAULT '', notes TEXT DEFAULT '', priority TEXT DEFAULT '')`
        await sql`CREATE TABLE task_shares (id SERIAL PRIMARY KEY, task_id INTEGER, user_id INTEGER)`

        const [u1] = await sql`INSERT INTO users (username, email, password) VALUES ('u1', 'u1@test.com', 'hash') RETURNING id`
        const [u2] = await sql`INSERT INTO users (username, email, password) VALUES ('u2', 'u2@test.com', 'hash') RETURNING id`
        const [t1] = await sql`INSERT INTO tsk_list (name, parent_id, user_id) VALUES ('root', NULL, ${u1.id}) RETURNING id`
        await sql`INSERT INTO tsk_list (name, parent_id, user_id) VALUES ('orphan-parent', 99999, ${u1.id})`
        await sql`INSERT INTO task_shares (task_id, user_id) VALUES (${t1.id}, ${u2.id})`
        await sql`INSERT INTO task_shares (task_id, user_id) VALUES (${t1.id}, ${u2.id})` // duplicate
        await sql`INSERT INTO task_shares (task_id, user_id) VALUES (99999, ${u2.id})` // orphan task
        await sql`INSERT INTO task_shares (task_id, user_id) VALUES (${t1.id}, 99999)` // orphan user

        await initDb(sql)
        await initDb(sql) // second call must be idempotent without duplicate constraints

        const remainingShares = await sql`SELECT task_id, user_id FROM task_shares`
        assert.equal(remainingShares.length, 1)
        assert.deepEqual(remainingShares[0], { task_id: t1.id, user_id: u2.id })

        const fkCount = await sql`
            SELECT count(*)::int AS cnt
            FROM pg_constraint
            WHERE conrelid IN ('tsk_list'::regclass, 'task_shares'::regclass)
              AND contype = 'f'
        `
        assert.equal(fkCount[0].cnt, 4)

        // Cascade delete removes shares automatically
        await sql`DELETE FROM tsk_list WHERE id = ${t1.id}`
        const afterDelete = await sql`SELECT * FROM task_shares`
        assert.equal(afterDelete.length, 0)
    })

    it('enforces validation rules on register and update_profile including password strength and profile_pic', async () => {
        const weakPasswords = ['short1!', 'alllowercase1!', 'ALLUPPERCASE1!', 'NoDigits!!', 'NoSpecial123']
        for (const pw of weakPasswords) {
            const res = await invokeHandler(handler, {
                method: 'POST',
                url: '/register',
                body: { username: 'alice', email: 'alice@test.com', password: pw }
            })
            assert.equal(res.status, 400, `Expected weak password "${pw}" to be rejected`)
        }

        const badPic = await invokeHandler(handler, {
            method: 'POST',
            url: '/api/register',
            body: {
                username: 'alice',
                email: 'alice@test.com',
                password: 'Password1!',
                profile_pic: 'javascript:alert(1)'
            }
        })
        assert.equal(badPic.status, 400)

        const bigPic = await invokeHandler(handler, {
            method: 'POST',
            url: '/api/register',
            body: {
                username: 'alice',
                email: 'alice@test.com',
                password: 'Password1!',
                profile_pic: 'data:image/png;base64,' + 'A'.repeat(350001)
            }
        })
        assert.equal(bigPic.status, 400)

        const badUsername = await invokeHandler(handler, {
            method: 'POST',
            url: '/api/register',
            body: { username: 'thisnameiswaytoolong', email: 'alice@test.com', password: 'Password1!' }
        })
        assert.equal(badUsername.status, 400)

        const reg = await registerUser('alice', 'alice@test.com', 'Password1!', 'https://example.com/a.png')

        // Weak password rejected on update_profile
        const weakUpdate = await invokeHandler(handler, {
            method: 'POST',
            url: '/api/update_profile',
            headers: authHeaders(reg.token),
            body: { username: 'alice', password: 'weak' }
        })
        assert.equal(weakUpdate.status, 400)

        // Strong password accepted & old pic preserved when omitted
        const strongUpdate = await invokeHandler(handler, {
            method: 'POST',
            url: '/api/update_profile',
            headers: authHeaders(reg.token),
            body: { username: 'alice', password: 'NewPassword2@' }
        })
        assert.equal(strongUpdate.status, 200)
        assert.equal(strongUpdate.body.user.profile_pic, 'https://example.com/a.png')
        assert.ok(strongUpdate.body.token)

        const oldLogin = await invokeHandler(handler, {
            method: 'POST',
            url: '/login',
            body: { username: 'alice', password: 'Password1!' }
        })
        assert.equal(oldLogin.status, 401)

        const newLogin = await invokeHandler(handler, {
            method: 'POST',
            url: '/login',
            body: { username: 'alice', password: 'NewPassword2@' }
        })
        assert.equal(newLogin.status, 200)
    })

    it('persists logout token revocation and separates 401 from 403 strictly', async () => {
        const alice = await registerUser('alice', 'alice@test.com')

        // Missing token -> 401
        const missing = await invokeHandler(handler, { method: 'GET', url: '/api/me' })
        assert.equal(missing.status, 401)

        // Invalid signature -> 401
        const forged = jwt.sign({ id: alice.user.id, username: 'alice' }, 'wrong-secret')
        const invalid = await invokeHandler(handler, {
            method: 'GET',
            url: '/api/me',
            headers: authHeaders(forged)
        })
        assert.equal(invalid.status, 401)

        // Expired token -> 401
        const expired = jwt.sign({ id: alice.user.id, username: 'alice' }, TEST_JWT_SECRET, { expiresIn: -10 })
        const expRes = await invokeHandler(handler, {
            method: 'GET',
            url: '/api/me',
            headers: authHeaders(expired)
        })
        assert.equal(expRes.status, 401)

        // GET /me works before logout
        const meBefore = await invokeHandler(handler, {
            method: 'GET',
            url: '/api/me',
            headers: authHeaders(alice.token)
        })
        assert.equal(meBefore.status, 200)
        assert.deepEqual(meBefore.body.user, alice.user)

        // Logout revokes token in PostgreSQL
        const decoded = jwt.decode(alice.token)
        assert.ok(decoded.jti)
        const logoutRes = await invokeHandler(handler, {
            method: 'POST',
            url: '/api/logout',
            headers: authHeaders(alice.token)
        })
        assert.equal(logoutRes.status, 200)

        // Fresh handler instance (simulating cold start / separate lambda) still rejects revoked token with 401
        const freshHandler = createApiHandler({
            sql,
            jwtSecret: TEST_JWT_SECRET,
            rateLimitEnabled: false
        })
        const meAfter = await invokeHandler(freshHandler, {
            method: 'GET',
            url: '/me',
            headers: authHeaders(alice.token)
        })
        assert.equal(meAfter.status, 401)
    })

    it('blocks IDOR access with 403/404 and allows owner/contributor authorized actions', async () => {
        const alice = await registerUser('alice', 'alice@test.com')
        const bob = await registerUser('bob', 'bob@test.com')
        const eve = await registerUser('eve', 'eve@test.com')

        // Alice creates root task with assigned_to
        const addRoot = await invokeHandler(handler, {
            method: 'POST',
            url: '/api/add_tsk',
            headers: authHeaders(alice.token),
            body: { name: 'Root', parent_id: null, assigned_to: 'alice' }
        })
        assert.equal(addRoot.status, 200)
        assert.equal(addRoot.body.data.assigned_to, 'alice')
        const rootId = addRoot.body.id

        // Invalid integer id -> 400
        const badId = await invokeHandler(handler, {
            method: 'POST',
            url: '/api/update_status',
            headers: authHeaders(alice.token),
            body: { id: 'abc', is_done: true }
        })
        assert.equal(badId.status, 400)

        // Non-existent task -> 404
        const missingTask = await invokeHandler(handler, {
            method: 'POST',
            url: '/api/update_status',
            headers: authHeaders(alice.token),
            body: { id: 99999, is_done: true }
        })
        assert.equal(missingTask.status, 404)

        // Eve denied (403) across every endpoint
        const checks = [
            { method: 'POST', url: '/api/update_status', body: { id: rootId, is_done: true } },
            { method: 'POST', url: '/api/update_expanded', body: { id: rootId, is_expanded: false } },
            { method: 'POST', url: '/api/update_details', body: { id: rootId, field: 'notes', value: 'hacked' } },
            { method: 'POST', url: '/api/add_tsk', body: { name: 'Sneaky', parent_id: rootId } },
            { method: 'GET', url: `/api/get_contr?task_id=${rootId}` },
            { method: 'POST', url: '/api/del_tsk', body: { id: rootId } },
            { method: 'POST', url: '/api/share_task', body: { task_id: rootId, username: 'bob' } },
            { method: 'POST', url: '/api/rem_contr', body: { task_id: rootId, user_id: bob.user.id } }
        ]
        for (const req of checks) {
            const res = await invokeHandler(handler, {
                ...req,
                headers: authHeaders(eve.token)
            })
            assert.equal(res.status, 403, `Expected 403 for Eve on ${req.method} ${req.url}, got ${res.status}`)
        }

        // Alice shares root task with Bob
        const shareRes = await invokeHandler(handler, {
            method: 'POST',
            url: '/api/share_task',
            headers: authHeaders(alice.token),
            body: { task_id: rootId, username: 'bob' }
        })
        assert.equal(shareRes.status, 200)
        assert.ok(shareRes.body.prev_digest)
        assert.ok(shareRes.body.digest)
        assert.notEqual(shareRes.body.prev_digest, shareRes.body.digest)

        // Bob can read contributors, add subtask, update status with boolean is_done, update expanded, update details
        const contr = await invokeHandler(handler, {
            method: 'GET',
            url: `/get_contr?task_id=${rootId}`,
            headers: authHeaders(bob.token)
        })
        assert.equal(contr.status, 200)
        assert.equal(contr.body.data.length, 1)
        assert.equal(contr.body.data[0].username, 'bob')

        const bobSub = await invokeHandler(handler, {
            method: 'POST',
            url: '/add_tsk',
            headers: authHeaders(bob.token),
            body: { name: 'Bob subtask', parent_id: rootId, assigned_to: 'bob' }
        })
        assert.equal(bobSub.status, 200)

        const statusRes = await invokeHandler(handler, {
            method: 'POST',
            url: '/api/update_status',
            headers: authHeaders(bob.token),
            body: { id: rootId, is_done: true }
        })
        assert.equal(statusRes.status, 200)

        const expRes = await invokeHandler(handler, {
            method: 'POST',
            url: '/api/update_expanded',
            headers: authHeaders(bob.token),
            body: { id: rootId, is_expanded: false }
        })
        assert.equal(expRes.status, 200)

        const [stored] = await sql`SELECT is_done, is_expanded FROM tsk_list WHERE id = ${rootId}`
        assert.equal(stored.is_done, 1)
        assert.equal(stored.is_expanded, 0)

        // Bob CANNOT delete Alice's root task (403)
        const bobDelRoot = await invokeHandler(handler, {
            method: 'POST',
            url: '/api/del_tsk',
            headers: authHeaders(bob.token),
            body: { id: rootId }
        })
        assert.equal(bobDelRoot.status, 403)

        // Alice (ancestor owner) CAN delete Bob's subtask
        const aliceDelSub = await invokeHandler(handler, {
            method: 'POST',
            url: '/api/del_tsk',
            headers: authHeaders(alice.token),
            body: { id: bobSub.body.id }
        })
        assert.equal(aliceDelSub.status, 200)
        assert.notEqual(aliceDelSub.body.prev_digest, aliceDelSub.body.digest)
    })

    it('keeps task comments chronological and restricts changes to authors with task access', async () => {
        const alice = await registerUser('alice', 'alice@test.com')
        const bob = await registerUser('bob', 'bob@test.com')
        const [root] = await sql`INSERT INTO tsk_list (name, user_id) VALUES ('Root', ${alice.user.id}) RETURNING id`
        const [task] = await sql`
            INSERT INTO tsk_list (name, parent_id, user_id) VALUES ('Subtask', ${root.id}, ${alice.user.id}) RETURNING id
        `
        const post = (user, path, body) => invokeHandler(handler, {
            method: 'POST', url: '/api/' + path, headers: authHeaders(user.token), body: { task_id: task.id, ...body }
        })
        const read = (user, suffix = '') => invokeHandler(handler, {
            url: `/api/comments?task_id=${task.id}${suffix}`, headers: authHeaders(user.token)
        })

        assert.deepEqual((await read(alice)).body, { data: [], authors: {}, has_more: false })
        assert.equal((await read(bob)).status, 403)
        assert.equal((await post(bob, 'comments', { body: 'Hello' })).status, 403)
        for (const body of ['   ', null, 'x'.repeat(4001)]) {
            assert.equal((await post(alice, 'comments', { body })).status, 400)
        }
        await sql`INSERT INTO task_shares (task_id, user_id) VALUES (${root.id}, ${bob.user.id})`
        const first = await post(bob, 'comments', { body: ' Hello ', user_id: alice.user.id })
        assert.equal(first.status, 200)
        const { id } = first.body.data
        assert.equal(first.body.data.user_id, bob.user.id)
        assert.equal(first.body.data.body, 'Hello')
        assert.equal((await post(alice, 'edit_comment', { id, body: 'Changed' })).status, 404)
        assert.equal((await post(alice, 'delete_comment', { id })).status, 404)
        assert.equal((await post(bob, 'delete_comment', { id, task_id: root.id })).status, 404)
        const edit = await post(bob, 'edit_comment', { id, body: '**Ready**' })
        assert.ok(edit.body.data.edited_at)
        const reply = await post(alice, 'comments', { body: 'Thanks' })
        const thread = (await read(bob)).body
        assert.deepEqual(thread.data.map(c => c.body), ['**Ready**', 'Thanks'])
        assert.deepEqual(thread.authors[bob.user.id], { username: 'bob', profile_pic: null })
        assert.equal((await post(alice, 'delete_comment', { id: reply.body.data.id })).status, 200)

        await sql`INSERT INTO task_comments (task_id, user_id, body)
                  SELECT ${task.id}, ${alice.user.id}, n::text FROM generate_series(1,20) n`
        const latest = (await read(bob)).body
        assert.equal(latest.has_more, true)
        assert.equal(latest.data.length, 20)
        const earlier = (await read(bob, '&before=' + latest.data[0].id)).body
        assert.equal(earlier.has_more, false)
        assert.deepEqual(earlier.data.map(c => c.id), [id])
        await sql`DELETE FROM task_shares WHERE task_id = ${root.id}`
        assert.equal((await read(bob)).status, 403)
        assert.equal((await post(bob, 'delete_comment', { id })).status, 403)
        await deleteTaskSubtree(sql, root.id)
        assert.deepEqual(await sql`SELECT id FROM task_comments`, [])
    })

    it('propagates username rename to exact assigned_to tokens without corrupting substrings', async () => {
        const al = await registerUser('al', 'al@test.com')
        await registerUser('alice', 'alice@test.com')

        const t1 = await invokeHandler(handler, {
            method: 'POST',
            url: '/api/add_tsk',
            headers: authHeaders(al.token),
            body: { name: 'T1', assigned_to: 'al' }
        })
        const t2 = await invokeHandler(handler, {
            method: 'POST',
            url: '/api/add_tsk',
            headers: authHeaders(al.token),
            body: { name: 'T2', assigned_to: 'alice' }
        })
        const t3 = await invokeHandler(handler, {
            method: 'POST',
            url: '/api/add_tsk',
            headers: authHeaders(al.token),
            body: { name: 'T3', assigned_to: 'alice, al, alan' }
        })
        const t4 = await invokeHandler(handler, {
            method: 'POST',
            url: '/api/add_tsk',
            headers: authHeaders(al.token),
            body: { name: 'T4', assigned_to: 'al,alice' }
        })

        const renameRes = await invokeHandler(handler, {
            method: 'POST',
            url: '/api/update_profile',
            headers: authHeaders(al.token),
            body: { username: 'alex' }
        })
        assert.equal(renameRes.status, 200)
        assert.equal(renameRes.body.user.username, 'alex')
        assert.equal(jwt.decode(renameRes.body.token).username, 'alex')

        const rows = await sql`SELECT id, assigned_to FROM tsk_list ORDER BY id`
        const byId = Object.fromEntries(rows.map(r => [r.id, r.assigned_to]))
        assert.equal(byId[t1.body.id], 'alex')
        assert.equal(byId[t2.body.id], 'alice')
        assert.equal(byId[t3.body.id], 'alice, alex, alan')
        assert.equal(byId[t4.body.id], 'alex, alice')
    })

    it('updates tree_digest on every tracked field and contributor change and returns digest + user in get_all', async () => {
        const alice = await registerUser('alice', 'alice@test.com')
        await registerUser('bob', 'bob@test.com')

        const addRes = await invokeHandler(handler, {
            method: 'POST',
            url: '/api/add_tsk',
            headers: authHeaders(alice.token),
            body: { name: 'DigestTask' }
        })
        const taskId = addRes.body.id
        let lastDigest = addRes.body.digest
        assert.notEqual(addRes.body.prev_digest, addRes.body.digest)

        const getAllRes = await invokeHandler(handler, {
            method: 'GET',
            url: '/api/get_all',
            headers: authHeaders(alice.token)
        })
        assert.equal(getAllRes.status, 200)
        assert.equal(getAllRes.body.digest, lastDigest)
        assert.deepEqual(getAllRes.body.user, alice.user)
        assert.equal(getAllRes.body.data.length, 1)

        // update_expanded must NOT change tree digest
        const expRes = await invokeHandler(handler, {
            method: 'POST',
            url: '/api/update_expanded',
            headers: authHeaders(alice.token),
            body: { id: taskId, is_expanded: 0 }
        })
        assert.equal(expRes.status, 200)
        const afterExp = await invokeHandler(handler, {
            method: 'GET',
            url: '/api/tree_digest',
            headers: authHeaders(alice.token)
        })
        assert.equal(afterExp.body.digest, lastDigest)

        const updates = [
            ['start_date', '2026-01-10'],
            ['end_date', '2026-01-20'],
            ['assigned_to', 'alice'],
            ['links', 'https://example.com'],
            ['notes', 'important note'],
            ['priority', 'High'],
            ['description', 'details'],
            ['name', 'DigestTask2']
        ]
        for (const [field, value] of updates) {
            const res = await invokeHandler(handler, {
                method: 'POST',
                url: '/api/update_details',
                headers: authHeaders(alice.token),
                body: { id: taskId, field, value }
            })
            assert.equal(res.status, 200, `Failed updating ${field}`)
            assert.equal(res.body.prev_digest, lastDigest)
            assert.notEqual(res.body.digest, lastDigest, `Digest did not change for ${field}`)
            lastDigest = res.body.digest
        }

        // Invalid date rejected
        const badDate = await invokeHandler(handler, {
            method: 'POST',
            url: '/api/update_details',
            headers: authHeaders(alice.token),
            body: { id: taskId, field: 'end_date', value: '2026-02-31' }
        })
        assert.equal(badDate.status, 400)

        // Contributor share & remove both change digest
        const shareRes = await invokeHandler(handler, {
            method: 'POST',
            url: '/api/share_task',
            headers: authHeaders(alice.token),
            body: { task_id: taskId, username: 'bob' }
        })
        assert.equal(shareRes.status, 200)
        assert.equal(shareRes.body.prev_digest, lastDigest)
        assert.notEqual(shareRes.body.digest, lastDigest)
        lastDigest = shareRes.body.digest

        const getAllShared = await invokeHandler(handler, {
            method: 'GET',
            url: '/api/get_all',
            headers: authHeaders(alice.token)
        })
        assert.equal(getAllShared.body.data[0].contributors.length, 1)

        const bobRow = await sql`SELECT id FROM users WHERE username = 'bob'`
        const remRes = await invokeHandler(handler, {
            method: 'POST',
            url: '/api/rem_contr',
            headers: authHeaders(alice.token),
            body: { task_id: taskId, user_id: bobRow[0].id }
        })
        assert.equal(remRes.status, 200)
        assert.equal(remRes.body.prev_digest, lastDigest)
        assert.notEqual(remRes.body.digest, lastDigest)
    })

    it('rejects unverified GitHub and Google emails and sends GitHub OAuth credentials in POST body', async () => {
        const ghUnverified = createApiHandler({
            sql,
            jwtSecret: TEST_JWT_SECRET,
            rateLimitEnabled: false,
            exchangeGithubCode: async () => ({
                user: { login: 'octocat', avatar_url: 'https://avatars.githubusercontent.com/u/1' },
                emails: [{ email: 'unverified@example.com', primary: true, verified: false }]
            })
        })

        const unvRes = await invokeHandler(ghUnverified, {
            method: 'POST',
            url: '/api/login_github',
            body: { code: 'abc' }
        })
        assert.equal(unvRes.status, 400)
        assert.match(unvRes.body.error, /verified/i)

        // Default GitHub exchange sends credentials in POST body, never query string
        const origPost = axios.post
        const origGet = axios.get
        let capturedPost = null
        axios.post = async (url, data, config) => {
            capturedPost = { url, data, config }
            return { data: { access_token: 'gh-access-token' } }
        }
        axios.get = async (url) => {
            if (url.endsWith('/user')) {
                return { data: { login: 'octocat_user', avatar_url: 'https://avatars.githubusercontent.com/u/2' } }
            }
            return {
                data: [
                    { email: 'bad@example.com', primary: true, verified: false },
                    { email: 'good@example.com', primary: false, verified: true }
                ]
            }
        }
        try {
            const defaultGhHandler = createApiHandler({
                sql,
                jwtSecret: TEST_JWT_SECRET,
                githubClientId: 'cid-123',
                githubClientSecret: 'csec-456',
                rateLimitEnabled: false
            })
            const okRes = await invokeHandler(defaultGhHandler, {
                method: 'POST',
                url: '/api/login_github',
                body: { code: 'code-789' }
            })
            assert.equal(okRes.status, 200)
            assert.equal(okRes.body.user.email, 'good@example.com')
            assert.equal(capturedPost.url, 'https://github.com/login/oauth/access_token')
            assert.equal(capturedPost.url.includes('client_secret'), false)
            assert.deepEqual(capturedPost.data, {
                client_id: 'cid-123',
                client_secret: 'csec-456',
                code: 'code-789'
            })
        } finally {
            axios.post = origPost
            axios.get = origGet
        }

        const googleUnverified = createApiHandler({
            sql,
            jwtSecret: TEST_JWT_SECRET,
            rateLimitEnabled: false,
            verifyGoogleToken: async () => ({
                email: 'g@example.com',
                email_verified: false,
                name: 'G User'
            })
        })
        const gRes = await invokeHandler(googleUnverified, {
            method: 'POST',
            url: '/api/login_google',
            body: { token: 'fake-id-token' }
        })
        assert.equal(gRes.status, 400)
    })

    it('enforces PostgreSQL-backed rate limiting and returns 429 with Retry-After', async () => {
        const limitedHandler = createApiHandler({
            sql,
            jwtSecret: TEST_JWT_SECRET,
            rateLimitEnabled: true
        })

        for (let i = 1; i <= 10; i++) {
            const res = await invokeHandler(limitedHandler, {
                method: 'POST',
                url: '/api/login',
                headers: { 'x-forwarded-for': '203.0.113.42, 10.0.0.1' },
                body: { username: 'nobody', password: 'WrongPassword1!' }
            })
            assert.equal(res.status, 401, `Request ${i} should reach auth handler`)
        }

        const blocked = await invokeHandler(limitedHandler, {
            method: 'POST',
            url: '/api/login',
            headers: { 'x-forwarded-for': '203.0.113.42, 10.0.0.1' },
            body: { username: 'nobody', password: 'WrongPassword1!' }
        })
        assert.equal(blocked.status, 429)
        assert.ok(Number(blocked.headers['retry-after']) >= 1)
        assert.equal(blocked.body.error, 'Too many requests. Please try again later.')

        const otherIp = await invokeHandler(limitedHandler, {
            method: 'POST',
            url: '/api/login',
            headers: { 'x-forwarded-for': '198.51.100.7' },
            body: { username: 'nobody', password: 'WrongPassword1!' }
        })
        assert.equal(otherIp.status, 401)
    })

    it('uses 1-round-trip initDb fast path, records schema_meta v4, and creates composite indexes', async () => {
        const metaRows = await sql`SELECT id, version FROM schema_meta WHERE id = 1`
        assert.deepEqual(metaRows, [{ id: 1, version: CURRENT_SCHEMA_VERSION }])
        assert.equal(CURRENT_SCHEMA_VERSION, 4)

        const indexRows = await sql`
            SELECT indexname
            FROM pg_indexes
            WHERE schemaname = 'public'
              AND indexname IN ('idx_tsk_list_user_parent', 'idx_task_shares_user_task', 'idx_mcp_tokens_user_id')
            ORDER BY indexname
        `
        assert.deepEqual(
            indexRows.map(r => r.indexname),
            ['idx_mcp_tokens_user_id', 'idx_task_shares_user_task', 'idx_tsk_list_user_parent']
        )

        let queryCount = 0
        const countingSql = (strings, ...values) => {
            queryCount++
            return sql(strings, ...values)
        }
        await initDb(countingSql)
        assert.equal(queryCount, 1, 'Warm initDb fast path must run exactly 1 DB query')
    })

    it('maintains byte-for-byte digest parity between GET /get_all (JS) and GET /tree_digest (SQL)', async () => {
        const alice = await registerUser('alice', 'alice@test.com', 'Password1!', 'https://example.com/alice.png')
        const bob = await registerUser('bob', 'bob@test.com', 'Password1!', 'https://example.com/bob.png')
        const carol = await registerUser('carol', 'carol@test.com', 'Password1!', null)

        // Empty tree parity
        const emptyAll = await invokeHandler(handler, {
            method: 'GET',
            url: '/api/get_all',
            headers: authHeaders(alice.token)
        })
        const emptyDigest = await invokeHandler(handler, {
            method: 'GET',
            url: '/api/tree_digest',
            headers: authHeaders(alice.token)
        })
        assert.equal(emptyAll.status, 200)
        assert.equal(emptyAll.headers['cache-control'], 'no-store')
        assert.equal(emptyAll.body.digest, 'd41d8cd98f00b204e9800998ecf8427e')
        assert.equal(emptyAll.body.digest, emptyDigest.body.digest)
        assert.equal(computeDigestFromTasks([]), emptyDigest.body.digest)

        // Populated tree parity (root + child with all fields)
        const root = await invokeHandler(handler, {
            method: 'POST',
            url: '/api/add_tsk',
            headers: authHeaders(alice.token),
            body: { name: 'Root', assigned_to: 'alice' }
        })
        const child = await invokeHandler(handler, {
            method: 'POST',
            url: '/api/add_tsk',
            headers: authHeaders(alice.token),
            body: { name: 'Child', parent_id: root.body.id, assigned_to: 'bob, carol' }
        })
        await invokeHandler(handler, {
            method: 'POST',
            url: '/api/update_status',
            headers: authHeaders(alice.token),
            body: { id: child.body.id, is_done: true }
        })
        for (const [field, value] of [
            ['priority', 'High'],
            ['description', 'Detailed description'],
            ['start_date', '2026-02-01'],
            ['end_date', '2026-02-14'],
            ['links', 'https://example.com/spec'],
            ['notes', 'Line 1\nLine 2']
        ]) {
            const upd = await invokeHandler(handler, {
                method: 'POST',
                url: '/api/update_details',
                headers: authHeaders(alice.token),
                body: { id: root.body.id, field, value }
            })
            assert.equal(upd.status, 200)
        }

        const popAll = await invokeHandler(handler, {
            method: 'GET',
            url: '/api/get_all',
            headers: authHeaders(alice.token)
        })
        const popDigest = await invokeHandler(handler, {
            method: 'GET',
            url: '/api/tree_digest',
            headers: authHeaders(alice.token)
        })
        assert.equal(popAll.body.digest, popDigest.body.digest)

        // Multi-contributor shared tree parity (share with carol then bob to test ordering)
        const shareCarol = await invokeHandler(handler, {
            method: 'POST',
            url: '/api/share_task',
            headers: authHeaders(alice.token),
            body: { task_id: root.body.id, username: 'carol' }
        })
        assert.equal(shareCarol.status, 200)
        assert.deepEqual(shareCarol.body.contributor, {
            id: carol.user.id,
            username: 'carol',
            profile_pic: null
        })

        const shareBob = await invokeHandler(handler, {
            method: 'POST',
            url: '/api/share_task',
            headers: authHeaders(alice.token),
            body: { task_id: root.body.id, username: 'bob' }
        })
        assert.equal(shareBob.status, 200)
        assert.deepEqual(shareBob.body.contributor, {
            id: bob.user.id,
            username: 'bob',
            profile_pic: 'https://example.com/bob.png'
        })

        // Duplicate share still returns 400
        const dupShare = await invokeHandler(handler, {
            method: 'POST',
            url: '/api/share_task',
            headers: authHeaders(alice.token),
            body: { task_id: root.body.id, username: 'bob' }
        })
        assert.equal(dupShare.status, 400)
        assert.equal(dupShare.body.error, 'Already shared with user')

        // Verify parity for both owner and contributor views
        for (const token of [alice.token, bob.token]) {
            const allRes = await invokeHandler(handler, {
                method: 'GET',
                url: '/api/get_all',
                headers: authHeaders(token)
            })
            const digRes = await invokeHandler(handler, {
                method: 'GET',
                url: '/api/tree_digest',
                headers: authHeaders(token)
            })
            assert.equal(allRes.status, 200)
            assert.equal(allRes.body.digest, digRes.body.digest)
            const rootTask = allRes.body.data.find(t => t.id === root.body.id)
            assert.equal(rootTask.owner_name, 'alice')
            assert.deepEqual(
                rootTask.contributors.map(c => c.username),
                ['bob', 'carol']
            )
            assert.equal(rootTask.contributors[0].task_id, root.body.id)
        }
    })

    it('parallel pre-flight returns 429 on rate-limited requests even with missing, invalid, or revoked tokens', async () => {
        const limitedHandler = createApiHandler({
            sql,
            jwtSecret: TEST_JWT_SECRET,
            rateLimitEnabled: true
        })

        const alice = await registerUser('alice', 'alice@test.com')
        await invokeHandler(limitedHandler, {
            method: 'POST',
            url: '/api/logout',
            headers: authHeaders(alice.token)
        })

        await sql`
            INSERT INTO rate_limits (key, count, reset_at)
            VALUES ('gen:198.51.100.99', 300, NOW() + INTERVAL '5 minutes')
        `

        const cases = [
            { label: 'missing', headers: { 'x-forwarded-for': '198.51.100.99' } },
            {
                label: 'invalid',
                headers: {
                    'x-forwarded-for': '198.51.100.99',
                    authorization: 'Bearer not-a-valid-jwt'
                }
            },
            {
                label: 'revoked',
                headers: {
                    'x-forwarded-for': '198.51.100.99',
                    ...authHeaders(alice.token)
                }
            }
        ]

        for (const c of cases) {
            const res = await invokeHandler(limitedHandler, {
                method: 'GET',
                url: '/api/me',
                headers: c.headers
            })
            assert.equal(res.status, 429, `Expected 429 for ${c.label} token`)
            assert.ok(Number(res.headers['retry-after']) >= 1)
            assert.equal(res.headers['cache-control'], 'no-store')
        }
    })

    it('deletes entire subtree and task_shares atomically in a single CTE statement', async () => {
        const alice = await registerUser('alice', 'alice@test.com')
        const bob = await registerUser('bob', 'bob@test.com')
        const carol = await registerUser('carol', 'carol@test.com')

        const root = await invokeHandler(handler, {
            method: 'POST',
            url: '/api/add_tsk',
            headers: authHeaders(alice.token),
            body: { name: 'Root' }
        })
        const child = await invokeHandler(handler, {
            method: 'POST',
            url: '/api/add_tsk',
            headers: authHeaders(alice.token),
            body: { name: 'Child', parent_id: root.body.id }
        })
        const grand = await invokeHandler(handler, {
            method: 'POST',
            url: '/api/add_tsk',
            headers: authHeaders(alice.token),
            body: { name: 'Grandchild', parent_id: child.body.id }
        })
        const unrelated = await invokeHandler(handler, {
            method: 'POST',
            url: '/api/add_tsk',
            headers: authHeaders(alice.token),
            body: { name: 'KeepMe' }
        })

        await sql`INSERT INTO task_shares (task_id, user_id) VALUES (${root.body.id}, ${bob.user.id})`
        await sql`INSERT INTO task_shares (task_id, user_id) VALUES (${child.body.id}, ${carol.user.id})`
        await sql`INSERT INTO task_shares (task_id, user_id) VALUES (${grand.body.id}, ${bob.user.id})`
        await sql`INSERT INTO task_shares (task_id, user_id) VALUES (${unrelated.body.id}, ${bob.user.id})`

        let queryCount = 0
        const countingSql = (strings, ...values) => {
            queryCount++
            return sql(strings, ...values)
        }
        await deleteTaskSubtree(countingSql, root.body.id)
        assert.equal(queryCount, 1, 'deleteTaskSubtree must execute exactly 1 SQL statement')

        const remainingTasks = await sql`SELECT id FROM tsk_list`
        assert.deepEqual(remainingTasks.map(t => t.id), [unrelated.body.id])

        const remainingShares = await sql`SELECT task_id, user_id FROM task_shares`
        assert.deepEqual(remainingShares, [{ task_id: unrelated.body.id, user_id: bob.user.id }])
    })

    it('generates unique OAuth usernames in 1 lookup query including 10-char collisions and prunes expired revoked tokens on logout', async () => {
        await registerUser('abcdefghij', 'u1@test.com')
        await registerUser('abcdefghi1', 'u2@test.com')
        await registerUser('john_doe_a', 'u3@test.com')

        let selectUserCount = 0
        const countingSql = (strings, ...values) => {
            const text = strings.join('?')
            if (text.includes('SELECT username FROM users') && text.includes('LIKE')) {
                selectUserCount++
            }
            return sql(strings, ...values)
        }

        const oauthHandler = createApiHandler({
            sql: countingSql,
            jwtSecret: TEST_JWT_SECRET,
            rateLimitEnabled: false,
            verifyGoogleToken: async () => ({
                email: 'newuser@test.com',
                email_verified: true,
                name: 'abcdefghij_extra'
            })
        })

        const oauthRes = await invokeHandler(oauthHandler, {
            method: 'POST',
            url: '/api/login_google',
            body: { token: 'fake-token' }
        })
        assert.equal(oauthRes.status, 200)
        assert.equal(oauthRes.body.user.username, 'abcdefghi2')
        assert.equal(selectUserCount, 1)

        // Folded expired revoked_tokens cleanup on logout
        await sql`
            INSERT INTO revoked_tokens (jti, expires_at)
            VALUES ('expired-jti', NOW() - INTERVAL '1 hour')
        `
        const logoutRes = await invokeHandler(handler, {
            method: 'POST',
            url: '/api/logout',
            headers: authHeaders(oauthRes.body.token)
        })
        assert.equal(logoutRes.status, 200)

        const remainingRevoked = await sql`SELECT jti FROM revoked_tokens`
        assert.equal(remainingRevoked.length, 1)
        assert.notEqual(remainingRevoked[0].jti, 'expired-jti')
    })
})
