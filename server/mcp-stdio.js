#!/usr/bin/env node
const readline = require('readline')

const apiKey = (process.env.TASKY_API_KEY || '').trim()
if (!apiKey) {
    process.stderr.write('Error: TASKY_API_KEY environment variable is required.\n')
    process.exit(1)
}

function normalizeEndpoint(rawUrl) {
    const trimmed = (rawUrl || 'https://tasky.bgtulk.dev/api/mcp').trim().replace(/\/+$/, '')
    if (trimmed.endsWith('/mcp')) return trimmed
    if (trimmed.endsWith('/api')) return `${trimmed}/mcp`
    return `${trimmed}/api/mcp`
}

const endpoint = normalizeEndpoint(process.env.TASKY_URL)

function writeResponse(obj) {
    process.stdout.write(`${JSON.stringify(obj)}\n`)
}

function makeRpcError(id, code, message) {
    return {
        jsonrpc: '2.0',
        id: id === undefined ? null : id,
        error: { code, message }
    }
}

let pending = 0
let inputClosed = false

function maybeExit() {
    if (inputClosed && pending === 0) {
        process.exit(0)
    }
}

async function forwardLine(line) {
    const trimmed = line.trim()
    if (!trimmed) return

    let parsed
    try {
        parsed = JSON.parse(trimmed)
    } catch {
        writeResponse(makeRpcError(null, -32700, 'Parse error: invalid JSON'))
        return
    }

    const hasId = parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? Object.prototype.hasOwnProperty.call(parsed, 'id') && parsed.id !== undefined
        : Array.isArray(parsed)
    const fallbackId = !Array.isArray(parsed) && hasId ? parsed.id : null

    pending++
    try {
        const res = await fetch(endpoint, {
            method: 'POST',
            headers: {
                'Authorization': `Bearer ${apiKey}`,
                'Content-Type': 'application/json',
                'Accept': 'application/json'
            },
            body: JSON.stringify(parsed)
        })

        if (res.status === 202) {
            return
        }

        const text = await res.text()
        if (!text.trim()) {
            if (!res.ok && hasId) {
                writeResponse(makeRpcError(fallbackId, -32000, `Tasky MCP HTTP ${res.status}`))
            }
            return
        }

        try {
            const json = JSON.parse(text)
            writeResponse(json)
        } catch {
            process.stderr.write(`Tasky MCP returned non-JSON (${res.status}): ${text.slice(0, 300)}\n`)
            if (hasId) {
                writeResponse(makeRpcError(fallbackId, -32603, `Unexpected non-JSON response (HTTP ${res.status})`))
            }
        }
    } catch (err) {
        process.stderr.write(`Tasky MCP request failed: ${err && err.message ? err.message : String(err)}\n`)
        if (hasId) {
            writeResponse(makeRpcError(fallbackId, -32000, `Failed to reach Tasky MCP endpoint: ${err?.message || 'network error'}`))
        }
    } finally {
        pending--
        maybeExit()
    }
}

const rl = readline.createInterface({
    input: process.stdin,
    terminal: false
})

rl.on('line', (line) => {
    void forwardLine(line)
})

rl.on('close', () => {
    inputClosed = true
    maybeExit()
})
