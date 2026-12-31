import { useState, useEffect, useRef, useCallback, useMemo, useSyncExternalStore, memo, lazy, Suspense } from 'react'
import { useLongPress } from 'use-long-press'
import { useTaskContext } from '../context/TaskContext'

const TaskDetailsPanel = lazy(() => import('./TaskDetailsPanel'))

const MS_PER_DAY = 86400000
const EMPTY_CONTRIBUTORS = []
const NOOP_SUBSCRIBE = () => () => {}

const getTreeNodeClass = (depth, isRoot) => (
    isRoot
        ? "tree-node"
        : depth > 6
            ? "tree-node tree-node--nested tree-node--deep"
            : depth === 6
                ? "tree-node tree-node--nested tree-node--deep-mobile"
                : "tree-node tree-node--nested"
)

const parseLocalDate = (str) => {
    if (!str || typeof str !== 'string') return null
    const parts = str.split('-')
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

const getDaysLeft = (end_date) => {
    const endLocal = parseLocalDate(end_date)
    if (!endLocal) return null
    const now = new Date()
    const todayLocal = new Date(now.getFullYear(), now.getMonth(), now.getDate())
    return Math.round((endLocal - todayLocal) / MS_PER_DAY)
}

const formatDueLabel = (d) => {
    if (d === null || d === undefined) return ""
    if (d < -1) return `overdue by ${Math.abs(d)} days`
    if (d === -1) return "overdue by 1 day"
    if (d === 0) return "due today"
    if (d === 1) return "due tomorrow"
    return `due in ${d} days`
}

const getMinChildDate = (children) => {
    if (!children || children.length === 0) return null
    let minStr = null
    let minTime = Infinity

    const check = (list) => {
        for (const c of list) {
            if (c.is_done) continue
            if (c.end_date) {
                const parsed = parseLocalDate(c.end_date)
                if (parsed && parsed.getTime() < minTime) {
                    minTime = parsed.getTime()
                    minStr = c.end_date
                }
            }
            if (c.children) check(c.children)
        }
    }
    check(children)
    return minStr
}

const useNodeUiMask = (uiStore, nodeId, fallbackCtx) => {
    const subscribe = uiStore ? uiStore.subscribe : NOOP_SUBSCRIBE
    const getSnapshot = () => {
        if (uiStore) {
            const s = uiStore.getState()
            return (
                (s.selectedId === nodeId ? 1 : 0) |
                (s.pendingParentId === nodeId ? 2 : 0) |
                (s.openDetailsSet.has(nodeId) ? 4 : 0) |
                (s.reorderedSiblingSet.has(nodeId) ? 8 : 0)
            )
        }
        const openDetailsIds = fallbackCtx.openDetailsIds
        const reorderedSiblingIds = fallbackCtx.reorderedSiblingIds
        return (
            (fallbackCtx.selectedId === nodeId ? 1 : 0) |
            (fallbackCtx.pendingParentId === nodeId ? 2 : 0) |
            (openDetailsIds && openDetailsIds.includes(nodeId) ? 4 : 0) |
            (reorderedSiblingIds && reorderedSiblingIds.includes(nodeId) ? 8 : 0)
        )
    }
    return useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
}

const TaskTree = memo(function TaskTree({
    node,
    isRoot = false,
    isLast = false,
    ownerName,
    projectName,
    canShare = true,
    parentContributors = EMPTY_CONTRIBUTORS,
    depth = 0
}) {
    const ctx = useTaskContext()
    const {
        uiStore,
        onSelect,
        onSetPendingParent,
        submitCtx,
        onToggle,
        onDel,
        onUpdate,
        onToggleExpanded,
        onDetailsToggle,
        onShare,
        onRemoveContributor,
        commentApi,
        prefs,
        currentUser
    } = ctx

    const uiMask = useNodeUiMask(uiStore, node.id, ctx)
    const isSelected = (uiMask & 1) !== 0
    const showInput = (uiMask & 2) !== 0
    const detailsOpen = (uiMask & 4) !== 0
    const isReorderedSibling = (uiMask & 8) !== 0

    const canDelete = canShare || currentUser?.id === 0 || (currentUser && node.user_id === currentUser.id)

    const allContributors = useMemo(() => {
        const list = []
        const seen = new Set()
        const pushUnique = (c) => {
            if (!c || seen.has(c.id)) return
            seen.add(c.id)
            list.push(c)
        }

        if (currentUser) {
            pushUnique({ id: currentUser.id, username: currentUser.username, profile_pic: currentUser.profile_pic })
        }
        if (node.user_id && node.owner_name) {
            pushUnique({ id: node.user_id, username: node.owner_name })
        }
        if (parentContributors) {
            for (const c of parentContributors) pushUnique(c)
        }
        if (node.contributors) {
            for (const c of node.contributors) pushUnique(c)
        }
        return list
    }, [currentUser, node.user_id, node.owner_name, node.contributors, parentContributors])

    const [open, setOpen] = useState(node.is_expanded === 1)
    const [prevIsExpandedProp, setPrevIsExpandedProp] = useState(node.is_expanded)
    if (node.is_expanded !== prevIsExpandedProp) {
        setPrevIsExpandedProp(node.is_expanded)
        setOpen(node.is_expanded === 1)
    }

    const [newTsk, setNewTsk] = useState("")
    const [isSubmittingSub, setIsSubmittingSub] = useState(false)
    const submittingSubRef = useRef(false)

    const [renderDetails, setRenderDetails] = useState(detailsOpen)
    const [detailsExpanded, setDetailsExpanded] = useState(detailsOpen)
    if (detailsOpen && !renderDetails) {
        setRenderDetails(true)
    }
    if (!detailsOpen && detailsExpanded) {
        setDetailsExpanded(false)
    }

    const [renderChildren, setRenderChildren] = useState(open)
    const [childrenExpanded, setChildrenExpanded] = useState(open)
    if (open && !renderChildren) {
        setRenderChildren(true)
    }
    if (!open && childrenExpanded) {
        setChildrenExpanded(false)
    }

    const detailsTimerRef = useRef(null)
    const childrenTimerRef = useRef(null)

    const [editField, setEditField] = useState(null)
    const [editVal, setEditVal] = useState("")

    const isLongPress = useRef(false)

    const [isPressing, setIsPressing] = useState(false)
    const [pressTargetOpen, setPressTargetOpen] = useState(false)
    const [isJiggling, setIsJiggling] = useState(false)

    const [animateChars, setAnimateChars] = useState(false)
    const [wavePrimed, setWavePrimed] = useState(false)
    const [waveFrom, setWaveFrom] = useState({
        detailsOpen,
        isSelected,
        isDone: node.is_done
    })
    const [prevCharState, setPrevCharState] = useState({
        isPressing,
        detailsOpen,
        isSelected,
        isDone: node.is_done
    })

    const visualChanged =
        prevCharState.detailsOpen !== detailsOpen ||
        prevCharState.isSelected !== isSelected ||
        prevCharState.isDone !== node.is_done
    const pressStarted = !prevCharState.isPressing && isPressing

    if (pressStarted || visualChanged || prevCharState.isPressing !== isPressing) {
        const oldState = {
            detailsOpen: prevCharState.detailsOpen,
            isSelected: prevCharState.isSelected,
            isDone: prevCharState.isDone
        }
        setPrevCharState({
            isPressing,
            detailsOpen,
            isSelected,
            isDone: node.is_done
        })
        if ((pressStarted || visualChanged) && !animateChars) {
            setWaveFrom(oldState)
            setWavePrimed(false)
            setAnimateChars(true)
        }
    }

    const prevDetailsOpen = useRef(detailsOpen)
    const prevOpen = useRef(open)
    const prevPriority = useRef(node.priority)
    const prevIsDone = useRef(node.is_done)
    const hasContributors = Boolean(node.contributors && node.contributors.length > 0)
    const [displayContributors, setDisplayContributors] = useState(node.contributors || EMPTY_CONTRIBUTORS)
    const [prevContributorsProp, setPrevContributorsProp] = useState(node.contributors)
    if (node.contributors !== prevContributorsProp) {
        setPrevContributorsProp(node.contributors)
        if (hasContributors) {
            setDisplayContributors(node.contributors)
        }
    }
    const [swipeOffset, setSwipeOffset] = useState(0)
    const touchStartX = useRef(0)
    const touchStartY = useRef(0)
    const isSwiping = useRef(false)
    const swipeRafRef = useRef(null)
    const latestSwipeDeltaRef = useRef(0)
    const subtaskInputRef = useRef(null)
    const swipeJiggleTimerRef = useRef(null)

    const start_edit = useCallback((field, val) => {
        setEditField(field)
        setEditVal(val)
    }, [])

    useEffect(() => {
        if (!animateChars || wavePrimed) return
        let innerRaf = null
        const outerRaf = requestAnimationFrame(() => {
            innerRaf = requestAnimationFrame(() => {
                setWavePrimed(true)
            })
        })
        return () => {
            cancelAnimationFrame(outerRaf)
            if (innerRaf !== null) cancelAnimationFrame(innerRaf)
        }
    }, [animateChars, wavePrimed])

    useEffect(() => {
        if (!animateChars || !wavePrimed || isPressing) return
        const timer = setTimeout(() => {
            setAnimateChars(false)
            setWavePrimed(false)
        }, prefs.holdDelay + 200)
        return () => clearTimeout(timer)
    }, [animateChars, wavePrimed, isPressing, prefs.holdDelay])

    useEffect(() => {
        if (detailsOpen) {
            if (detailsExpanded) return
            const rafId = requestAnimationFrame(() => setDetailsExpanded(true))
            return () => cancelAnimationFrame(rafId)
        }
        if (!renderDetails) return
        detailsTimerRef.current = setTimeout(() => {
            setRenderDetails(false)
            detailsTimerRef.current = null
        }, 350)
        return () => {
            if (detailsTimerRef.current) {
                clearTimeout(detailsTimerRef.current)
                detailsTimerRef.current = null
            }
        }
    }, [detailsOpen, detailsExpanded, renderDetails])

    useEffect(() => {
        if (open) {
            if (childrenExpanded) return
            const rafId = requestAnimationFrame(() => setChildrenExpanded(true))
            return () => cancelAnimationFrame(rafId)
        }
        if (!renderChildren) return
        childrenTimerRef.current = setTimeout(() => {
            setRenderChildren(false)
            childrenTimerRef.current = null
        }, 350)
        return () => {
            if (childrenTimerRef.current) {
                clearTimeout(childrenTimerRef.current)
                childrenTimerRef.current = null
            }
        }
    }, [open, childrenExpanded, renderChildren])

    useEffect(() => {
        const justClosedDetails = prevDetailsOpen.current && !detailsOpen

        const hasChildren = node.children && node.children.length > 0
        const justClosedSubs = prevOpen.current && !open && hasChildren

        const priorityChanged = prevPriority.current !== node.priority && prevPriority.current !== undefined
        const doneChanged = prevIsDone.current !== node.is_done && prevIsDone.current !== undefined

        let startTimer = null
        let endTimer = null
        if ((justClosedDetails || justClosedSubs || priorityChanged || doneChanged) && prefs.enableJiggle) {
            startTimer = setTimeout(() => {
                setIsJiggling(true)
                endTimer = setTimeout(() => setIsJiggling(false), 200)
            }, priorityChanged || doneChanged ? 50 : 300)
        }
        prevDetailsOpen.current = detailsOpen
        prevOpen.current = open
        prevPriority.current = node.priority
        prevIsDone.current = node.is_done

        return () => {
            if (startTimer) clearTimeout(startTimer)
            if (endTimer) clearTimeout(endTimer)
        }
    }, [detailsOpen, open, node.children, node.priority, node.is_done, prefs.enableJiggle])

    useEffect(() => {
        let startTimer = null
        let endTimer = null
        if (isReorderedSibling && prefs.enableJiggle) {
            startTimer = setTimeout(() => {
                setIsJiggling(true)
                endTimer = setTimeout(() => setIsJiggling(false), 200)
            }, 100)
        }
        return () => {
            if (startTimer) clearTimeout(startTimer)
            if (endTimer) clearTimeout(endTimer)
        }
    }, [isReorderedSibling, prefs.enableJiggle])

    useEffect(() => {
        if (hasContributors || displayContributors.length === 0) return
        const clearTimer = setTimeout(() => setDisplayContributors(EMPTY_CONTRIBUTORS), 300)
        return () => clearTimeout(clearTimer)
    }, [hasContributors, displayContributors.length])

    useEffect(() => {
        let focusTimer = null
        if (showInput && subtaskInputRef.current) {
            focusTimer = setTimeout(() => subtaskInputRef.current?.focus(), 100)
        }
        return () => {
            if (focusTimer) clearTimeout(focusTimer)
        }
    }, [showInput])

    useEffect(() => {
        return () => {
            if (swipeJiggleTimerRef.current) clearTimeout(swipeJiggleTimerRef.current)
            if (swipeRafRef.current !== null) {
                cancelAnimationFrame(swipeRafRef.current)
                swipeRafRef.current = null
            }
        }
    }, [])

    const handleTouchStart = (e) => {
        touchStartX.current = e.touches[0].clientX
        touchStartY.current = e.touches[0].clientY
        latestSwipeDeltaRef.current = 0
        isSwiping.current = false
    }

    const handleTouchMove = (e) => {
        const deltaX = e.touches[0].clientX - touchStartX.current
        const deltaY = e.touches[0].clientY - touchStartY.current

        if (!isSwiping.current && Math.abs(deltaX) > Math.abs(deltaY) && Math.abs(deltaX) > 10) {
            isSwiping.current = true
        }

        if (isSwiping.current && deltaX > 0) {
            latestSwipeDeltaRef.current = Math.min(deltaX, 100)
            if (swipeRafRef.current === null) {
                swipeRafRef.current = requestAnimationFrame(() => {
                    swipeRafRef.current = null
                    if (isSwiping.current) {
                        setSwipeOffset(latestSwipeDeltaRef.current)
                    }
                })
            }
        }
    }

    const handleTouchEnd = () => {
        if (swipeRafRef.current !== null) {
            cancelAnimationFrame(swipeRafRef.current)
            swipeRafRef.current = null
        }
        if (Math.max(swipeOffset, latestSwipeDeltaRef.current) > 80 && onSetPendingParent) {
            onSelect(node.id)
            onSetPendingParent(node.id)
            setIsJiggling(true)
            if (swipeJiggleTimerRef.current) clearTimeout(swipeJiggleTimerRef.current)
            swipeJiggleTimerRef.current = setTimeout(() => {
                setIsJiggling(false)
                swipeJiggleTimerRef.current = null
            }, 400)
        }
        latestSwipeDeltaRef.current = 0
        setSwipeOffset(0)
        isSwiping.current = false
    }

    const bind = useLongPress(() => {
        if (onDetailsToggle) onDetailsToggle(node.id)
        isLongPress.current = true
    }, {
        onStart: () => {
            isLongPress.current = false
            setPressTargetOpen(!detailsOpen)
            onSelect(node.id)
            setIsPressing(true)
        },
        onFinish: () => setIsPressing(false),
        onCancel: () => setIsPressing(false),
        threshold: prefs.holdDelay,
        cancelOnMovement: true
    })

    const handle_add_sub = () => {
        const trimmed = newTsk.trim()
        if (!trimmed || submittingSubRef.current) return
        submittingSubRef.current = true
        setIsSubmittingSub(true)
        Promise.resolve(submitCtx(trimmed, node.id))
            .then(() => {
                setNewTsk("")
                setOpen(true)
            })
            .catch(() => {
                // Keep newTsk and input open on failure so the user can retry
            })
            .finally(() => {
                submittingSubRef.current = false
                setIsSubmittingSub(false)
            })
    }

    const save_edit = useCallback((overrideVal) => {
        const nextVal = typeof overrideVal === 'string' ? overrideVal : editVal
        if (editField && nextVal !== node[editField]) {
            onUpdate(node.id, editField, nextVal)
        }
        setEditField(null)
    }, [editField, editVal, node, onUpdate])

    const cancel_edit = useCallback(() => {
        setEditField(null)
    }, [])

    const treeNodeClass = getTreeNodeClass(depth, isRoot)
    const subtaskNodeClass = getTreeNodeClass(depth + 1, false)
    const hasExpandedChildren = Boolean(node.children && node.children.length > 0 && open)

    const taskDaysLeft = useMemo(
        () => (!node.is_done && node.end_date) ? getDaysLeft(node.end_date) : null,
        [node.is_done, node.end_date]
    )

    const subDueDaysLeft = useMemo(() => {
        if (open || !node.children || node.children.length === 0) return null
        const childDate = getMinChildDate(node.children)
        if (!childDate) return null
        return getDaysLeft(childDate)
    }, [open, node.children])

    return (
        <div className={treeNodeClass}>

            {!isRoot && (
                <>
                    {!isLast && (
                        <div className="tree-line" aria-hidden="true" />
                    )}
                    <div className="tree-connector" aria-hidden="true" />
                </>
            )}

            <div className="node-content" style={{ position: "relative", maxWidth: "100%", minWidth: 0 }}>

                <div
                    {...bind()}
                    onTouchStart={handleTouchStart}
                    onTouchMove={handleTouchMove}
                    onTouchEnd={handleTouchEnd}
                    className={isJiggling ? "impact-jiggle" : ""}
                    onClick={(e) => {
                        e.stopPropagation()

                        if (isLongPress.current) {
                            isLongPress.current = false
                            return
                        }

                        onSelect(node.id)

                        const newState = !open
                        setOpen(newState)
                        if (onToggleExpanded) onToggleExpanded(node.id, newState ? 1 : 0)
                    }}
                    style={{
                        padding: "4px 0",
                        background: "transparent",
                        width: "fit-content",
                        maxWidth: "100%",
                        minWidth: 0,
                        cursor: "pointer",
                        transform: `translateX(${swipeOffset}px)`,
                        transition: swipeOffset === 0 ? "transform 200ms ease-out" : "none",
                        touchAction: "pan-y",
                        willChange: swipeOffset > 0 ? "transform" : "auto"
                    }}
                >
                    <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap", maxWidth: "100%", minWidth: 0 }}>
                        {ownerName && (
                            <span style={{ color: "#888", fontSize: "0.8em", marginRight: "-4px" }}>
                                {ownerName}{projectName ? ` / ${projectName}` : ""}:
                            </span>
                        )}
                        {editField === 'name' ? (
                            <input
                                value={editVal} onChange={e => setEditVal(e.target.value)}
                                onBlur={save_edit} onKeyDown={e => e.key === 'Enter' && save_edit()}
                                autoFocus
                                style={{
                                    background: "transparent",
                                    color: isSelected ? "#fff" : (node.is_done ? "#666" : "wheat"),
                                    border: "none",
                                    outline: "none",
                                    fontFamily: "inherit",
                                    fontSize: "inherit",
                                    fontWeight: isSelected ? "bold" : "normal",
                                    width: `${Math.max(editVal.length, 1)}ch`,
                                    maxWidth: "100%",
                                    padding: 0,
                                    margin: 0
                                }}
                            />
                        ) : (() => {
                            const isAssignedToMe = currentUser && node.assigned_to && node.assigned_to.split(', ').includes(currentUser.username)
                            const showWave = isAssignedToMe && !detailsOpen && !node.is_done

                            if (!animateChars) {
                                return (
                                    <span
                                        className={showWave ? "assigned-wave" : ""}
                                        style={{
                                            userSelect: "none",
                                            WebkitUserSelect: "none",
                                            MozUserSelect: "none",
                                            msUserSelect: "none",
                                            whiteSpace: "pre-wrap",
                                            overflowWrap: "anywhere",
                                            wordBreak: "break-word",
                                            maxWidth: "100%",
                                            minWidth: 0,
                                            color: detailsOpen ? "#f16a50" : (node.is_done ? "#666" : (isSelected ? "#fff" : "wheat")),
                                            fontWeight: isSelected ? "bold" : "normal",
                                            textDecoration: "line-through",
                                            textDecorationColor: node.is_done ? "currentColor" : "transparent"
                                        }}>
                                        {node.name}
                                    </span>
                                )
                            }

                            const showOrange = wavePrimed
                                ? (isPressing ? pressTargetOpen : detailsOpen)
                                : waveFrom.detailsOpen
                            const charSelected = wavePrimed ? isSelected : waveFrom.isSelected
                            const charDone = wavePrimed ? node.is_done : waveFrom.isDone
                            const useLtr = showOrange || (charSelected && !(wavePrimed ? detailsOpen : waveFrom.detailsOpen)) || charDone

                            const totalDuration = prefs.holdDelay
                            const charTransition = 150
                            const delayStep = node.name.length > 1
                                ? (totalDuration - charTransition) / (node.name.length - 1)
                                : 0

                            return (
                                <span
                                    className={showWave ? "assigned-wave" : ""}
                                    style={{
                                        userSelect: "none",
                                        WebkitUserSelect: "none",
                                        MozUserSelect: "none",
                                        msUserSelect: "none",
                                        whiteSpace: "pre-wrap",
                                        overflowWrap: "anywhere",
                                        wordBreak: "break-word",
                                        maxWidth: "100%",
                                        minWidth: 0
                                    }}>
                                    {node.name.split('').map((char, i) => (
                                        <span key={i} style={{
                                            color: showOrange ? "#f16a50" : (charDone ? "#666" : (charSelected ? "#fff" : "wheat")),
                                            fontWeight: charSelected ? "bold" : "normal",
                                            textDecoration: "line-through",
                                            textDecorationColor: charDone ? "currentColor" : "transparent",
                                            transition: `color ${charTransition}ms ease-out, text-decoration-color ${charTransition}ms ease-out`,
                                            transitionDelay: useLtr ? `${i * delayStep}ms` : `${(node.name.length - 1 - i) * delayStep}ms`,
                                            display: "inline-block"
                                        }}>
                                            {char}
                                        </span>
                                    ))}
                                </span>
                            )
                        })()}

                        <div
                            style={{
                                display: "flex",
                                marginLeft: hasContributors ? "4px" : "0px",
                                alignItems: "center",
                                cursor: "default",
                                opacity: hasContributors ? 1 : 0,
                                maxWidth: hasContributors ? "200px" : "0px",
                                transform: hasContributors ? "scale(1)" : "scale(0.8)",
                                transition: "opacity 300ms ease-out, transform 300ms ease-out, max-width 300ms ease-out, margin-left 300ms ease-out",
                                overflow: "hidden",
                                height: "24px"
                            }}
                            title={node.contributors ? node.contributors.map(c => c.username).join(', ') : ""}
                        >
                            {displayContributors.slice(0, 4).map((c, i) => (
                                <div key={i} style={{
                                    width: "20px",
                                    height: "20px",
                                    borderRadius: "50%",
                                    overflow: "hidden",
                                    border: "2px solid #333",
                                    outline: "1px solid #111",
                                    marginLeft: i === 0 ? "0px" : "-8px",
                                    zIndex: 4 - i,
                                    flexShrink: 0
                                }}>
                                    {c.profile_pic ?
                                        <img
                                            src={c.profile_pic}
                                            alt=""
                                            width="20"
                                            height="20"
                                            loading="lazy"
                                            decoding="async"
                                            style={{ width: "100%", height: "100%", objectFit: "cover" }}
                                        />
                                        : <div style={{ width: "100%", height: "100%", background: "#333" }} />
                                    }
                                </div>
                            ))}
                            {displayContributors.length > 4 && <span style={{ fontSize: "10px", color: "#666", marginLeft: "4px", whiteSpace: "nowrap" }}>+{displayContributors.length - 4}</span>}
                        </div>

                        {taskDaysLeft !== null && (
                            <span style={{
                                fontSize: "0.75em",
                                color: taskDaysLeft < 0 ? "#f55" : "#666",
                                marginLeft: "8px",
                                marginRight: node.children && node.children.length > 0 ? "0px" : "8px"
                            }}>
                                {formatDueLabel(taskDaysLeft)}
                            </span>
                        )}

                        {subDueDaysLeft !== null && (
                            <span style={{
                                fontSize: "0.75em",
                                color: subDueDaysLeft < 0 ? "#f55" : "#888",
                                marginLeft: "8px",
                                fontStyle: "italic",
                                marginRight: "8px"
                            }}>
                                (sub: {formatDueLabel(subDueDaysLeft)})
                            </span>
                        )}

                        {node.children && node.children.length > 0 && (
                            <div style={{
                                width: open ? "0px" : "4px",
                                height: "4px",
                                borderRadius: "50%",
                                backgroundColor: "wheat",
                                opacity: open ? 0 : 0.6,
                                marginLeft: open ? "0px" : "8px",
                                transform: open ? "translateX(-10px)" : "translateX(0)",
                                transition: "opacity 300ms ease-out, transform 300ms ease-out, width 300ms ease-out, margin-left 300ms ease-out",
                                overflow: "hidden",
                                flexShrink: 0,
                                position: "relative",
                                top: "1.5px"
                            }} />
                        )}

                        {detailsOpen && (
                            <div style={{ display: "flex", flexWrap: "wrap", gap: "2px", marginLeft: "10px" }}>
                                <button onClick={(e) => { e.stopPropagation(); onToggle(node.id, node.is_done ? 0 : 1) }} style={{ background: "transparent", color: "#888", fontSize: "12px" }}>[{node.is_done ? "undone" : "done"}]</button>
                                <button onClick={(e) => { e.stopPropagation(); start_edit('name', node.name) }} style={{ background: "transparent", color: "#666", fontSize: "12px" }}>[rename]</button>
                                {canDelete && (
                                    <button onClick={(e) => { e.stopPropagation(); if (window.confirm("Delete this task and its subtasks?")) onDel(node.id) }} style={{ background: "transparent", color: "#f55", fontSize: "12px" }}>[delete]</button>
                                )}
                            </div>
                        )}

                    </div>
                </div>

                <div style={{
                    display: "grid",
                    gridTemplateRows: detailsOpen && detailsExpanded ? "1fr" : "0fr",
                    transition: "grid-template-rows 350ms ease-in-out"
                }}>
                    <div style={{ overflow: "hidden" }}>
                        {renderDetails && (
                            <Suspense fallback={null}>
                                <TaskDetailsPanel
                                    node={node}
                                    allContributors={allContributors}
                                    parentContributors={parentContributors}
                                    canShare={canShare}
                                    holdDelay={prefs.holdDelay}
                                    onShare={onShare}
                                    onRemoveContributor={onRemoveContributor}
                                    currentUser={currentUser}
                                    commentApi={commentApi}
                                    editField={editField}
                                    editVal={editVal}
                                    setEditVal={setEditVal}
                                    startEdit={start_edit}
                                    saveEdit={save_edit}
                                    cancelEdit={cancel_edit}
                                />
                            </Suspense>
                        )}
                    </div>
                </div>
            </div>

            {showInput && (
                <div className={`${subtaskNodeClass} tree-subtask-row`}>
                    {hasExpandedChildren && (
                        <div className="tree-line" aria-hidden="true" />
                    )}
                    <div className="tree-connector" aria-hidden="true" />

                    <form onSubmit={e => { e.preventDefault(); handle_add_sub(); }} className="tree-subtask-form">
                        <input
                            ref={subtaskInputRef}
                            autoFocus
                            placeholder="Subtask..."
                            value={newTsk}
                            readOnly={isSubmittingSub}
                            onChange={e => setNewTsk(e.target.value)}
                            onBlur={() => {
                                if (submittingSubRef.current) return
                                setNewTsk("")
                                onSelect(null)
                            }}
                            onKeyDown={e => {
                                if (e.key === 'Escape' && !submittingSubRef.current) onSelect(null)
                            }}
                            style={{
                                background: "transparent",
                                borderBottom: "1px solid #f16a50",
                                color: "wheat",
                                width: "min(200px, 100%)",
                                maxWidth: "100%",
                                fontSize: "inherit",
                                fontFamily: "inherit",
                                opacity: isSubmittingSub ? 0.6 : 1
                            }}
                        />
                    </form>
                </div>
            )}

            {node.children && node.children.length > 0 && (
                <div style={{
                    display: "grid",
                    gridTemplateRows: open && childrenExpanded ? "1fr" : "0fr",
                    transition: "grid-template-rows 350ms ease-in-out"
                }}>
                    <div style={{ overflow: "hidden" }}>
                        {renderChildren && node.children.map((child, index) => (
                            <TaskTree
                                key={child.id}
                                node={child}
                                isLast={index === node.children.length - 1}
                                canShare={canShare}
                                parentContributors={allContributors}
                                depth={depth + 1}
                            />
                        ))}
                    </div>
                </div>
            )}

        </div>
    )
})

export default TaskTree
