import { useState, useEffect, useRef, useMemo, useCallback, lazy, Suspense } from 'react'
import TaskTree from './components/TaskTree'
import TaskContext, { createTaskUiStore } from './context/TaskContext'
import { formatIsoLocal } from './utils/dates'
import { buildTree, collectSubtreeIds } from './utils/tree'
import './App.css'

const HelpModal = lazy(() => import('./components/HelpModal'))

const GUEST_USER = { id: 0, username: "Guest", profile_pic: null }
const GUEST_PREFS = {
    sort: "newest",
    moveDone: false,
    autoNewTask: true,
    holdDelay: 500,
    enableJiggle: true,
    autoAssign: false
}

const GUEST_COLLABORATOR = { id: 9001, username: "alex", profile_pic: null }

function getInitialDemoComments() {
    const now = Date.now()
    return {
        1: [
            {
                id: 1,
                user_id: GUEST_USER.id,
                body: "Kicked off the demo timeline here. Use **Markdown** for notes, `code`, or quick checklists.",
                created_at: new Date(now - 1000 * 60 * 95).toISOString(),
                edited_at: null
            },
            {
                id: 2,
                user_id: GUEST_COLLABORATOR.id,
                body: "Looks clean! You can also edit or delete your own comments right from the card header.",
                created_at: new Date(now - 1000 * 60 * 24).toISOString(),
                edited_at: null
            }
        ]
    }
}

function makeCommentError(message) {
    const err = new Error(message)
    err.response = { data: { error: message } }
    return err
}

function getInitialDemoTasks() {
    const today = new Date()
    const in3Days = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 3)
    const in7Days = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 7)
    const date3 = formatIsoLocal(in3Days)
    const date7 = formatIsoLocal(in7Days)

    return [
        { id: 1, user_id: GUEST_USER.id, name: "Welcome to Tasky", description: "This is a guest mode demo.", is_done: 0, is_expanded: 1, parent_id: null, priority: "High", assigned_to: "Guest", end_date: date7, children: [] },
        { id: 2, user_id: GUEST_USER.id, name: "Try clicking a task", description: "Click to select, hold to open details", is_done: 0, is_expanded: 1, parent_id: 1, priority: "Medium", assigned_to: "Guest", children: [] },
        { id: 3, user_id: GUEST_USER.id, name: "Add subtasks with Enter", description: "Press Enter when task is selected", is_done: 0, is_expanded: 1, parent_id: 1, priority: "", assigned_to: "", children: [] },
        { id: 4, user_id: GUEST_USER.id, name: "Mark as done", description: "Hold the task to open details and click [done]", is_done: 1, is_expanded: 0, parent_id: 1, priority: "Low", assigned_to: "", children: [] },

        { id: 5, user_id: GUEST_USER.id, name: "My Project", description: "A sample project", is_done: 0, is_expanded: 1, parent_id: null, priority: "Medium", assigned_to: "", children: [] },
        { id: 6, user_id: GUEST_USER.id, name: "Design Phase", description: "UI/UX design work", is_done: 0, is_expanded: 1, parent_id: 5, priority: "High", assigned_to: "Guest", end_date: date3, children: [] },
        { id: 7, user_id: GUEST_USER.id, name: "Create wireframes", description: "", is_done: 1, is_expanded: 0, parent_id: 6, priority: "High", assigned_to: "", children: [] },
        { id: 8, user_id: GUEST_USER.id, name: "Design mockups", description: "", is_done: 0, is_expanded: 0, parent_id: 6, priority: "Medium", assigned_to: "Guest", children: [] },
        { id: 9, user_id: GUEST_USER.id, name: "Development Phase", description: "Build the app", is_done: 0, is_expanded: 1, parent_id: 5, priority: "", assigned_to: "", children: [] },
        { id: 10, user_id: GUEST_USER.id, name: "Setup project", description: "", is_done: 1, is_expanded: 0, parent_id: 9, priority: "High", assigned_to: "", children: [] },
        { id: 11, user_id: GUEST_USER.id, name: "Build components", description: "", is_done: 0, is_expanded: 0, parent_id: 9, priority: "Medium", assigned_to: "Guest", children: [] },
        { id: 12, user_id: GUEST_USER.id, name: "Testing", description: "", is_done: 0, is_expanded: 0, parent_id: 9, priority: "Low", assigned_to: "", children: [] },

        { id: 13, user_id: GUEST_USER.id, name: "Low Priority Tasks", description: "Things to do later", is_done: 0, is_expanded: 1, parent_id: null, priority: "Low", assigned_to: "", children: [] },
        { id: 14, user_id: GUEST_USER.id, name: "Review documentation", description: "", is_done: 0, is_expanded: 0, parent_id: 13, priority: "", assigned_to: "", children: [] },
        { id: 15, user_id: GUEST_USER.id, name: "Cleanup old files", description: "", is_done: 0, is_expanded: 0, parent_id: 13, priority: "", assigned_to: "", children: [] },
    ]
}

function GuestPage({ onExit }) {
    const [dataList, setDtac] = useState(getInitialDemoTasks)
    const [justDoneIds, setJustDoneIds] = useState([])
    const [isCreatingRoot, setIsCreatingRoot] = useState(false)
    const [rootInput, setRootInput] = useState("")
    const [isCreatingSubmitting, setIsCreatingSubmitting] = useState(false)
    const [showHelp, setShowHelp] = useState(false)
    const [isMobile, setIsMobile] = useState(() =>
        typeof window !== 'undefined' ? window.matchMedia('(max-width: 768px)').matches : false
    )

    const uiStore = useMemo(() => createTaskUiStore(), [])

    const dataListRef = useRef(dataList)
    const showHelpRef = useRef(false)
    const guestCommentsRef = useRef(null)
    if (guestCommentsRef.current === null) {
        guestCommentsRef.current = getInitialDemoComments()
    }
    const nextCommentIdRef = useRef(3)
    const lastTap = useRef(0)
    const reorderTimerRef = useRef(null)
    const isCreatingSubmittingRef = useRef(false)

    useEffect(() => {
        dataListRef.current = dataList
    }, [dataList])

    useEffect(() => {
        showHelpRef.current = showHelp
    }, [showHelp])

    useEffect(() => {
        const mq = window.matchMedia('(max-width: 768px)')
        const handleChange = (e) => setIsMobile(e.matches)
        mq.addEventListener('change', handleChange)
        return () => mq.removeEventListener('change', handleChange)
    }, [])

    useEffect(() => {
        return () => {
            if (reorderTimerRef.current) clearTimeout(reorderTimerRef.current)
        }
    }, [])

    const add_task = useCallback((name, parent_id = null) => {
        const newId = Date.now()
        const newT = {
            id: newId,
            name,
            parent_id,
            user_id: GUEST_USER.id,
            is_done: 0,
            is_expanded: 1,
            description: '',
            start_date: '',
            end_date: '',
            assigned_to: GUEST_PREFS.autoAssign ? GUEST_USER.username : '',
            links: '',
            notes: '',
            priority: '',
            contributors: []
        }
        setDtac(prev => [...prev, newT])

        if (GUEST_PREFS.autoNewTask) {
            if (parent_id) {
                uiStore.setState({ pendingParentId: parent_id })
            } else {
                setIsCreatingRoot(true)
            }
        } else {
            uiStore.setState({ pendingParentId: null })
            setIsCreatingRoot(false)
        }

        return Promise.resolve({ data: { message: 'success', id: newId, data: newT } })
    }, [uiStore])

    const triggerReorder = useCallback((id) => {
        const current = dataListRef.current
        const task = current.find(t => t.id === id)
        const siblings = current.filter(t => t.parent_id === task?.parent_id && t.id !== id).map(t => t.id)
        uiStore.setState({ reorderedSiblingIds: siblings })
        if (reorderTimerRef.current) clearTimeout(reorderTimerRef.current)
        reorderTimerRef.current = setTimeout(() => {
            uiStore.setState(prev => (prev.reorderedSiblingIds.length === 0 ? prev : { reorderedSiblingIds: [] }))
        }, 400)
    }, [uiStore])

    const toggl_stat = useCallback((id, status) => {
        const numericStatus = status ? 1 : 0
        triggerReorder(id)

        if (numericStatus) {
            setJustDoneIds(prev => (prev.includes(id) ? prev : [...prev, id]))
        } else {
            setJustDoneIds(prev => (prev.includes(id) ? prev.filter(x => x !== id) : prev))
        }

        setDtac(prev => prev.map(t => t.id === id ? { ...t, is_done: numericStatus } : t))
    }, [triggerReorder])

    const update_details = useCallback((id, field, value) => {
        if (field === 'priority') {
            triggerReorder(id)
        }
        setDtac(prev => prev.map(t => t.id === id ? { ...t, [field]: value } : t))
        return Promise.resolve({ data: { message: 'success' } })
    }, [triggerReorder])

    const toggle_expanded = useCallback((id, val) => {
        const numericVal = val ? 1 : 0
        setDtac(prev => prev.map(t => t.id === id ? { ...t, is_expanded: numericVal } : t))
    }, [])

    const del_it = useCallback((id) => {
        const current = dataListRef.current
        const toDelSet = collectSubtreeIds(current, id)
        setDtac(prev => prev.filter(t => !toDelSet.has(t.id)))
        if (uiStore.getState().selectedId === id) {
            uiStore.setState({ selectedId: null })
        }
    }, [uiStore])

    const handleToggleDetails = useCallback((id) => {
        uiStore.setState(prev => ({
            openDetailsIds: prev.openDetailsIds.includes(id)
                ? prev.openDetailsIds.filter(x => x !== id)
                : [...prev.openDetailsIds, id]
        }))
    }, [uiStore])

    const share_task = useCallback(async () => {
        alert("Sharing not available in Guest Mode")
        return { data: { message: "error", error: "Not available" } }
    }, [])

    const onSelect = useCallback((id) => {
        uiStore.setState(id === null ? { selectedId: null, pendingParentId: null } : { selectedId: id })
    }, [uiStore])

    const onSetPendingParent = useCallback((id) => {
        uiStore.setState({ pendingParentId: id })
    }, [uiStore])

    useEffect(() => {
        const handleKeyDown = (e) => {
            if (e.key === 'Escape') {
                if (showHelpRef.current) return
                setIsCreatingRoot(false)
                uiStore.setState({ pendingParentId: null })
                return
            }

            if (e.key === 'Enter') {
                if (showHelpRef.current) return
                const active = document.activeElement
                if (active && (['INPUT', 'TEXTAREA', 'BUTTON', 'SELECT', 'A'].includes(active.tagName) || active.isContentEditable)) return

                const { selectedId } = uiStore.getState()
                if (selectedId) {
                    uiStore.setState({ pendingParentId: selectedId })
                    setIsCreatingRoot(false)
                } else {
                    setIsCreatingRoot(true)
                    uiStore.setState({ pendingParentId: null })
                }
            }
        }

        window.addEventListener('keydown', handleKeyDown)
        return () => window.removeEventListener('keydown', handleKeyDown)
    }, [uiStore])

    const justDoneSet = useMemo(() => new Set(justDoneIds), [justDoneIds])

    const treeData = useMemo(
        () => buildTree(dataList, GUEST_PREFS.sort, GUEST_PREFS.moveDone, justDoneSet),
        [dataList, justDoneSet]
    )

    const commentApi = useMemo(() => {
        const guestAuthors = {
            [GUEST_USER.id]: { username: GUEST_USER.username, profile_pic: GUEST_USER.profile_pic },
            [GUEST_COLLABORATOR.id]: { username: GUEST_COLLABORATOR.username, profile_pic: GUEST_COLLABORATOR.profile_pic }
        }

        return {
            list: (taskId, before) => {
                const list = guestCommentsRef.current[taskId] || []
                const filtered = before != null
                    ? list.filter(c => Number(c.id) < Number(before))
                    : list
                const sorted = [...filtered].sort((a, b) => Number(a.id) - Number(b.id))
                const has_more = sorted.length > 20
                const data = sorted.slice(-20)
                const authors = {}
                for (const c of data) {
                    if (guestAuthors[c.user_id]) authors[c.user_id] = guestAuthors[c.user_id]
                }
                return Promise.resolve({ data, authors, has_more })
            },
            create: (taskId, body) => {
                const content = typeof body === 'string' ? body.trim() : ''
                if (!content || content.length > 4000 || content.includes('\0')) {
                    return Promise.reject(makeCommentError('Comments must contain 1 to 4000 characters.'))
                }
                const comment = {
                    id: nextCommentIdRef.current++,
                    user_id: GUEST_USER.id,
                    body: content,
                    created_at: new Date().toISOString(),
                    edited_at: null
                }
                const existing = guestCommentsRef.current[taskId] || []
                guestCommentsRef.current[taskId] = [...existing, comment]
                return Promise.resolve({ data: comment })
            },
            edit: (taskId, id, body) => {
                const content = typeof body === 'string' ? body.trim() : ''
                if (!content || content.length > 4000 || content.includes('\0')) {
                    return Promise.reject(makeCommentError('Comments must contain 1 to 4000 characters.'))
                }
                const existing = guestCommentsRef.current[taskId] || []
                const idx = existing.findIndex(c => c.id === id && c.user_id === GUEST_USER.id)
                if (idx === -1) return Promise.reject(makeCommentError('Comment not found'))
                const updated = {
                    ...existing[idx],
                    body: content,
                    edited_at: new Date().toISOString()
                }
                guestCommentsRef.current[taskId] = existing.map((c, i) => (i === idx ? updated : c))
                return Promise.resolve({ data: updated })
            },
            remove: (taskId, id) => {
                const existing = guestCommentsRef.current[taskId] || []
                const exists = existing.some(c => c.id === id && c.user_id === GUEST_USER.id)
                if (!exists) return Promise.reject(makeCommentError('Comment not found'))
                guestCommentsRef.current[taskId] = existing.filter(c => c.id !== id)
                return Promise.resolve({ message: 'success' })
            }
        }
    }, [])

    const ctxVal = useMemo(() => ({
        uiStore,
        onSelect,
        onSetPendingParent,
        submitCtx: add_task,
        onToggle: toggl_stat,
        onDel: del_it,
        onUpdate: update_details,
        onToggleExpanded: toggle_expanded,
        onDetailsToggle: handleToggleDetails,
        onShare: share_task,
        onRemoveContributor: undefined,
        commentApi,
        prefs: GUEST_PREFS,
        currentUser: GUEST_USER
    }), [
        uiStore,
        onSelect,
        onSetPendingParent,
        add_task,
        toggl_stat,
        del_it,
        update_details,
        toggle_expanded,
        handleToggleDetails,
        share_task,
        commentApi
    ])

    const handleRootSubmit = (e) => {
        e.preventDefault()
        const trimmed = rootInput.trim()
        if (!trimmed || isCreatingSubmittingRef.current) return

        isCreatingSubmittingRef.current = true
        setIsCreatingSubmitting(true)
        Promise.resolve(add_task(trimmed))
            .then(() => {
                setRootInput("")
            })
            .catch(() => {
                setIsCreatingRoot(true)
            })
            .finally(() => {
                isCreatingSubmittingRef.current = false
                setIsCreatingSubmitting(false)
            })
    }

    return (
        <TaskContext.Provider value={ctxVal}>
            <div className="main-layout" onClick={() => {
                const now = Date.now()
                const laps = now - lastTap.current

                if (laps < 300 && laps > 0 && isMobile) {
                    setIsCreatingRoot(true)
                } else {
                    uiStore.setState({ selectedId: null, pendingParentId: null })
                    setIsCreatingRoot(false)
                }

                lastTap.current = now
            }}>

                <div className="app-header" style={{ background: "#222" }}>
                    <div className="user-info">
                        <span className="user-greeting" style={{ color: "#f16a50" }}>GUEST MODE</span>
                    </div>
                    <div className="header-actions">
                        <button
                            type="button"
                            onClick={(e) => { e.stopPropagation(); setShowHelp(true) }}
                            title="Help guide"
                            aria-label="Help guide"
                            aria-expanded={showHelp}
                            className={`help-btn ${showHelp ? "active" : ""}`}
                        >
                            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                                <circle cx="12" cy="12" r="10"></circle>
                                <path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3"></path>
                                <line x1="12" y1="17" x2="12.01" y2="17"></line>
                            </svg>
                        </button>
                        <button onClick={onExit} className="logout-btn">Exit Guest Mode</button>
                    </div>
                </div>

                <div className="guest-tutorial-banner" onClick={e => e.stopPropagation()}>
                    <div className="guest-tutorial-copy">
                        <span className="guest-tutorial-icon" aria-hidden="true">
                            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                <circle cx="12" cy="12" r="10"></circle>
                                <polygon points="10 8 16 12 10 16 10 8" fill="currentColor" stroke="none"></polygon>
                            </svg>
                        </span>
                        <span>New to Tasky? Watch 6 short clips covering tasks, details, and shortcuts.</span>
                    </div>
                    <button
                        type="button"
                        className="tutorial-cta-btn"
                        onClick={(e) => { e.stopPropagation(); setShowHelp(true) }}
                    >
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                            <polygon points="6 4 20 12 6 20 6 4"></polygon>
                        </svg>
                        <span>Watch Tutorial</span>
                    </button>
                </div>

                {isCreatingRoot && (
                    <div className="new-project-wrap" onClick={e => e.stopPropagation()}>
                        <form onSubmit={handleRootSubmit}>
                            <input
                                autoFocus
                                placeholder="New Project..."
                                className="new-project-input"
                                value={rootInput}
                                readOnly={isCreatingSubmitting}
                                onChange={e => setRootInput(e.target.value)}
                                onBlur={() => {
                                    if (!isCreatingSubmittingRef.current) setIsCreatingRoot(false)
                                }}
                                onKeyDown={(e) => {
                                    if (e.key === 'Escape' && !isCreatingSubmittingRef.current) {
                                        setIsCreatingRoot(false)
                                    }
                                }}
                            />
                        </form>
                    </div>
                )}

                <div className="prj-list">
                    {treeData.map((node, index) => (
                        <div key={node.id} className="project-item">
                            <TaskTree
                                node={node}
                                isRoot={true}
                                isLast={index === treeData.length - 1}
                                canShare={false}
                            />
                        </div>
                    ))}

                    <div className="hints" style={{ marginTop: "50px" }}>
                        <div>* This is a temporary session. Changes are not saved.</div>
                        <div>* To see all the features, please sign in!</div>
                        <br />
                        {isMobile ? (
                            <>
                                <div>* Double tap background for new Project.</div>
                                <div>* Swipe Task to right to add subtask.</div>
                                <div>* Hold a task for menu.</div>
                                <div>* Hold a content in the details menu to edit it.</div>
                                <div>* Click task to show/hide its subtasks.</div>
                            </>
                        ) : (
                            <>
                                <div>* Click background + Enter to add new Project.</div>
                                <div>* Press Enter to add subtask to selected task.</div>
                                <div>* Hold a task for menu.</div>
                                <div>* Hold a content in the details menu to edit it.</div>
                                <div>* Click task to show/hide its subtasks.</div>
                            </>
                        )}
                    </div>
                </div>

                {showHelp && (
                    <Suspense fallback={null}>
                        <HelpModal
                            isMobile={isMobile}
                            onClose={() => setShowHelp(false)}
                        />
                    </Suspense>
                )}

            </div>
        </TaskContext.Provider>
    )
}

export default GuestPage
