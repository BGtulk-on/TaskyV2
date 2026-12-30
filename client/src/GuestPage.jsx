import { useState, useEffect, useRef, useMemo, useCallback } from 'react'
import TaskTree from './components/TaskTree'
import TaskContext from './context/TaskContext'
import { parseLocalDate, formatIsoLocal } from './utils/dates'
import './App.css'

const GUEST_USER = { id: 0, username: "Guest", profile_pic: null }
const GUEST_PREFS = {
    sort: "newest",
    moveDone: false,
    autoNewTask: true,
    holdDelay: 500,
    enableJiggle: true,
    autoAssign: false
}

function getInitialDemoTasks() {
    const today = new Date()
    const in3Days = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 3)
    const in7Days = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 7)
    const date3 = formatIsoLocal(in3Days)
    const date7 = formatIsoLocal(in7Days)

    return [
        { id: 1, name: "Welcome to Tasky", description: "This is a guest mode demo.", is_done: 0, is_expanded: 1, parent_id: null, priority: "High", assigned_to: "Guest", end_date: date7, children: [] },
        { id: 2, name: "Try clicking a task", description: "Click to select, hold to open details", is_done: 0, is_expanded: 1, parent_id: 1, priority: "Medium", assigned_to: "Guest", children: [] },
        { id: 3, name: "Add subtasks with Enter", description: "Press Enter when task is selected", is_done: 0, is_expanded: 1, parent_id: 1, priority: "", assigned_to: "", children: [] },
        { id: 4, name: "Mark as done", description: "Hold the task to open details and click [done]", is_done: 1, is_expanded: 0, parent_id: 1, priority: "Low", assigned_to: "", children: [] },

        { id: 5, name: "My Project", description: "A sample project", is_done: 0, is_expanded: 1, parent_id: null, priority: "Medium", assigned_to: "", children: [] },
        { id: 6, name: "Design Phase", description: "UI/UX design work", is_done: 0, is_expanded: 1, parent_id: 5, priority: "High", assigned_to: "Guest", end_date: date3, children: [] },
        { id: 7, name: "Create wireframes", description: "", is_done: 1, is_expanded: 0, parent_id: 6, priority: "High", assigned_to: "", children: [] },
        { id: 8, name: "Design mockups", description: "", is_done: 0, is_expanded: 0, parent_id: 6, priority: "Medium", assigned_to: "Guest", children: [] },
        { id: 9, name: "Development Phase", description: "Build the app", is_done: 0, is_expanded: 1, parent_id: 5, priority: "", assigned_to: "", children: [] },
        { id: 10, name: "Setup project", description: "", is_done: 1, is_expanded: 0, parent_id: 9, priority: "High", assigned_to: "", children: [] },
        { id: 11, name: "Build components", description: "", is_done: 0, is_expanded: 0, parent_id: 9, priority: "Medium", assigned_to: "Guest", children: [] },
        { id: 12, name: "Testing", description: "", is_done: 0, is_expanded: 0, parent_id: 9, priority: "Low", assigned_to: "", children: [] },

        { id: 13, name: "Low Priority Tasks", description: "Things to do later", is_done: 0, is_expanded: 1, parent_id: null, priority: "Low", assigned_to: "", children: [] },
        { id: 14, name: "Review documentation", description: "", is_done: 0, is_expanded: 0, parent_id: 13, priority: "", assigned_to: "", children: [] },
        { id: 15, name: "Cleanup old files", description: "", is_done: 0, is_expanded: 0, parent_id: 13, priority: "", assigned_to: "", children: [] },
    ]
}

function buildTree(items, sort, moveDone, justDoneIds) {
    const priorityOrder = { 'High': 0, 'Medium': 1, 'Low': 2 }
    const lookup = {}
    const entries = items.map(item => ({ ...item, children: [] }))
    const rootItems = []

    for (const item of entries) {
        lookup[item.id] = item
    }

    for (const item of entries) {
        if (item.parent_id && lookup[item.parent_id]) {
            lookup[item.parent_id].children.push(item)
        } else {
            rootItems.push(item)
        }
    }

    const sortFn = (a, b) => {
        let pA = 0
        let pB = 0

        if (moveDone) {
            if (a.is_done && !justDoneIds.includes(a.id)) pA = 1
            if (b.is_done && !justDoneIds.includes(b.id)) pB = 1
        }

        if (pA !== pB) return pA - pB

        const prioA = priorityOrder[a.priority] ?? 3
        const prioB = priorityOrder[b.priority] ?? 3
        if (prioA !== prioB) return prioA - prioB

        if (sort === 'newest') {
            return b.id - a.id
        }

        if (sort === 'due_closest') {
            if (!a.end_date && !b.end_date) return 0
            if (!a.end_date) return 1
            if (!b.end_date) return -1
            const dateA = parseLocalDate(a.end_date)
            const dateB = parseLocalDate(b.end_date)
            if (!dateA && !dateB) return 0
            if (!dateA) return 1
            if (!dateB) return -1
            return dateA - dateB
        }

        return 0
    }

    const recursiveSort = (list) => {
        list.sort(sortFn)
        list.forEach(node => {
            if (node.children.length > 0) {
                recursiveSort(node.children)
            }
        })
        return list
    }

    return recursiveSort(rootItems)
}

function GuestPage({ onExit }) {
    const [dataList, setDtac] = useState(getInitialDemoTasks)
    const [selectedId, setSelectedId] = useState(null)
    const [pendingParentId, setPendingParentId] = useState(null)
    const [openDetailsIds, setOpenDetailsIds] = useState([])
    const [reorderedSiblingIds, setReorderedSiblingIds] = useState([])
    const [justDoneIds, setJustDoneIds] = useState([])
    const [isCreatingRoot, setIsCreatingRoot] = useState(false)
    const [rootInput, setRootInput] = useState("")
    const [isCreatingSubmitting, setIsCreatingSubmitting] = useState(false)
    const [isMobile, setIsMobile] = useState(() =>
        typeof window !== 'undefined' ? window.matchMedia('(max-width: 768px)').matches : false
    )

    const dataListRef = useRef(dataList)
    const selectedIdRef = useRef(selectedId)
    const lastTap = useRef(0)
    const reorderTimerRef = useRef(null)
    const isCreatingSubmittingRef = useRef(false)

    useEffect(() => {
        dataListRef.current = dataList
    }, [dataList])

    useEffect(() => {
        selectedIdRef.current = selectedId
    }, [selectedId])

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
                setPendingParentId(parent_id)
            } else {
                setIsCreatingRoot(true)
            }
        } else {
            setPendingParentId(null)
            setIsCreatingRoot(false)
        }

        return Promise.resolve({ data: { message: 'success', id: newId, data: newT } })
    }, [])

    const triggerReorder = useCallback((id) => {
        const current = dataListRef.current
        const task = current.find(t => t.id === id)
        const siblings = current.filter(t => t.parent_id === task?.parent_id && t.id !== id).map(t => t.id)
        setReorderedSiblingIds(siblings)
        if (reorderTimerRef.current) clearTimeout(reorderTimerRef.current)
        reorderTimerRef.current = setTimeout(() => setReorderedSiblingIds([]), 400)
    }, [])

    const toggl_stat = useCallback((id, status) => {
        const numericStatus = status ? 1 : 0
        triggerReorder(id)

        if (numericStatus) {
            setJustDoneIds(prev => (prev.includes(id) ? prev : [...prev, id]))
        } else {
            setJustDoneIds(prev => prev.filter(x => x !== id))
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
        const toDel = [id]
        const findChildren = (pid) => {
            current.filter(t => t.parent_id === pid).forEach(c => {
                toDel.push(c.id)
                findChildren(c.id)
            })
        }
        findChildren(id)
        setDtac(prev => prev.filter(t => !toDel.includes(t.id)))
        if (selectedIdRef.current === id) setSelectedId(null)
    }, [])

    const handleToggleDetails = useCallback((id) => {
        setOpenDetailsIds(prev => prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id])
    }, [])

    const share_task = useCallback(async () => {
        alert("Sharing not available in Guest Mode")
        return { data: { message: "error", error: "Not available" } }
    }, [])

    const onSelect = useCallback((id) => {
        setSelectedId(id)
        if (id === null) setPendingParentId(null)
    }, [])

    const onSetPendingParent = useCallback((id) => {
        setPendingParentId(id)
    }, [])

    useEffect(() => {
        const handleKeyDown = (e) => {
            if (e.key === 'Escape') {
                setIsCreatingRoot(false)
                setPendingParentId(null)
                return
            }

            if (e.key === 'Enter') {
                if (['INPUT', 'TEXTAREA'].includes(document.activeElement.tagName)) return

                if (selectedId) {
                    setPendingParentId(selectedId)
                    setIsCreatingRoot(false)
                } else {
                    setIsCreatingRoot(true)
                    setPendingParentId(null)
                }
            }
        }

        window.addEventListener('keydown', handleKeyDown)
        return () => window.removeEventListener('keydown', handleKeyDown)
    }, [selectedId])

    const treeData = useMemo(
        () => buildTree(dataList, GUEST_PREFS.sort, GUEST_PREFS.moveDone, justDoneIds),
        [dataList, justDoneIds]
    )

    const ctxVal = useMemo(() => ({
        selectedId,
        pendingParentId,
        onSelect,
        onSetPendingParent,
        submitCtx: add_task,
        onToggle: toggl_stat,
        onDel: del_it,
        onUpdate: update_details,
        onToggleExpanded: toggle_expanded,
        openDetailsIds,
        onDetailsToggle: handleToggleDetails,
        onShare: share_task,
        onRemoveContributor: undefined,
        prefs: GUEST_PREFS,
        currentUser: GUEST_USER,
        reorderedSiblingIds
    }), [
        selectedId,
        pendingParentId,
        onSelect,
        onSetPendingParent,
        add_task,
        toggl_stat,
        del_it,
        update_details,
        toggle_expanded,
        openDetailsIds,
        handleToggleDetails,
        share_task,
        reorderedSiblingIds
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
                    setSelectedId(null)
                    setPendingParentId(null)
                    setIsCreatingRoot(false)
                }

                lastTap.current = now
            }}>

                <div className="app-header" style={{ background: "#222" }}>
                    <div className="user-info">
                        <span className="user-greeting" style={{ color: "#f16a50" }}>GUEST MODE</span>
                    </div>
                    <div className="header-actions">
                        <button onClick={onExit} className="logout-btn">Exit Guest Mode</button>
                    </div>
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

            </div>
        </TaskContext.Provider>
    )
}

export default GuestPage
