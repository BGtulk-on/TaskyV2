import { useState, useEffect, useRef, useCallback, useMemo } from 'react'
import axios from 'axios'
import './McpModal.css'

let cachedKeysState = { userId: null, keys: null }

const CLIENT_TABS = [
  { id: 'all', label: 'All Agents' },
  { id: 'claude', label: 'Claude Code' },
  { id: 'cursor', label: 'Cursor' },
  { id: 'vscode', label: 'VS Code' },
  { id: 'other', label: 'Other / CLI' }
]

const CAPABILITY_GROUPS = [
  {
    title: 'Workspace & Search',
    items: ['get_workspace', 'search_tasks', 'get_task', 'get_digest']
  },
  {
    title: 'Tree Creation & Batch Updates',
    items: ['create_task (nested children)', 'update_task', 'batch_update_tasks']
  },
  {
    title: 'Move & Complete',
    items: ['move_task', 'delete_task', 'cascade_done']
  },
  {
    title: 'Comments Timeline',
    items: ['list_comments', 'add_comment', 'update_comment', 'delete_comment']
  },
  {
    title: 'Team Sharing',
    items: ['share_task', 'unshare_task']
  },
  {
    title: 'Resources & Prompts',
    items: [
      'workspace, open, due, mine',
      'task/{id}, task/{id}/comments',
      'daily_briefing, plan_project',
      'work_on_task, triage_workspace'
    ]
  }
]

function makeErrorId(prefix) {
  const rand = Math.random().toString(36).slice(2, 6).toUpperCase()
  return `${prefix}-${rand}`
}

function pluralizeKeys(count) {
  if (count === 0) return '0 keys'
  if (count === 1) return '1 key'
  return `${count} keys`
}

function formatRelativeTime(iso, nowMs) {
  if (!iso) return 'Never used'
  const date = new Date(iso)
  const time = date.getTime()
  if (Number.isNaN(time)) return 'Unknown'

  const diffSec = Math.floor((nowMs - time) / 1000)
  if (diffSec < 45) return 'Just now'
  const diffMin = Math.floor(diffSec / 60)
  if (diffMin < 60) return `${diffMin}m ago`
  const diffHr = Math.floor(diffMin / 60)
  if (diffHr < 24) return `${diffHr}h ago`
  const diffDays = Math.floor(diffHr / 24)
  if (diffDays < 30) return `${diffDays}d ago`

  const nowYear = new Date(nowMs).getFullYear()
  const opts = date.getFullYear() === nowYear
    ? { month: 'short', day: 'numeric' }
    : { month: 'short', day: 'numeric', year: 'numeric' }
  return date.toLocaleDateString(undefined, opts)
}

function AlertIcon() {
  return (
    <svg
      className="mcp-error-icon"
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <circle cx="12" cy="12" r="10" />
      <line x1="12" y1="8" x2="12" y2="12" />
      <line x1="12" y1="16" x2="12.01" y2="16" />
    </svg>
  )
}

function CopyIcon() {
  return (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="9" y="9" width="13" height="13" rx="2" ry="2" />
      <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
    </svg>
  )
}

function CheckIcon() {
  return (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <polyline points="20 6 9 17 4 12" />
    </svg>
  )
}

function buildSnippets(endpointUrl, keyValue) {
  const cursorJson = JSON.stringify({
    mcpServers: {
      tasky: {
        url: endpointUrl,
        headers: {
          Authorization: `Bearer ${keyValue}`
        }
      }
    }
  }, null, 2)

  const vscodeJson = JSON.stringify({
    servers: {
      tasky: {
        type: 'http',
        url: endpointUrl,
        headers: {
          Authorization: `Bearer ${keyValue}`
        }
      }
    }
  }, null, 2)

  const mcpRemoteJson = JSON.stringify({
    mcpServers: {
      tasky: {
        command: 'npx',
        args: [
          '-y',
          'mcp-remote',
          endpointUrl,
          '--header',
          `Authorization: Bearer ${keyValue}`
        ]
      }
    }
  }, null, 2)

  return {
    all: {
      label: 'Paste into any AI agent chat (Claude, Cursor, Codex, T3 Code, etc.)',
      wrap: true,
      code: [
        'Connect to my Tasky MCP server so you can view and manage my tasks.',
        '',
        `- Server name: tasky`,
        `- Transport: Streamable HTTP`,
        `- URL: ${endpointUrl}`,
        `- Header: Authorization: Bearer ${keyValue}`,
        '',
        'Add this MCP server to your config (or send requests with the header above), then call get_workspace to verify the connection.'
      ].join('\n')
    },
    claude: {
      label: 'Run in your terminal',
      code: `claude mcp add --transport http tasky ${endpointUrl} --header "Authorization: Bearer ${keyValue}"`
    },
    cursor: {
      label: 'Add to .cursor/mcp.json',
      code: cursorJson
    },
    vscode: {
      label: 'Add to .vscode/mcp.json',
      code: vscodeJson
    },
    other: {
      label: 'Codex CLI & stdio-only clients (Claude Desktop, etc.)',
      code: `# Codex CLI\ncodex mcp add tasky --url ${endpointUrl} --bearer-token-env-var TASKY_API_KEY\n\n# stdio-only clients (e.g. Claude Desktop)\n${mcpRemoteJson}`
    }
  }
}

function McpModal({ userId, onClose }) {
  const initialCached = userId != null && cachedKeysState.userId === userId && Array.isArray(cachedKeysState.keys)
    ? cachedKeysState.keys
    : null

  const [keys, setKeys] = useState(initialCached)
  const [isInitialLoading, setIsInitialLoading] = useState(initialCached === null)
  const [isRefreshing, setIsRefreshing] = useState(initialCached !== null)
  const [loadError, setLoadError] = useState(null)
  const [refreshError, setRefreshError] = useState('')

  const [keyName, setKeyName] = useState('')
  const [keyScope, setKeyScope] = useState('read,write')
  const [createError, setCreateError] = useState('')
  const [isCreating, setIsCreating] = useState(false)
  const [revealedToken, setRevealedToken] = useState(null)

  const [activeClient, setActiveClient] = useState('all')
  const [copiedId, setCopiedId] = useState('')
  const [confirmRevokeId, setConfirmRevokeId] = useState(null)
  const [revokingId, setRevokingId] = useState(null)
  const [revokeError, setRevokeError] = useState(null)
  const [isClosing, setIsClosing] = useState(false)
  const [nowTick, setNowTick] = useState(() => Date.now())

  const mountedRef = useRef(true)
  const fetchSeqRef = useRef(0)
  const closeTimerRef = useRef(null)
  const copyTimerRef = useRef(null)
  const tabRefs = useRef({})
  const indicatorRef = useRef(null)

  const endpointUrl = useMemo(() => (
    typeof window !== 'undefined'
      ? `${window.location.origin}/api/mcp`
      : 'https://tasky.bgtulk.dev/api/mcp'
  ), [])

  const snippetToken = revealedToken?.token || '<YOUR_TASKY_MCP_KEY>'
  const snippets = useMemo(
    () => buildSnippets(endpointUrl, snippetToken),
    [endpointUrl, snippetToken]
  )

  const handleClose = useCallback(() => {
    if (isClosing) return
    setIsClosing(true)
    if (closeTimerRef.current) clearTimeout(closeTimerRef.current)
    closeTimerRef.current = setTimeout(() => {
      closeTimerRef.current = null
      onClose()
    }, 300)
  }, [isClosing, onClose])

  useEffect(() => {
    mountedRef.current = true
    const seq = ++fetchSeqRef.current
    const hasCached = userId != null && cachedKeysState.userId === userId && Array.isArray(cachedKeysState.keys)

    axios.get('/api/mcp_tokens')
      .then((res) => {
        if (!mountedRef.current || seq !== fetchSeqRef.current) return
        const nextKeys = Array.isArray(res.data?.data) ? res.data.data : []
        cachedKeysState = { userId, keys: nextKeys }
        setKeys(nextKeys)
        setLoadError(null)
        setRefreshError('')
        setIsInitialLoading(false)
        setIsRefreshing(false)
      })
      .catch((err) => {
        if (!mountedRef.current || seq !== fetchSeqRef.current) return
        const msg = err?.response?.data?.error || 'Could not load your MCP keys right now.'
        if (hasCached) {
          setRefreshError(msg)
        } else {
          setLoadError({
            message: msg,
            id: makeErrorId('MCP')
          })
        }
        setIsInitialLoading(false)
        setIsRefreshing(false)
      })

    return () => {
      mountedRef.current = false
      if (closeTimerRef.current) clearTimeout(closeTimerRef.current)
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current)
    }
  }, [userId])

  useEffect(() => {
    const timer = setInterval(() => {
      setNowTick(Date.now())
    }, 60000)
    return () => clearInterval(timer)
  }, [])

  useEffect(() => {
    const prevBodyOverflow = document.body.style.overflow
    const prevHtmlOverflow = document.documentElement.style.overflow
    const prevBodyOverscroll = document.body.style.overscrollBehavior
    const prevHtmlOverscroll = document.documentElement.style.overscrollBehavior

    document.body.style.overflow = 'hidden'
    document.documentElement.style.overflow = 'hidden'
    document.body.style.overscrollBehavior = 'none'
    document.documentElement.style.overscrollBehavior = 'none'

    return () => {
      document.body.style.overflow = prevBodyOverflow
      document.documentElement.style.overflow = prevHtmlOverflow
      document.body.style.overscrollBehavior = prevBodyOverscroll
      document.body.style.overscrollBehavior = prevHtmlOverscroll
    }
  }, [])

  useEffect(() => {
    const onKeyDown = (e) => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        handleClose()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [handleClose])

  useEffect(() => {
    const updateIndicator = () => {
      const btn = tabRefs.current[activeClient]
      const ind = indicatorRef.current
      if (!btn || !ind) return
      ind.style.width = `${btn.clientWidth}px`
      ind.style.transform = `translateX(${btn.offsetLeft}px)`
    }
    updateIndicator()
    window.addEventListener('resize', updateIndicator)
    return () => window.removeEventListener('resize', updateIndicator)
  }, [activeClient])

  const handleCopy = useCallback((id, text) => {
    if (!text || typeof navigator === 'undefined' || !navigator.clipboard) return
    navigator.clipboard.writeText(text)
      .then(() => {
        if (!mountedRef.current) return
        setCopiedId(id)
        if (copyTimerRef.current) clearTimeout(copyTimerRef.current)
        copyTimerRef.current = setTimeout(() => {
          copyTimerRef.current = null
          if (mountedRef.current) setCopiedId('')
        }, 1800)
      })
      .catch(() => {})
  }, [])

  const handleRefresh = useCallback(() => {
    if (isRefreshing) return
    const seq = ++fetchSeqRef.current
    setIsRefreshing(true)
    setRefreshError('')
    setLoadError(null)

    axios.get('/api/mcp_tokens')
      .then((res) => {
        if (!mountedRef.current || seq !== fetchSeqRef.current) return
        const nextKeys = Array.isArray(res.data?.data) ? res.data.data : []
        cachedKeysState = { userId, keys: nextKeys }
        setKeys(nextKeys)
        setIsInitialLoading(false)
        setIsRefreshing(false)
      })
      .catch((err) => {
        if (!mountedRef.current || seq !== fetchSeqRef.current) return
        const msg = err?.response?.data?.error || 'Could not refresh MCP keys.'
        if (keys === null) {
          setLoadError({ message: msg, id: makeErrorId('MCP') })
          setIsInitialLoading(false)
        } else {
          setRefreshError(msg)
        }
        setIsRefreshing(false)
      })
  }, [isRefreshing, keys, userId])

  const handleCreate = useCallback((e) => {
    e.preventDefault()
    if (isCreating) return

    const trimmed = keyName.trim()
    if (!trimmed) {
      setCreateError('Give this key a short name so you recognize it later.')
      return
    }
    if (trimmed.length > 50) {
      setCreateError('Key name must be 50 characters or fewer.')
      return
    }

    setCreateError('')
    setIsCreating(true)

    axios.post('/api/mcp_tokens', {
      name: trimmed,
      scopes: keyScope
    })
      .then((res) => {
        if (!mountedRef.current) return
        const newKey = res.data?.key
        const rawToken = res.data?.token
        if (newKey) {
          setKeys((prev) => {
            const nextKeys = Array.isArray(prev) ? [newKey, ...prev] : [newKey]
            cachedKeysState = { userId, keys: nextKeys }
            return nextKeys
          })
        }
        if (rawToken) {
          setRevealedToken({
            token: rawToken,
            name: newKey?.name || trimmed
          })
        }
        setKeyName('')
        setLoadError(null)
        setIsInitialLoading(false)
        setIsCreating(false)
      })
      .catch((err) => {
        if (!mountedRef.current) return
        setCreateError(err?.response?.data?.error || 'Could not create MCP key. Please try again.')
        setIsCreating(false)
      })
  }, [isCreating, keyName, keyScope, userId])

  const handleRevoke = useCallback((id) => {
    if (revokingId !== null) return
    setRevokingId(id)
    setRevokeError(null)

    axios.post('/api/mcp_tokens/revoke', { id })
      .then(() => {
        if (!mountedRef.current) return
        setKeys((prev) => {
          const nextKeys = Array.isArray(prev) ? prev.filter((k) => Number(k.id) !== Number(id)) : prev
          if (Array.isArray(nextKeys)) {
            cachedKeysState = { userId, keys: nextKeys }
          }
          return nextKeys
        })
        setConfirmRevokeId(null)
        setRevokingId(null)
      })
      .catch((err) => {
        if (!mountedRef.current) return
        setRevokeError({
          id,
          message: err?.response?.data?.error || 'Could not revoke this key. Please try again.',
          errorId: makeErrorId('REV')
        })
        setConfirmRevokeId(null)
        setRevokingId(null)
      })
  }, [revokingId, userId])

  const activeSnippet = snippets[activeClient]
  const countLabel = keys === null ? '…' : pluralizeKeys(keys.length)

  return (
    <div
      className={`modal-overlay mcp-modal-overlay ${isClosing ? 'closing' : ''}`}
      onClick={(e) => {
        e.stopPropagation()
        handleClose()
      }}
    >
      <div
        className={`mcp-modal ${isClosing ? 'closing' : ''}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby="mcp-modal-title"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mcp-header">
          <div className="mcp-header-left">
            <h2 id="mcp-modal-title" className="mcp-title">AI Agents (MCP)</h2>
            <span className="mcp-badge">Streamable HTTP</span>
          </div>
          <button
            type="button"
            className="mcp-close-btn"
            onClick={handleClose}
            aria-label="Close MCP connection settings"
          >
            ✕
          </button>
        </div>

        <div className="mcp-body">
          {/* Endpoint Bar */}
          <section className="mcp-section" aria-label="MCP Endpoint">
            <div className="mcp-section-head">
              <span className="mcp-label">MCP Endpoint</span>
            </div>
            <div className="mcp-endpoint-row">
              <code className="mcp-endpoint-url">{endpointUrl}</code>
              <button
                type="button"
                className="mcp-btn mcp-btn--sm"
                onClick={() => handleCopy('endpoint', endpointUrl)}
              >
                {copiedId === 'endpoint' ? <CheckIcon /> : <CopyIcon />}
                <span>{copiedId === 'endpoint' ? 'Copied' : 'Copy'}</span>
              </button>
            </div>
          </section>

          {/* Create API Key Form */}
          <section className="mcp-section" aria-label="Create MCP API key">
            <div className="mcp-section-head">
              <span className="mcp-label">Create API key</span>
            </div>
            <form className="mcp-create-card" onSubmit={handleCreate}>
              <div className="mcp-create-row">
                <input
                  type="text"
                  className="mcp-input"
                  value={keyName}
                  maxLength={50}
                  disabled={isCreating}
                  placeholder="e.g. Claude Code, Cursor, Codex"
                  aria-label="API key name"
                  onChange={(e) => {
                    setKeyName(e.target.value)
                    if (createError) setCreateError('')
                  }}
                />
                <div className="mcp-scope-toggle" role="radiogroup" aria-label="Key permissions">
                  <button
                    type="button"
                    role="radio"
                    aria-checked={keyScope === 'read,write'}
                    className={`mcp-scope-option ${keyScope === 'read,write' ? 'active' : ''}`}
                    onClick={() => setKeyScope('read,write')}
                    disabled={isCreating}
                  >
                    Full access
                  </button>
                  <button
                    type="button"
                    role="radio"
                    aria-checked={keyScope === 'read'}
                    className={`mcp-scope-option ${keyScope === 'read' ? 'active' : ''}`}
                    onClick={() => setKeyScope('read')}
                    disabled={isCreating}
                  >
                    Read-only
                  </button>
                </div>
                <button
                  type="submit"
                  className="mcp-btn mcp-btn--primary mcp-create-submit"
                  disabled={isCreating}
                  aria-busy={isCreating}
                >
                  {isCreating && <span className="mcp-spinner" aria-hidden="true" />}
                  <span>{isCreating ? 'Creating' : 'Create key'}</span>
                </button>
              </div>
              <p className="mcp-scope-hint">
                {keyScope === 'read,write'
                  ? 'Agents can read, create, update, move, comment, share, and delete tasks.'
                  : 'Agents can only inspect your workspace, search tasks, read details, and read comments.'}
              </p>
              {createError && (
                <div className="mcp-error-box" role="alert">
                  <AlertIcon />
                  <span className="mcp-error-text">{createError}</span>
                </div>
              )}
            </form>
          </section>

          {/* One-Time Key Reveal */}
          {revealedToken && (
            <section className="mcp-reveal-card" aria-live="polite" aria-label="New MCP API key">
              <div className="mcp-reveal-head">
                <div className="mcp-reveal-title-wrap">
                  <span className="mcp-reveal-title">Key created: {revealedToken.name}</span>
                  <span className="mcp-reveal-note">Copy this key now — it won&apos;t be shown again.</span>
                </div>
                <button
                  type="button"
                  className="mcp-btn mcp-btn--sm"
                  onClick={() => setRevealedToken(null)}
                >
                  Dismiss
                </button>
              </div>
              <div className="mcp-endpoint-row">
                <code className="mcp-reveal-token">{revealedToken.token}</code>
                <button
                  type="button"
                  className="mcp-btn mcp-btn--primary mcp-btn--sm"
                  onClick={() => handleCopy('revealed-token', revealedToken.token)}
                >
                  {copiedId === 'revealed-token' ? <CheckIcon /> : <CopyIcon />}
                  <span>{copiedId === 'revealed-token' ? 'Copied' : 'Copy key'}</span>
                </button>
              </div>
            </section>
          )}

          {/* Quick Connect Snippets */}
          <section className="mcp-section" aria-label="Quick connect snippets">
            <div className="mcp-section-head">
              <span className="mcp-label">Quick connect</span>
              {revealedToken && (
                <span className="mcp-badge mcp-badge--accent">Includes your new key</span>
              )}
            </div>

            <div className="mcp-snippet-card">
              <div className="mcp-client-tabs" role="tablist" aria-label="MCP client configuration">
                <span ref={indicatorRef} className="mcp-tab-indicator" aria-hidden="true" />
                {CLIENT_TABS.map((tab) => {
                  const isActive = activeClient === tab.id
                  return (
                    <button
                      key={tab.id}
                      ref={(el) => { tabRefs.current[tab.id] = el }}
                      type="button"
                      role="tab"
                      aria-selected={isActive}
                      className={`mcp-client-tab ${isActive ? 'active' : ''}`}
                      onClick={() => setActiveClient(tab.id)}
                    >
                      {tab.label}
                    </button>
                  )
                })}
              </div>

              <div className="mcp-snippet-body">
                <div className="mcp-snippet-meta">
                  <span className="mcp-snippet-caption">{activeSnippet.label}</span>
                  <button
                    type="button"
                    className="mcp-btn mcp-btn--sm"
                    onClick={() => handleCopy(`snippet-${activeClient}`, activeSnippet.code)}
                  >
                    {copiedId === `snippet-${activeClient}` ? <CheckIcon /> : <CopyIcon />}
                    <span>{copiedId === `snippet-${activeClient}` ? 'Copied' : 'Copy'}</span>
                  </button>
                </div>
                <pre className={`mcp-code${activeSnippet.wrap ? ' mcp-code--wrap' : ''}`}><code>{activeSnippet.code}</code></pre>
              </div>
            </div>
          </section>

          {/* Active Keys List */}
          <section className="mcp-section" aria-label="Active MCP keys">
            <div className="mcp-section-head">
              <div className="mcp-section-title-group">
                <span className="mcp-label">Active keys</span>
                <span className="mcp-count-pill">{countLabel}</span>
              </div>
              <button
                type="button"
                className="mcp-icon-btn"
                onClick={handleRefresh}
                disabled={isRefreshing || isInitialLoading}
                aria-label="Refresh MCP keys"
                title="Refresh MCP keys"
              >
                <svg
                  className={isRefreshing ? 'mcp-spin' : ''}
                  width="14"
                  height="14"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <polyline points="23 4 23 10 17 10" />
                  <polyline points="1 20 1 14 7 14" />
                  <path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15" />
                </svg>
              </button>
            </div>

            {refreshError && (
              <div className="mcp-error-box" role="alert">
                <AlertIcon />
                <span className="mcp-error-text">{refreshError}</span>
                <button type="button" className="mcp-btn mcp-btn--sm" onClick={handleRefresh}>
                  Try again
                </button>
              </div>
            )}

            <div className={`mcp-keys-list ${isRefreshing ? 'mcp-keys-list--refreshing' : ''}`}>
              {isInitialLoading && keys === null && (
                <>
                  <div className="mcp-key-skeleton" aria-label="Loading keys">
                    <div className="mcp-skeleton-bar mcp-skeleton-name" />
                    <div className="mcp-skeleton-bar mcp-skeleton-meta" />
                  </div>
                  <div className="mcp-key-skeleton" aria-hidden="true">
                    <div className="mcp-skeleton-bar mcp-skeleton-name mcp-skeleton-name--short" />
                    <div className="mcp-skeleton-bar mcp-skeleton-meta" />
                  </div>
                </>
              )}

              {loadError && keys === null && (
                <div className="mcp-error-box" role="alert">
                  <AlertIcon />
                  <div className="mcp-error-text">
                    <div>{loadError.message}</div>
                    <div className="mcp-error-id">Error ID: {loadError.id}</div>
                  </div>
                  <button
                    type="button"
                    className="mcp-btn mcp-btn--sm"
                    onClick={() => handleCopy('load-err', loadError.id)}
                  >
                    {copiedId === 'load-err' ? 'Copied' : 'Copy ID'}
                  </button>
                  <button type="button" className="mcp-btn mcp-btn--sm" onClick={handleRefresh}>
                    Try again
                  </button>
                </div>
              )}

              {keys !== null && keys.length === 0 && (
                <div className="mcp-empty-card">
                  <span className="mcp-empty-title">No MCP keys yet</span>
                  <span className="mcp-empty-desc">
                    Create a key above to connect Claude Code, Cursor, VS Code, or any MCP client.
                  </span>
                </div>
              )}

              {keys !== null && keys.map((key) => {
                const isReadOnly = key.scopes === 'read'
                const isConfirming = confirmRevokeId === key.id
                const isRevoking = revokingId === key.id
                const rowError = revokeError?.id === key.id ? revokeError : null

                return (
                  <div key={key.id} className="mcp-key-row">
                    <div className="mcp-key-main">
                      <div className="mcp-key-top">
                        <span className="mcp-key-name" title={key.name}>{key.name}</span>
                        <code className="mcp-key-prefix">{key.token_prefix}…</code>
                        <span className={`mcp-scope-pill ${isReadOnly ? 'mcp-scope-pill--read' : 'mcp-scope-pill--full'}`}>
                          {isReadOnly ? 'Read-only' : 'Full access'}
                        </span>
                      </div>
                      <div className="mcp-key-meta">
                        <span>Created {formatRelativeTime(key.created_at, nowTick)}</span>
                        <span aria-hidden="true">·</span>
                        <span>
                          {key.last_used_at
                            ? `Last used ${formatRelativeTime(key.last_used_at, nowTick)}`
                            : 'Never used'}
                        </span>
                      </div>
                    </div>

                    <div className="mcp-key-actions">
                      {isConfirming ? (
                        <div className="mcp-confirm-group">
                          <span className="mcp-confirm-label">Revoke?</span>
                          <button
                            type="button"
                            className="mcp-btn mcp-btn--danger mcp-btn--sm"
                            onClick={() => handleRevoke(key.id)}
                            disabled={isRevoking}
                          >
                            {isRevoking ? 'Revoking…' : 'Confirm'}
                          </button>
                          <button
                            type="button"
                            className="mcp-btn mcp-btn--sm"
                            onClick={() => setConfirmRevokeId(null)}
                            disabled={isRevoking}
                          >
                            Cancel
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          className="mcp-btn mcp-btn--sm mcp-btn--ghost-danger"
                          onClick={() => {
                            setRevokeError(null)
                            setConfirmRevokeId(key.id)
                          }}
                        >
                          Revoke
                        </button>
                      )}
                    </div>

                    {rowError && (
                      <div className="mcp-error-box mcp-key-error" role="alert">
                        <AlertIcon />
                        <div className="mcp-error-text">
                          <div>{rowError.message}</div>
                          <div className="mcp-error-id">Error ID: {rowError.errorId}</div>
                        </div>
                        <button
                          type="button"
                          className="mcp-btn mcp-btn--sm"
                          onClick={() => handleRevoke(key.id)}
                        >
                          Retry
                        </button>
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
          </section>

          {/* Capabilities Summary */}
          <details className="mcp-capabilities">
            <summary className="mcp-capabilities-summary">
              <span>15 tools · 6 resources · 4 prompts</span>
              <svg className="mcp-chevron" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <polyline points="6 9 12 15 18 9" />
              </svg>
            </summary>
            <div className="mcp-capabilities-grid">
              {CAPABILITY_GROUPS.map((group) => (
                <div key={group.title} className="mcp-cap-group">
                  <span className="mcp-cap-title">{group.title}</span>
                  <div className="mcp-cap-list">
                    {group.items.map((item) => (
                      <code key={item} className="mcp-cap-chip">{item}</code>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          </details>
        </div>
      </div>
    </div>
  )
}

export default McpModal
