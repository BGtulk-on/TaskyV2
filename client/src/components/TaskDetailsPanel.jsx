import { useState, useEffect, useRef, useMemo, useCallback, memo, lazy, Suspense } from 'react'
import { useLongPress } from 'use-long-press'
import TaskCommentsTimeline from './TaskCommentsTimeline'
import './TaskDetailsPanel.css'

const ReactMarkdown = lazy(() => import('react-markdown'))

const EMPTY_CONTRIBUTORS = []
const MS_PER_DAY = 86400000
const PRIORITY_OPTIONS = ['High', 'Medium', 'Low']

const MARKDOWN_COMPONENTS = {
    a: ({ href, children, ...props }) => (
        <a
            {...props}
            href={href}
            target="_blank"
            rel="noopener noreferrer"
            onMouseDown={(e) => e.stopPropagation()}
            onTouchStart={(e) => e.stopPropagation()}
            onClick={(e) => e.stopPropagation()}
        >
            {children}
        </a>
    )
}

function parseLocalIsoDate(val) {
    if (!val || typeof val !== 'string') return null
    const parts = val.split('-')
    if (parts.length !== 3) return null
    const [yStr, mStr, dStr] = parts
    if (!/^\d{4}$/.test(yStr) || !/^\d{1,2}$/.test(mStr) || !/^\d{1,2}$/.test(dStr)) return null
    const y = Number(yStr)
    const m = Number(mStr)
    const d = Number(dStr)
    const date = new Date(y, m - 1, d)
    if (
        Number.isNaN(date.getTime()) ||
        date.getFullYear() !== y ||
        date.getMonth() !== m - 1 ||
        date.getDate() !== d
    ) {
        return null
    }
    return date
}

function formatDisplayDate(val) {
    if (!val) return null
    const parsed = parseLocalIsoDate(val)
    if (!parsed) return val
    return parsed.toLocaleDateString(undefined, {
        month: 'short',
        day: 'numeric',
        year: 'numeric'
    })
}

function getDueMeta(endDate, isDone) {
    if (isDone || !endDate) return null
    const endLocal = parseLocalIsoDate(endDate)
    if (!endLocal) return null
    const now = new Date()
    const todayLocal = new Date(now.getFullYear(), now.getMonth(), now.getDate())
    const days = Math.round((endLocal - todayLocal) / MS_PER_DAY)

    if (days < -1) return { label: `${Math.abs(days)}d overdue`, tone: 'overdue' }
    if (days === -1) return { label: '1d overdue', tone: 'overdue' }
    if (days === 0) return { label: 'Due today', tone: 'soon' }
    if (days === 1) return { label: 'Due tomorrow', tone: 'soon' }
    if (days <= 2) return { label: `Due in ${days}d`, tone: 'soon' }
    return { label: `In ${days}d`, tone: 'upcoming' }
}

function parseLinkLines(raw) {
    if (!raw || typeof raw !== 'string') return []
    return raw
        .split('\n')
        .map((line) => line.trim())
        .filter(Boolean)
        .map((line) => {
            let href = null
            const hasScheme = /^[a-zA-Z][a-zA-Z\d+\-.]*:/.test(line)
            if (!/\s/.test(line)) {
                if (hasScheme) {
                    if (/^https?:\/\//i.test(line)) {
                        try {
                            href = new URL(line).href
                        } catch {
                            href = null
                        }
                    }
                } else {
                    try {
                        href = new URL(`https://${line}`).href
                    } catch {
                        href = null
                    }
                }
            }
            const label = line.replace(/^https?:\/\/(www\.)?/i, '').replace(/\/$/, '') || line
            return { raw: line, label, href }
        })
}

function parseAssignees(raw) {
    if (!raw || typeof raw !== 'string') return []
    return raw
        .split(',')
        .map((name) => name.trim())
        .filter(Boolean)
}

function getInitials(name) {
    if (!name || typeof name !== 'string') return '?'
    return name.trim().slice(0, 1).toUpperCase() || '?'
}

function stopPropagation(e) {
    e.stopPropagation()
}

function preventFocusLoss(e) {
    e.preventDefault()
    e.stopPropagation()
}

function MiniAvatar({ profilePic, username }) {
    if (profilePic) {
        return (
            <img
                src={profilePic}
                alt=""
                width="18"
                height="18"
                loading="lazy"
                decoding="async"
                className="tdp-avatar"
            />
        )
    }
    return (
        <span className="tdp-avatar" aria-hidden="true">
            {getInitials(username)}
        </span>
    )
}

function EditButton({ label, onClick }) {
    return (
        <button
            type="button"
            className="tdp-edit-trigger"
            aria-label={label}
            title={label}
            onMouseDown={stopPropagation}
            onTouchStart={stopPropagation}
            onClick={(e) => {
                e.stopPropagation()
                onClick()
            }}
        >
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M12 20h9" />
                <path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z" />
            </svg>
        </button>
    )
}

function CalendarIcon() {
    return (
        <svg className="tdp-label-icon" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <rect x="3" y="4" width="18" height="18" rx="2" ry="2" />
            <line x1="16" y1="2" x2="16" y2="6" />
            <line x1="8" y1="2" x2="8" y2="6" />
            <line x1="3" y1="10" x2="21" y2="10" />
        </svg>
    )
}

function FlagIcon() {
    return (
        <svg className="tdp-label-icon" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z" />
            <line x1="4" y1="22" x2="4" y2="15" />
        </svg>
    )
}

function UsersIcon() {
    return (
        <svg className="tdp-label-icon" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2" />
            <circle cx="9" cy="7" r="4" />
            <path d="M23 21v-2a4 4 0 0 0-3-3.87" />
            <path d="M16 3.13a4 4 0 0 1 0 7.75" />
        </svg>
    )
}

function LinkIcon({ className = 'tdp-label-icon' }) {
    return (
        <svg className={className} width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" />
            <path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" />
        </svg>
    )
}

function ExternalArrowIcon() {
    return (
        <svg className="tdp-link-icon" width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <line x1="7" y1="17" x2="17" y2="7" />
            <polyline points="7 7 17 7 17 17" />
        </svg>
    )
}

function AlignLeftIcon() {
    return (
        <svg className="tdp-label-icon" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <line x1="17" y1="10" x2="3" y2="10" />
            <line x1="21" y1="6" x2="3" y2="6" />
            <line x1="21" y1="14" x2="3" y2="14" />
            <line x1="17" y1="18" x2="3" y2="18" />
        </svg>
    )
}

function AlertIcon() {
    return (
        <svg className="tdp-error-icon" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <circle cx="12" cy="12" r="10" />
            <line x1="12" y1="8" x2="12" y2="12" />
            <line x1="12" y1="16" x2="12.01" y2="16" />
        </svg>
    )
}

function CheckIcon() {
    return (
        <svg className="tdp-check-icon" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <polyline points="20 6 9 17 4 12" />
        </svg>
    )
}

function CloseIcon() {
    return (
        <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <line x1="18" y1="6" x2="6" y2="18" />
            <line x1="6" y1="6" x2="18" y2="18" />
        </svg>
    )
}

function TaskDetailsPanel({
    node,
    allContributors,
    parentContributors,
    canShare,
    holdDelay,
    onShare,
    onRemoveContributor,
    currentUser,
    commentApi,
    editField,
    editVal,
    setEditVal,
    startEdit,
    saveEdit,
    cancelEdit
}) {
    const [pressingField, setPressingField] = useState(null)
    const [contribInput, setContribInput] = useState('')
    const [contribError, setContribError] = useState('')
    const [isAddingContrib, setIsAddingContrib] = useState(false)

    const pickerRef = useRef(null)

    const contributors = node.contributors || EMPTY_CONTRIBUTORS

    useEffect(() => {
        if (editField === 'priority' || editField === 'assigned_to') {
            pickerRef.current?.focus()
        }
    }, [editField])

    const lpConfig = (field) => ({
        threshold: holdDelay,
        cancelOnMovement: true,
        onStart: () => setPressingField(field),
        onFinish: () => setPressingField(null),
        onCancel: () => setPressingField(null)
    })

    const bindDesc = useLongPress(() => startEdit('description', node.description || ''), lpConfig('description'))
    const bindStart = useLongPress(() => startEdit('start_date', node.start_date || ''), lpConfig('start_date'))
    const bindEnd = useLongPress(() => startEdit('end_date', node.end_date || ''), lpConfig('end_date'))
    const bindAssigned = useLongPress(() => startEdit('assigned_to', node.assigned_to || ''), lpConfig('assigned_to'))
    const bindPriority = useLongPress(() => startEdit('priority', node.priority || ''), lpConfig('priority'))
    const bindLinks = useLongPress(() => startEdit('links', node.links || ''), lpConfig('links'))

    const contributorByUsername = useMemo(() => {
        const map = new Map()
        for (const c of allContributors || EMPTY_CONTRIBUTORS) {
            if (c?.username) map.set(c.username, c)
        }
        return map
    }, [allContributors])

    const startDateLabel = useMemo(() => formatDisplayDate(node.start_date), [node.start_date])
    const endDateLabel = useMemo(() => formatDisplayDate(node.end_date), [node.end_date])
    const dueMeta = useMemo(() => getDueMeta(node.end_date, Boolean(node.is_done)), [node.end_date, node.is_done])
    const assignees = useMemo(() => parseAssignees(node.assigned_to), [node.assigned_to])
    const links = useMemo(() => parseLinkLines(node.links), [node.links])

    const handleCancel = useCallback(() => {
        if (cancelEdit) {
            cancelEdit()
        } else {
            saveEdit()
        }
    }, [cancelEdit, saveEdit])

    const handleAddContrib = useCallback(() => {
        const username = contribInput.trim()
        if (!username || isAddingContrib) return

        if (parentContributors.some((c) => c.username === username)) {
            setContribError('Already a contributor on a parent task.')
            return
        }

        if (contributors.some((c) => c.username === username)) {
            setContribError('Already added to this task.')
            return
        }

        setContribError('')
        setIsAddingContrib(true)
        onShare(node.id, username)
            .then((res) => {
                if (res?.data?.message === 'success') {
                    setContribInput('')
                    setContribError('')
                } else {
                    setContribError(res?.data?.error || res?.data?.message || 'Could not add contributor.')
                }
            })
            .catch((err) => {
                setContribError(err?.response?.data?.error || 'Could not add contributor. Please try again.')
            })
            .finally(() => {
                setIsAddingContrib(false)
            })
    }, [contribInput, isAddingContrib, parentContributors, contributors, onShare, node.id])

    const handleRemContrib = useCallback((uid) => {
        if (onRemoveContributor) {
            onRemoveContributor(node.id, uid)
        }
    }, [onRemoveContributor, node.id])

    const selectedAssignees = editField === 'assigned_to' ? parseAssignees(editVal) : []
    const priorityTone = node.priority ? node.priority.toLowerCase() : ''

    return (
        <div
            className="tdp"
            style={{ '--tdp-hold-delay': `${holdDelay}ms` }}
            onClick={stopPropagation}
        >
            {/* Description */}
            <section
                {...(!editField && bindDesc())}
                className={`tdp-card${editField === 'description' ? ' tdp-card--editing' : ' tdp-card--editable'}${pressingField === 'description' ? ' tdp-pressing' : ''}`}
                aria-label="Description"
            >
                <div className="tdp-card-header">
                    <div className="tdp-label-group">
                        <AlignLeftIcon />
                        <span className="tdp-label">Description</span>
                    </div>
                    {!editField && (
                        <EditButton
                            label="Edit description"
                            onClick={() => startEdit('description', node.description || '')}
                        />
                    )}
                </div>

                <div className="tdp-card-body">
                    {editField === 'description' ? (
                        <div className="tdp-editor">
                            <textarea
                                className="tdp-textarea"
                                value={editVal}
                                placeholder="Add a description (Markdown supported)..."
                                onChange={(e) => setEditVal(e.target.value)}
                                onBlur={saveEdit}
                                onKeyDown={(e) => {
                                    if (e.key === 'Escape') {
                                        e.stopPropagation()
                                        handleCancel()
                                    } else if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                                        e.preventDefault()
                                        saveEdit()
                                    }
                                }}
                                autoFocus
                            />
                            <div className="tdp-editor-actions">
                                <button
                                    type="button"
                                    className="tdp-mini-btn tdp-mini-btn--ghost"
                                    onMouseDown={preventFocusLoss}
                                    onClick={handleCancel}
                                >
                                    Cancel
                                </button>
                                <button
                                    type="button"
                                    className="tdp-mini-btn tdp-mini-btn--primary"
                                    onMouseDown={preventFocusLoss}
                                    onClick={() => saveEdit()}
                                >
                                    Save
                                </button>
                            </div>
                        </div>
                    ) : node.description ? (
                        <div className="tdp-markdown">
                            <Suspense fallback={<span>{node.description}</span>}>
                                <ReactMarkdown components={MARKDOWN_COMPONENTS}>
                                    {node.description}
                                </ReactMarkdown>
                            </Suspense>
                        </div>
                    ) : (
                        <span className="tdp-placeholder">Add description...</span>
                    )}
                </div>
                <span className="tdp-hold-bar" aria-hidden="true" />
            </section>

            {/* Metadata Bento Grid */}
            <div className="tdp-meta-grid" aria-label="Task properties">
                {/* From */}
                <div
                    {...(!editField && bindStart())}
                    className={`tdp-cell${editField === 'start_date' ? ' tdp-cell--editing' : ''}${pressingField === 'start_date' ? ' tdp-pressing' : ''}`}
                >
                    <div className="tdp-cell-head">
                        <div className="tdp-label-group">
                            <CalendarIcon />
                            <span className="tdp-label">From</span>
                        </div>
                        {!editField && (
                            <EditButton
                                label="Edit start date"
                                onClick={() => startEdit('start_date', node.start_date || '')}
                            />
                        )}
                    </div>
                    <div className="tdp-cell-body">
                        {editField === 'start_date' ? (
                            <div
                                className="tdp-editor"
                                onBlur={(e) => {
                                    if (!e.currentTarget.contains(e.relatedTarget)) {
                                        saveEdit()
                                    }
                                }}
                            >
                                <input
                                    type="date"
                                    className="tdp-date-input"
                                    value={editVal}
                                    autoFocus
                                    onKeyDown={(e) => {
                                        if (e.key === 'Enter') saveEdit()
                                        if (e.key === 'Escape') {
                                            e.stopPropagation()
                                            handleCancel()
                                        }
                                    }}
                                    onChange={(e) => setEditVal(e.target.value)}
                                />
                                <div className="tdp-editor-actions">
                                    {editVal && (
                                        <button
                                            type="button"
                                            className="tdp-mini-btn tdp-mini-btn--danger"
                                            onMouseDown={preventFocusLoss}
                                            onClick={() => saveEdit('')}
                                        >
                                            Clear
                                        </button>
                                    )}
                                    <button
                                        type="button"
                                        className="tdp-mini-btn tdp-mini-btn--ghost"
                                        onMouseDown={preventFocusLoss}
                                        onClick={handleCancel}
                                    >
                                        Cancel
                                    </button>
                                    <button
                                        type="button"
                                        className="tdp-mini-btn tdp-mini-btn--primary"
                                        onMouseDown={preventFocusLoss}
                                        onClick={() => saveEdit()}
                                    >
                                        Done
                                    </button>
                                </div>
                            </div>
                        ) : startDateLabel ? (
                            <span className="tdp-value">{startDateLabel}</span>
                        ) : (
                            <span className="tdp-placeholder">Not set</span>
                        )}
                    </div>
                    <span className="tdp-hold-bar" aria-hidden="true" />
                </div>

                {/* To */}
                <div
                    {...(!editField && bindEnd())}
                    className={`tdp-cell${editField === 'end_date' ? ' tdp-cell--editing' : ''}${pressingField === 'end_date' ? ' tdp-pressing' : ''}`}
                >
                    <div className="tdp-cell-head">
                        <div className="tdp-label-group">
                            <CalendarIcon />
                            <span className="tdp-label">To</span>
                        </div>
                        <div className="tdp-cell-head-actions">
                            {dueMeta && !editField && (
                                <span className={`tdp-due-badge tdp-due-badge--${dueMeta.tone}`}>
                                    {dueMeta.label}
                                </span>
                            )}
                            {!editField && (
                                <EditButton
                                    label="Edit due date"
                                    onClick={() => startEdit('end_date', node.end_date || '')}
                                />
                            )}
                        </div>
                    </div>
                    <div className="tdp-cell-body">
                        {editField === 'end_date' ? (
                            <div
                                className="tdp-editor"
                                onBlur={(e) => {
                                    if (!e.currentTarget.contains(e.relatedTarget)) {
                                        saveEdit()
                                    }
                                }}
                            >
                                <input
                                    type="date"
                                    className="tdp-date-input"
                                    value={editVal}
                                    autoFocus
                                    onKeyDown={(e) => {
                                        if (e.key === 'Enter') saveEdit()
                                        if (e.key === 'Escape') {
                                            e.stopPropagation()
                                            handleCancel()
                                        }
                                    }}
                                    onChange={(e) => setEditVal(e.target.value)}
                                />
                                <div className="tdp-editor-actions">
                                    {editVal && (
                                        <button
                                            type="button"
                                            className="tdp-mini-btn tdp-mini-btn--danger"
                                            onMouseDown={preventFocusLoss}
                                            onClick={() => saveEdit('')}
                                        >
                                            Clear
                                        </button>
                                    )}
                                    <button
                                        type="button"
                                        className="tdp-mini-btn tdp-mini-btn--ghost"
                                        onMouseDown={preventFocusLoss}
                                        onClick={handleCancel}
                                    >
                                        Cancel
                                    </button>
                                    <button
                                        type="button"
                                        className="tdp-mini-btn tdp-mini-btn--primary"
                                        onMouseDown={preventFocusLoss}
                                        onClick={() => saveEdit()}
                                    >
                                        Done
                                    </button>
                                </div>
                            </div>
                        ) : endDateLabel ? (
                            <span className="tdp-value">{endDateLabel}</span>
                        ) : (
                            <span className="tdp-placeholder">Not set</span>
                        )}
                    </div>
                    <span className="tdp-hold-bar" aria-hidden="true" />
                </div>

                {/* Priority */}
                <div
                    {...(!editField && bindPriority())}
                    className={`tdp-cell${editField === 'priority' ? ' tdp-cell--editing' : ''}${pressingField === 'priority' ? ' tdp-pressing' : ''}`}
                >
                    <div className="tdp-cell-head">
                        <div className="tdp-label-group">
                            <FlagIcon />
                            <span className="tdp-label">Priority</span>
                        </div>
                        {!editField && (
                            <EditButton
                                label="Edit priority"
                                onClick={() => startEdit('priority', node.priority || '')}
                            />
                        )}
                    </div>
                    <div className="tdp-cell-body">
                        {editField === 'priority' ? (
                            <div
                                ref={pickerRef}
                                tabIndex={0}
                                className="tdp-editor"
                                onKeyDown={(e) => {
                                    if (e.key === 'Escape') {
                                        e.stopPropagation()
                                        handleCancel()
                                    }
                                }}
                                onBlur={(e) => {
                                    if (!e.currentTarget.contains(e.relatedTarget)) {
                                        saveEdit()
                                    }
                                }}
                            >
                                <div className="tdp-picker" role="group" aria-label="Select priority">
                                    {PRIORITY_OPTIONS.map((p) => {
                                        const selected = editVal === p
                                        return (
                                            <button
                                                key={p}
                                                type="button"
                                                aria-pressed={selected}
                                                className={`tdp-option-pill tdp-option-pill--${p.toLowerCase()}${selected ? ' tdp-option-pill--selected' : ''}`}
                                                onMouseDown={preventFocusLoss}
                                                onClick={(e) => {
                                                    e.stopPropagation()
                                                    saveEdit(p)
                                                }}
                                            >
                                                <span className="tdp-priority-dot" aria-hidden="true" />
                                                <span>{p}</span>
                                            </button>
                                        )
                                    })}
                                    <button
                                        type="button"
                                        aria-pressed={!editVal}
                                        className={`tdp-option-pill${!editVal ? ' tdp-option-pill--selected' : ''}`}
                                        onMouseDown={preventFocusLoss}
                                        onClick={(e) => {
                                            e.stopPropagation()
                                            saveEdit('')
                                        }}
                                    >
                                        None
                                    </button>
                                </div>
                            </div>
                        ) : node.priority ? (
                            <span className={`tdp-priority-pill tdp-priority-pill--${priorityTone}`}>
                                <span className="tdp-priority-dot" aria-hidden="true" />
                                <span>{node.priority}</span>
                            </span>
                        ) : (
                            <span className="tdp-placeholder">None</span>
                        )}
                    </div>
                    <span className="tdp-hold-bar" aria-hidden="true" />
                </div>

                {/* Assigned */}
                <div
                    {...(!editField && bindAssigned())}
                    className={`tdp-cell${editField === 'assigned_to' ? ' tdp-cell--editing' : ''}${pressingField === 'assigned_to' ? ' tdp-pressing' : ''}`}
                >
                    <div className="tdp-cell-head">
                        <div className="tdp-label-group">
                            <UsersIcon />
                            <span className="tdp-label">Assigned</span>
                        </div>
                        {!editField && (
                            <EditButton
                                label="Edit assignees"
                                onClick={() => startEdit('assigned_to', node.assigned_to || '')}
                            />
                        )}
                    </div>
                    <div className="tdp-cell-body">
                        {editField === 'assigned_to' ? (
                            <div
                                ref={pickerRef}
                                tabIndex={0}
                                className="tdp-editor"
                                onKeyDown={(e) => {
                                    if (e.key === 'Escape') {
                                        e.stopPropagation()
                                        handleCancel()
                                    }
                                }}
                                onBlur={(e) => {
                                    if (!e.currentTarget.contains(e.relatedTarget)) {
                                        saveEdit()
                                    }
                                }}
                            >
                                {allContributors && allContributors.length > 0 ? (
                                    <div className="tdp-picker" role="group" aria-label="Toggle assignees">
                                        {allContributors.map((c) => {
                                            const isSelected = selectedAssignees.includes(c.username)
                                            return (
                                                <button
                                                    key={c.id}
                                                    type="button"
                                                    aria-pressed={isSelected}
                                                    className={`tdp-option-pill${isSelected ? ' tdp-option-pill--selected' : ''}`}
                                                    onMouseDown={preventFocusLoss}
                                                    onClick={(e) => {
                                                        e.stopPropagation()
                                                        const nextList = isSelected
                                                            ? selectedAssignees.filter((x) => x !== c.username)
                                                            : [...selectedAssignees, c.username]
                                                        setEditVal(nextList.join(', '))
                                                    }}
                                                >
                                                    <MiniAvatar profilePic={c.profile_pic} username={c.username} />
                                                    <span className="tdp-chip-name">{c.username}</span>
                                                    {isSelected && <CheckIcon />}
                                                </button>
                                            )
                                        })}
                                    </div>
                                ) : (
                                    <span className="tdp-placeholder">No contributors available</span>
                                )}
                                <div className="tdp-editor-actions">
                                    <button
                                        type="button"
                                        className="tdp-mini-btn tdp-mini-btn--ghost"
                                        onMouseDown={preventFocusLoss}
                                        onClick={handleCancel}
                                    >
                                        Cancel
                                    </button>
                                    <button
                                        type="button"
                                        className="tdp-mini-btn tdp-mini-btn--primary"
                                        onMouseDown={preventFocusLoss}
                                        onClick={() => saveEdit()}
                                    >
                                        Done
                                    </button>
                                </div>
                            </div>
                        ) : assignees.length > 0 ? (
                            <div className="tdp-chip-list">
                                {assignees.map((username) => {
                                    const match = contributorByUsername.get(username)
                                    return (
                                        <span key={username} className="tdp-user-chip">
                                            <MiniAvatar profilePic={match?.profile_pic} username={username} />
                                            <span className="tdp-chip-name">{username}</span>
                                        </span>
                                    )
                                })}
                            </div>
                        ) : (
                            <span className="tdp-placeholder">Unassigned</span>
                        )}
                    </div>
                    <span className="tdp-hold-bar" aria-hidden="true" />
                </div>

                {/* Links */}
                <div
                    {...(!editField && bindLinks())}
                    className={`tdp-cell tdp-cell--full${editField === 'links' ? ' tdp-cell--editing' : ''}${pressingField === 'links' ? ' tdp-pressing' : ''}`}
                >
                    <div className="tdp-cell-head">
                        <div className="tdp-label-group">
                            <LinkIcon />
                            <span className="tdp-label">Links</span>
                            {links.length > 0 && !editField && (
                                <span className="tdp-count-badge">{links.length}</span>
                            )}
                        </div>
                        {!editField && (
                            <EditButton
                                label="Edit links"
                                onClick={() => startEdit('links', node.links || '')}
                            />
                        )}
                    </div>
                    <div className="tdp-cell-body">
                        {editField === 'links' ? (
                            <div className="tdp-editor">
                                <textarea
                                    className="tdp-textarea tdp-textarea--links"
                                    value={editVal}
                                    placeholder="One URL per line..."
                                    onChange={(e) => setEditVal(e.target.value)}
                                    onBlur={saveEdit}
                                    onKeyDown={(e) => {
                                        if (e.key === 'Escape') {
                                            e.stopPropagation()
                                            handleCancel()
                                        } else if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                                            e.preventDefault()
                                            saveEdit()
                                        }
                                    }}
                                    autoFocus
                                />
                                <div className="tdp-editor-actions">
                                    <button
                                        type="button"
                                        className="tdp-mini-btn tdp-mini-btn--ghost"
                                        onMouseDown={preventFocusLoss}
                                        onClick={handleCancel}
                                    >
                                        Cancel
                                    </button>
                                    <button
                                        type="button"
                                        className="tdp-mini-btn tdp-mini-btn--primary"
                                        onMouseDown={preventFocusLoss}
                                        onClick={() => saveEdit()}
                                    >
                                        Save
                                    </button>
                                </div>
                            </div>
                        ) : links.length > 0 ? (
                            <div className="tdp-links-list">
                                {links.map((item, idx) => (
                                    item.href ? (
                                        <a
                                            key={`${item.raw}-${idx}`}
                                            href={item.href}
                                            target="_blank"
                                            rel="noopener noreferrer"
                                            className="tdp-link-pill"
                                            title={item.raw}
                                            onMouseDown={stopPropagation}
                                            onTouchStart={stopPropagation}
                                            onClick={stopPropagation}
                                        >
                                            <LinkIcon className="tdp-link-icon" />
                                            <span className="tdp-link-text">{item.label}</span>
                                            <ExternalArrowIcon />
                                        </a>
                                    ) : (
                                        <span
                                            key={`${item.raw}-${idx}`}
                                            className="tdp-link-pill tdp-link-pill--inert"
                                            title={item.raw}
                                        >
                                            <LinkIcon className="tdp-link-icon" />
                                            <span className="tdp-link-text">{item.label}</span>
                                        </span>
                                    )
                                ))}
                            </div>
                        ) : (
                            <span className="tdp-placeholder">No links added</span>
                        )}
                    </div>
                    <span className="tdp-hold-bar" aria-hidden="true" />
                </div>
            </div>

            {/* Contributors */}
            {canShare && (
                <section className="tdp-card" aria-label="Contributors">
                    <div className="tdp-card-header">
                        <div className="tdp-label-group">
                            <UsersIcon />
                            <span className="tdp-label">Contributors</span>
                            <span className="tdp-count-badge">{contributors.length}</span>
                        </div>
                    </div>

                    <div className="tdp-card-body">
                        {contributors.length > 0 ? (
                            <div className="tdp-chip-list">
                                {contributors.map((c) => (
                                    <span key={c.id} className="tdp-user-chip tdp-user-chip--removable">
                                        <MiniAvatar profilePic={c.profile_pic} username={c.username} />
                                        <span className="tdp-chip-name">{c.username}</span>
                                        <button
                                            type="button"
                                            className="tdp-chip-remove"
                                            aria-label={`Remove ${c.username}`}
                                            title={`Remove ${c.username}`}
                                            onClick={() => handleRemContrib(c.id)}
                                        >
                                            <CloseIcon />
                                        </button>
                                    </span>
                                ))}
                            </div>
                        ) : (
                            <span className="tdp-placeholder">No contributors yet</span>
                        )}

                        <form
                            className="tdp-contrib-form"
                            onSubmit={(e) => {
                                e.preventDefault()
                                handleAddContrib()
                            }}
                        >
                            <input
                                className="tdp-input"
                                placeholder="Add by username..."
                                value={contribInput}
                                disabled={isAddingContrib}
                                aria-label="Contributor username"
                                onChange={(e) => {
                                    setContribInput(e.target.value)
                                    if (contribError) setContribError('')
                                }}
                            />
                            <button
                                type="submit"
                                className="tdp-add-btn"
                                disabled={isAddingContrib || !contribInput.trim()}
                            >
                                {isAddingContrib ? 'Adding...' : '+ Add'}
                            </button>
                        </form>

                        {contribError && (
                            <div className="tdp-inline-error" role="alert">
                                <AlertIcon />
                                <span>{contribError}</span>
                            </div>
                        )}
                    </div>
                </section>
            )}

            <TaskCommentsTimeline
                key={node.id}
                taskId={node.id}
                taskOwnerId={node.user_id}
                taskOwnerName={node.owner_name}
                isTaskDone={Boolean(node.is_done)}
                allContributors={allContributors}
                currentUser={currentUser}
                commentApi={commentApi}
            />
        </div>
    )
}

export default memo(TaskDetailsPanel)
