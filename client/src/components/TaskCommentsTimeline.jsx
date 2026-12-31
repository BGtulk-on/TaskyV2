import { useState, useEffect, useRef, useCallback, lazy, Suspense } from 'react'
import './TaskCommentsTimeline.css'

const ReactMarkdown = lazy(() => import('react-markdown'))

const MAX_COMMENT_LENGTH = 4000
const WARN_CHAR_THRESHOLD = 3500

const MARKDOWN_COMPONENTS = {
  a: ({ href, children, ...props }) => (
    <a
      {...props}
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      onClick={(e) => e.stopPropagation()}
    >
      {children}
    </a>
  )
}

function makeErrorId(prefix) {
  const rand = Math.random().toString(36).slice(2, 6).toUpperCase()
  return `${prefix}-${rand}`
}

function pluralizeComments(count, hasMore) {
  if (hasMore) return `${count}+ comments`
  if (count === 0) return '0 comments'
  if (count === 1) return '1 comment'
  return `${count} comments`
}

function formatFullTime(iso) {
  if (!iso) return ''
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  return date.toLocaleString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit'
  })
}

function formatRelativeTime(iso, nowMs) {
  if (!iso) return 'unknown time'
  const date = new Date(iso)
  const time = date.getTime()
  if (Number.isNaN(time)) return 'unknown time'

  const diffSec = Math.floor((nowMs - time) / 1000)
  if (diffSec < 45) return 'just now'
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

function mergeSortedComments(existing, incoming) {
  const byId = new Map()
  for (const item of existing) {
    if (item && item.id != null) byId.set(item.id, item)
  }
  for (const item of incoming) {
    if (item && item.id != null) byId.set(item.id, item)
  }
  return Array.from(byId.values()).sort((a, b) => Number(a.id) - Number(b.id))
}

function getInitials(name) {
  if (!name || typeof name !== 'string') return '?'
  return name.trim().slice(0, 1).toUpperCase() || '?'
}

function Avatar({ author, isOwner, inline = false }) {
  const name = author?.username || 'Unknown'
  const className = inline
    ? `pr-tl-inline-avatar${isOwner ? ' pr-tl-inline-avatar--owner' : ''}`
    : `pr-tl-avatar${isOwner ? ' pr-tl-avatar--owner' : ''}`

  if (author?.profile_pic) {
    return (
      <img
        src={author.profile_pic}
        alt=""
        width={inline ? 20 : 28}
        height={inline ? 20 : 28}
        loading="lazy"
        decoding="async"
        className={className}
      />
    )
  }
  return (
    <span className={className} aria-hidden="true">
      {getInitials(name)}
    </span>
  )
}

function AlertIcon() {
  return (
    <svg
      className="pr-tl-error-icon"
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

function TaskCommentsTimeline({
  taskId,
  taskOwnerId,
  taskOwnerName,
  isTaskDone,
  allContributors,
  currentUser,
  commentApi
}) {
  const [comments, setComments] = useState(null)
  const [authors, setAuthors] = useState({})
  const [hasMore, setHasMore] = useState(false)
  const [isInitialLoading, setIsInitialLoading] = useState(true)
  const [isRefreshing, setIsRefreshing] = useState(false)
  const [isLoadingMore, setIsLoadingMore] = useState(false)
  const [loadError, setLoadError] = useState(null)
  const [refreshError, setRefreshError] = useState('')

  const [draft, setDraft] = useState('')
  const [composerTab, setComposerTab] = useState('write')
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [submitError, setSubmitError] = useState('')

  const [editingId, setEditingId] = useState(null)
  const [editDraft, setEditDraft] = useState('')
  const [editTab, setEditTab] = useState('write')
  const [isSavingEdit, setIsSavingEdit] = useState(false)
  const [editError, setEditError] = useState('')

  const [confirmDeleteId, setConfirmDeleteId] = useState(null)
  const [deletingId, setDeletingId] = useState(null)
  const [deleteError, setDeleteError] = useState(null)

  const [copiedErrorId, setCopiedErrorId] = useState('')
  const [nowTick, setNowTick] = useState(() => Date.now())

  const mountedRef = useRef(true)
  const fetchSeqRef = useRef(0)
  const composerInputRef = useRef(null)

  useEffect(() => {
    mountedRef.current = true
    const seq = ++fetchSeqRef.current
    if (!commentApi) return () => { mountedRef.current = false }

    commentApi.list(taskId)
      .then((page) => {
        if (!mountedRef.current || seq !== fetchSeqRef.current) return
        setComments(Array.isArray(page?.data) ? page.data : [])
        setAuthors((prev) => ({ ...prev, ...(page?.authors || {}) }))
        setHasMore(Boolean(page?.has_more))
        setLoadError(null)
        setIsInitialLoading(false)
      })
      .catch((err) => {
        if (!mountedRef.current || seq !== fetchSeqRef.current) return
        setLoadError({
          message: err?.response?.data?.error || err?.message || 'Could not load comments for this task.',
          id: makeErrorId('CMT')
        })
        setIsInitialLoading(false)
      })

    return () => {
      mountedRef.current = false
    }
  }, [taskId, commentApi])

  useEffect(() => {
    const timer = setInterval(() => {
      setNowTick(Date.now())
    }, 60000)
    return () => clearInterval(timer)
  }, [])

  const resolveAuthor = useCallback((userId) => {
    const key = String(userId)
    if (authors && authors[key]) return authors[key]
    if (authors && authors[userId]) return authors[userId]

    if (currentUser && Number(currentUser.id) === Number(userId)) {
      return { username: currentUser.username, profile_pic: currentUser.profile_pic || null }
    }
    if (Array.isArray(allContributors)) {
      const match = allContributors.find((c) => c && Number(c.id) === Number(userId))
      if (match) return { username: match.username, profile_pic: match.profile_pic || null }
    }
    if (taskOwnerId != null && Number(taskOwnerId) === Number(userId) && taskOwnerName) {
      return { username: taskOwnerName, profile_pic: null }
    }
    return { username: 'Unknown', profile_pic: null }
  }, [authors, currentUser, allContributors, taskOwnerId, taskOwnerName])

  const getRoleBadge = useCallback((commentUserId) => {
    if (taskOwnerId != null && Number(commentUserId) === Number(taskOwnerId)) {
      return 'Owner'
    }
    if (currentUser && Number(commentUserId) === Number(currentUser.id)) {
      return 'You'
    }
    return 'Collaborator'
  }, [taskOwnerId, currentUser])

  const handleCopyErrorId = useCallback((id) => {
    if (!id || typeof navigator === 'undefined' || !navigator.clipboard) return
    navigator.clipboard.writeText(id).then(() => {
      if (!mountedRef.current) return
      setCopiedErrorId(id)
      setTimeout(() => {
        if (mountedRef.current) setCopiedErrorId('')
      }, 1800)
    }).catch(() => {})
  }, [])

  const handleRefresh = useCallback(() => {
    if (!commentApi || isRefreshing) return
    const seq = ++fetchSeqRef.current
    setIsRefreshing(true)
    setRefreshError('')
    setLoadError(null)

    commentApi.list(taskId)
      .then((page) => {
        if (!mountedRef.current || seq !== fetchSeqRef.current) return
        setComments(Array.isArray(page?.data) ? page.data : [])
        setAuthors((prev) => ({ ...prev, ...(page?.authors || {}) }))
        setHasMore(Boolean(page?.has_more))
        setIsInitialLoading(false)
        setIsRefreshing(false)
      })
      .catch((err) => {
        if (!mountedRef.current || seq !== fetchSeqRef.current) return
        const msg = err?.response?.data?.error || err?.message || 'Could not refresh comments.'
        if (comments === null) {
          setLoadError({ message: msg, id: makeErrorId('CMT') })
          setIsInitialLoading(false)
        } else {
          setRefreshError(msg)
        }
        setIsRefreshing(false)
      })
  }, [commentApi, isRefreshing, taskId, comments])

  const handleLoadEarlier = useCallback(() => {
    if (!commentApi || isLoadingMore || !comments || comments.length === 0) return
    const oldestId = comments[0]?.id
    if (!oldestId) return

    setIsLoadingMore(true)
    setRefreshError('')

    commentApi.list(taskId, oldestId)
      .then((page) => {
        if (!mountedRef.current) return
        const older = Array.isArray(page?.data) ? page.data : []
        setComments((prev) => mergeSortedComments(older, Array.isArray(prev) ? prev : []))
        setAuthors((prev) => ({ ...prev, ...(page?.authors || {}) }))
        setHasMore(Boolean(page?.has_more))
        setIsLoadingMore(false)
      })
      .catch((err) => {
        if (!mountedRef.current) return
        setRefreshError(err?.response?.data?.error || err?.message || 'Could not load earlier comments.')
        setIsLoadingMore(false)
      })
  }, [commentApi, isLoadingMore, comments, taskId])

  const handleCreate = useCallback((e) => {
    if (e && typeof e.preventDefault === 'function') e.preventDefault()
    if (!commentApi || isSubmitting) return

    const trimmed = draft.trim()
    if (!trimmed) {
      setSubmitError('Write a comment before posting.')
      return
    }
    if (trimmed.length > MAX_COMMENT_LENGTH) {
      setSubmitError(`Comments must be ${MAX_COMMENT_LENGTH} characters or fewer.`)
      return
    }

    setIsSubmitting(true)
    setSubmitError('')

    commentApi.create(taskId, trimmed)
      .then((res) => {
        if (!mountedRef.current) return
        const created = res?.data
        if (created) {
          setComments((prev) => mergeSortedComments(Array.isArray(prev) ? prev : [], [created]))
          if (currentUser && currentUser.id != null) {
            setAuthors((prev) => ({
              ...prev,
              [currentUser.id]: {
                username: currentUser.username,
                profile_pic: currentUser.profile_pic || null
              }
            }))
          }
        }
        setDraft('')
        setComposerTab('write')
        setLoadError(null)
        setIsInitialLoading(false)
        setIsSubmitting(false)
      })
      .catch((err) => {
        if (!mountedRef.current) return
        setSubmitError(err?.response?.data?.error || err?.message || 'Could not post comment. Your draft is safe.')
        setIsSubmitting(false)
      })
  }, [commentApi, isSubmitting, draft, taskId, currentUser])

  const startEdit = useCallback((comment) => {
    setConfirmDeleteId(null)
    setDeleteError(null)
    setEditingId(comment.id)
    setEditDraft(comment.body || '')
    setEditTab('write')
    setEditError('')
  }, [])

  const cancelEdit = useCallback(() => {
    setEditingId(null)
    setEditDraft('')
    setEditTab('write')
    setEditError('')
  }, [])

  const handleSaveEdit = useCallback((commentId) => {
    if (!commentApi || isSavingEdit) return
    const trimmed = editDraft.trim()
    if (!trimmed) {
      setEditError('Comment cannot be empty.')
      return
    }
    if (trimmed.length > MAX_COMMENT_LENGTH) {
      setEditError(`Comments must be ${MAX_COMMENT_LENGTH} characters or fewer.`)
      return
    }

    setIsSavingEdit(true)
    setEditError('')

    commentApi.edit(taskId, commentId, trimmed)
      .then((res) => {
        if (!mountedRef.current) return
        const updated = res?.data
        if (updated) {
          setComments((prev) => (Array.isArray(prev)
            ? prev.map((c) => (c.id === commentId ? updated : c))
            : prev))
        }
        setEditingId(null)
        setEditDraft('')
        setEditTab('write')
        setIsSavingEdit(false)
      })
      .catch((err) => {
        if (!mountedRef.current) return
        setEditError(err?.response?.data?.error || err?.message || 'Could not save changes. Your text is still here.')
        setIsSavingEdit(false)
      })
  }, [commentApi, isSavingEdit, editDraft, taskId])

  const handleDelete = useCallback((commentId) => {
    if (!commentApi || deletingId != null) return
    setDeletingId(commentId)
    setDeleteError(null)

    commentApi.remove(taskId, commentId)
      .then(() => {
        if (!mountedRef.current) return
        setComments((prev) => (Array.isArray(prev)
          ? prev.filter((c) => c.id !== commentId)
          : prev))
        setConfirmDeleteId(null)
        setDeletingId(null)
      })
      .catch((err) => {
        if (!mountedRef.current) return
        setDeleteError({
          id: commentId,
          message: err?.response?.data?.error || err?.message || 'Could not delete comment.',
          errorId: makeErrorId('DEL')
        })
        setConfirmDeleteId(null)
        setDeletingId(null)
      })
  }, [commentApi, deletingId, taskId])

  const currentAuthor = currentUser
    ? { username: currentUser.username, profile_pic: currentUser.profile_pic || null }
    : { username: 'You', profile_pic: null }
  const isCurrentUserOwner = currentUser && taskOwnerId != null && Number(currentUser.id) === Number(taskOwnerId)
  const draftLen = draft.length
  const editLen = editDraft.length
  const countLabel = comments === null ? '…' : pluralizeComments(comments.length, hasMore)

  return (
    <section
      className="pr-timeline"
      aria-label="Task comments timeline"
      onClick={(e) => e.stopPropagation()}
    >
      <div className="pr-tl-header">
        <div className="pr-tl-heading-group">
          <svg
            className="pr-tl-heading-icon"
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
            <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
          </svg>
          <h4 className="pr-tl-title">Timeline</h4>
          <span className="pr-tl-count">{countLabel}</span>
        </div>

        <button
          type="button"
          className="pr-tl-icon-btn"
          onClick={handleRefresh}
          disabled={isRefreshing || isInitialLoading}
          aria-label="Refresh comments"
          title="Refresh comments"
        >
          <svg
            className={isRefreshing ? 'pr-tl-spin' : ''}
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

      <div className={`pr-tl-stream${isRefreshing ? ' pr-tl-stream--refreshing' : ''}`}>
        {refreshError && (
          <div className="pr-tl-error" role="alert">
            <AlertIcon />
            <span className="pr-tl-error-text">{refreshError}</span>
            <button
              type="button"
              className="pr-tl-btn pr-tl-btn--sm"
              onClick={handleRefresh}
            >
              Try again
            </button>
          </div>
        )}

        <div className="pr-tl-entries">
          {isInitialLoading && comments === null && (
            <div className="pr-tl-item" aria-label="Loading comments">
              <div className="pr-tl-avatar-col">
                <div className="pr-tl-skeleton-bar pr-tl-skeleton-avatar" />
              </div>
              <div className="pr-tl-card">
                <div className="pr-tl-card-header">
                  <div className="pr-tl-skeleton-bar pr-tl-skeleton-head" />
                </div>
                <div className="pr-tl-body">
                  <div className="pr-tl-skeleton-bar pr-tl-skeleton-line" />
                  <div className="pr-tl-skeleton-bar pr-tl-skeleton-line pr-tl-skeleton-line--short" />
                </div>
              </div>
            </div>
          )}

          {loadError && comments === null && (
            <div className="pr-tl-error" role="alert">
              <AlertIcon />
              <div className="pr-tl-error-text">
                <div>{loadError.message}</div>
                <div className="pr-tl-error-id">Error ID: {loadError.id}</div>
              </div>
              <button
                type="button"
                className="pr-tl-btn pr-tl-btn--sm"
                onClick={() => handleCopyErrorId(loadError.id)}
              >
                {copiedErrorId === loadError.id ? 'Copied' : 'Copy ID'}
              </button>
              <button
                type="button"
                className="pr-tl-btn pr-tl-btn--sm"
                onClick={handleRefresh}
              >
                Try again
              </button>
            </div>
          )}

          {comments !== null && hasMore && comments.length > 0 && (
            <div className="pr-tl-event">
              <div className="pr-tl-event-node" aria-hidden="true">
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <polyline points="17 11 12 6 7 11" />
                  <polyline points="17 18 12 13 7 18" />
                </svg>
              </div>
              <button
                type="button"
                className="pr-tl-load-more-btn"
                onClick={handleLoadEarlier}
                disabled={isLoadingMore}
              >
                {isLoadingMore && <span className="pr-tl-btn-spinner" aria-hidden="true" />}
                {isLoadingMore ? 'Loading...' : 'Load earlier comments'}
              </button>
            </div>
          )}

          {comments !== null && comments.length === 0 && (
            <div className="pr-tl-event">
              <div className="pr-tl-event-node" aria-hidden="true">
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
                </svg>
              </div>
              <div className="pr-tl-event-content">
                <span className="pr-tl-event-title">No comments yet</span>
                <span>Start the conversation below with notes, updates, or markdown snippets.</span>
              </div>
            </div>
          )}

          {comments !== null && comments.map((comment) => {
            const author = resolveAuthor(comment.user_id)
            const isOwner = taskOwnerId != null && Number(comment.user_id) === Number(taskOwnerId)
            const canModify = currentUser && Number(comment.user_id) === Number(currentUser.id)
            const roleLabel = getRoleBadge(comment.user_id)
            const isEditing = editingId === comment.id
            const isConfirmingDelete = confirmDeleteId === comment.id
            const isDeleting = deletingId === comment.id
            const cardDeleteError = deleteError?.id === comment.id ? deleteError : null

            return (
              <article
                key={comment.id}
                className="pr-tl-item"
                data-comment-id={comment.id}
              >
                <div className="pr-tl-avatar-col">
                  <Avatar author={author} isOwner={isOwner} />
                </div>

                <div className={`pr-tl-card${isOwner ? ' pr-tl-card--owner' : ''}`}>
                  <div className="pr-tl-card-header">
                    <div className="pr-tl-meta">
                      <Avatar author={author} isOwner={isOwner} inline />
                      <span className="pr-tl-author">{author.username}</span>
                      <span className={`pr-tl-badge${isOwner ? ' pr-tl-badge--owner' : ''}`}>
                        {roleLabel}
                      </span>
                      <span className="pr-tl-time-wrap">
                        <time
                          dateTime={comment.created_at}
                          title={formatFullTime(comment.created_at)}
                        >
                          {formatRelativeTime(comment.created_at, nowTick)}
                        </time>
                        {comment.edited_at && (
                          <span
                            className="pr-tl-edited"
                            title={`Edited ${formatFullTime(comment.edited_at)}`}
                          >
                            · edited
                          </span>
                        )}
                      </span>
                    </div>

                    {canModify && !isEditing && (
                      <div className="pr-tl-actions">
                        {isConfirmingDelete ? (
                          <div className="pr-tl-confirm-group">
                            <span className="pr-tl-confirm-label">Delete?</span>
                            <button
                              type="button"
                              className="pr-tl-btn pr-tl-btn--danger pr-tl-btn--sm"
                              onClick={() => handleDelete(comment.id)}
                              disabled={isDeleting}
                            >
                              {isDeleting ? 'Deleting...' : 'Confirm'}
                            </button>
                            <button
                              type="button"
                              className="pr-tl-btn pr-tl-btn--sm"
                              onClick={() => setConfirmDeleteId(null)}
                              disabled={isDeleting}
                            >
                              Cancel
                            </button>
                          </div>
                        ) : (
                          <>
                            <button
                              type="button"
                              className="pr-tl-action-btn"
                              onClick={() => startEdit(comment)}
                            >
                              Edit
                            </button>
                            <button
                              type="button"
                              className="pr-tl-action-btn pr-tl-action-btn--danger"
                              onClick={() => {
                                setDeleteError(null)
                                setConfirmDeleteId(comment.id)
                              }}
                            >
                              Delete
                            </button>
                          </>
                        )}
                      </div>
                    )}
                  </div>

                  {isEditing ? (
                    <div className="pr-tl-edit-wrap">
                      <div className="pr-tl-tabs" role="tablist" aria-label="Edit comment view">
                        <div className="pr-tl-tab-list">
                          <button
                            type="button"
                            role="tab"
                            aria-selected={editTab === 'write'}
                            className={`pr-tl-tab${editTab === 'write' ? ' active' : ''}`}
                            onClick={() => setEditTab('write')}
                          >
                            Write
                          </button>
                          <button
                            type="button"
                            role="tab"
                            aria-selected={editTab === 'preview'}
                            className={`pr-tl-tab${editTab === 'preview' ? ' active' : ''}`}
                            onClick={() => setEditTab('preview')}
                          >
                            Preview
                          </button>
                        </div>
                      </div>

                      <div className="pr-tl-composer-body">
                        {editTab === 'write' ? (
                          <textarea
                            className="pr-tl-textarea"
                            value={editDraft}
                            autoFocus
                            disabled={isSavingEdit}
                            aria-label="Edit comment"
                            onChange={(e) => {
                              setEditDraft(e.target.value)
                              if (editError) setEditError('')
                            }}
                            onKeyDown={(e) => {
                              if (e.key === 'Escape') {
                                e.stopPropagation()
                                cancelEdit()
                              } else if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                                e.preventDefault()
                                handleSaveEdit(comment.id)
                              }
                            }}
                          />
                        ) : (
                          <div className="pr-tl-preview pr-tl-markdown">
                            {editDraft.trim() ? (
                              <Suspense fallback={<span>{editDraft}</span>}>
                                <ReactMarkdown components={MARKDOWN_COMPONENTS}>
                                  {editDraft}
                                </ReactMarkdown>
                              </Suspense>
                            ) : (
                              <span className="pr-tl-preview-empty">Nothing to preview</span>
                            )}
                          </div>
                        )}

                        {editError && (
                          <div className="pr-tl-error" role="alert">
                            <AlertIcon />
                            <span className="pr-tl-error-text">{editError}</span>
                          </div>
                        )}

                        <div className="pr-tl-composer-footer">
                          <div className="pr-tl-hint">
                            <span>Esc to cancel</span>
                            {editLen >= WARN_CHAR_THRESHOLD && (
                              <span className={`pr-tl-char-count${editLen > MAX_COMMENT_LENGTH ? ' pr-tl-char-count--over' : ''}`}>
                                {editLen.toLocaleString()} / {MAX_COMMENT_LENGTH.toLocaleString()}
                              </span>
                            )}
                          </div>
                          <div className="pr-tl-footer-actions">
                            <button
                              type="button"
                              className="pr-tl-btn pr-tl-btn--sm"
                              onClick={cancelEdit}
                              disabled={isSavingEdit}
                            >
                              Cancel
                            </button>
                            <button
                              type="button"
                              className="pr-tl-btn pr-tl-btn--primary pr-tl-btn--sm"
                              onClick={() => handleSaveEdit(comment.id)}
                              disabled={isSavingEdit || !editDraft.trim() || editLen > MAX_COMMENT_LENGTH}
                              aria-busy={isSavingEdit}
                            >
                              {isSavingEdit && <span className="pr-tl-btn-spinner" aria-hidden="true" />}
                              <span>Save</span>
                            </button>
                          </div>
                        </div>
                      </div>
                    </div>
                  ) : (
                    <>
                      <div className="pr-tl-body pr-tl-markdown">
                        <Suspense fallback={<span>{comment.body}</span>}>
                          <ReactMarkdown components={MARKDOWN_COMPONENTS}>
                            {comment.body}
                          </ReactMarkdown>
                        </Suspense>
                      </div>

                      {cardDeleteError && (
                        <div className="pr-tl-error pr-tl-error-card" role="alert">
                          <AlertIcon />
                          <div className="pr-tl-error-text">
                            <div>{cardDeleteError.message}</div>
                            <div className="pr-tl-error-id">Error ID: {cardDeleteError.errorId}</div>
                          </div>
                          <button
                            type="button"
                            className="pr-tl-btn pr-tl-btn--sm"
                            onClick={() => handleDelete(comment.id)}
                          >
                            Retry
                          </button>
                        </div>
                      )}
                    </>
                  )}
                </div>
              </article>
            )
          })}

          {comments !== null && isTaskDone && (
            <div className="pr-tl-event">
              <div className="pr-tl-event-node pr-tl-event-node--done" aria-hidden="true">
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                  <polyline points="20 6 9 17 4 12" />
                </svg>
              </div>
              <div className="pr-tl-event-content">
                <span className="pr-tl-event-title">Task marked as done</span>
              </div>
            </div>
          )}
        </div>

        {/* Composer */}
        <form className="pr-tl-item pr-tl-composer" onSubmit={handleCreate}>
          <div className="pr-tl-avatar-col">
            <Avatar author={currentAuthor} isOwner={isCurrentUserOwner} />
          </div>

          <div className="pr-tl-composer-card">
            <div className="pr-tl-tabs" role="tablist" aria-label="New comment view">
              <div className="pr-tl-tab-list">
                <button
                  type="button"
                  role="tab"
                  aria-selected={composerTab === 'write'}
                  className={`pr-tl-tab${composerTab === 'write' ? ' active' : ''}`}
                  onClick={() => setComposerTab('write')}
                >
                  Write
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={composerTab === 'preview'}
                  className={`pr-tl-tab${composerTab === 'preview' ? ' active' : ''}`}
                  onClick={() => setComposerTab('preview')}
                >
                  Preview
                </button>
              </div>
            </div>

            <div className="pr-tl-composer-body">
              {composerTab === 'write' ? (
                <textarea
                  ref={composerInputRef}
                  className="pr-tl-textarea"
                  placeholder="Leave a comment..."
                  value={draft}
                  disabled={isSubmitting}
                  aria-label="New comment"
                  onChange={(e) => {
                    setDraft(e.target.value)
                    if (submitError) setSubmitError('')
                  }}
                  onKeyDown={(e) => {
                    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                      e.preventDefault()
                      handleCreate()
                    }
                  }}
                />
              ) : (
                <div className="pr-tl-preview pr-tl-markdown">
                  {draft.trim() ? (
                    <Suspense fallback={<span>{draft}</span>}>
                      <ReactMarkdown components={MARKDOWN_COMPONENTS}>
                        {draft}
                      </ReactMarkdown>
                    </Suspense>
                  ) : (
                    <span className="pr-tl-preview-empty">Nothing to preview</span>
                  )}
                </div>
              )}

              {submitError && (
                <div className="pr-tl-error" role="alert">
                  <AlertIcon />
                  <span className="pr-tl-error-text">{submitError}</span>
                </div>
              )}

              <div className="pr-tl-composer-footer">
                <div className="pr-tl-hint">
                  <span>Markdown · Ctrl+Enter</span>
                  {draftLen >= WARN_CHAR_THRESHOLD && (
                    <span className={`pr-tl-char-count${draftLen > MAX_COMMENT_LENGTH ? ' pr-tl-char-count--over' : ''}`}>
                      {draftLen.toLocaleString()} / {MAX_COMMENT_LENGTH.toLocaleString()}
                    </span>
                  )}
                </div>
                <div className="pr-tl-footer-actions">
                  <button
                    type="submit"
                    className="pr-tl-btn pr-tl-btn--primary"
                    disabled={isSubmitting || !draft.trim() || draftLen > MAX_COMMENT_LENGTH}
                    aria-busy={isSubmitting}
                  >
                    {isSubmitting && <span className="pr-tl-btn-spinner" aria-hidden="true" />}
                    <span>Comment</span>
                  </button>
                </div>
              </div>
            </div>
          </div>
        </form>
      </div>
    </section>
  )
}

export default TaskCommentsTimeline
