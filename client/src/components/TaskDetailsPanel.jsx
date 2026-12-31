import { useState, useCallback, memo, lazy, Suspense } from 'react'
import { useLongPress } from 'use-long-press'

const ReactMarkdown = lazy(() => import('react-markdown'))

const EMPTY_CONTRIBUTORS = []

const formatDate = (val) => {
    if (!val) return "_"
    const p = val.split('-')
    if (p.length === 3 && p[0].length === 4) {
        return `${p[1]}/${p[2]}/${p[0]}`
    }
    return val
}

function TaskDetailsPanel({
    node,
    allContributors,
    parentContributors,
    canShare,
    holdDelay,
    onShare,
    onRemoveContributor,
    editField,
    editVal,
    setEditVal,
    startEdit,
    saveEdit
}) {
    const [pressingField, setPressingField] = useState(null)
    const [contribInput, setContribInput] = useState("")

    const contributors = node.contributors || EMPTY_CONTRIBUTORS

    const lpConfig = (field) => ({
        threshold: holdDelay,
        cancelOnMovement: true,
        onStart: () => setPressingField(field),
        onFinish: () => setPressingField(null),
        onCancel: () => setPressingField(null)
    })

    const bindDesc = useLongPress(() => startEdit('description', node.description), lpConfig('description'))
    const bindStart = useLongPress(() => startEdit('start_date', node.start_date), lpConfig('start_date'))
    const bindEnd = useLongPress(() => startEdit('end_date', node.end_date), lpConfig('end_date'))
    const bindAssigned = useLongPress(() => startEdit('assigned_to', node.assigned_to), lpConfig('assigned_to'))
    const bindLinks = useLongPress(() => startEdit('links', node.links), lpConfig('links'))
    const bindNotes = useLongPress(() => startEdit('notes', node.notes), lpConfig('notes'))
    const bindPriority = useLongPress(() => startEdit('priority', node.priority || ''), lpConfig('priority'))

    const handleAddContrib = useCallback(() => {
        if (!contribInput) return

        if (parentContributors.some(c => c.username === contribInput)) {
            alert("User is already a contributor on a parent task")
            return
        }

        if (contributors.some(c => c.username === contribInput)) {
            alert("User already added as contributor")
            return
        }

        onShare(node.id, contribInput).then(res => {
            if (res.data.message === 'success') {
                setContribInput("")
            } else {
                alert(res.data.error || res.data.message)
            }
        }).catch(err => {
            alert(err.response?.data?.error || "Error adding contributor")
        })
    }, [contribInput, parentContributors, contributors, onShare, node.id])

    const handleRemContrib = useCallback((uid) => {
        if (onRemoveContributor) {
            onRemoveContributor(node.id, uid)
        }
    }, [onRemoveContributor, node.id])

    return (
        <div style={{
            marginLeft: "16px",
            marginTop: "8px",
            fontSize: "0.9em",
            color: "#aaa",
            borderLeft: "2px solid #333",
            paddingLeft: "16px",
            maxWidth: "min(500px, 100%)",
            overflowWrap: "anywhere",
            boxSizing: "border-box",
            position: "relative"
        }}>

            <div
                {...(!editField && bindDesc())}
                style={{
                    marginBottom: "8px",
                    cursor: "pointer",
                    padding: "8px",
                    borderRadius: "4px",
                    transition: `background-color ${holdDelay}ms ease-out`,
                    backgroundColor: pressingField === 'description' ? "rgba(241, 106, 80, 0.1)" : "transparent"
                }}>
                {editField === 'description' ?
                    <textarea
                        value={editVal}
                        onChange={e => setEditVal(e.target.value)}
                        onBlur={saveEdit}
                        autoFocus
                        style={{
                            background: "transparent",
                            color: "inherit",
                            border: "none",
                            outline: "none",
                            width: "100%",
                            fontFamily: "inherit",
                            fontSize: "inherit",
                            resize: "vertical",
                            minHeight: "60px"
                        }}
                    />
                    : (
                        <div style={{
                            transition: `color ${holdDelay}ms ease-out`,
                            color: pressingField === 'description' ? "#f16a50" : "inherit",
                            whiteSpace: "pre-wrap"
                        }} className="markdown-desc">
                            {node.description ? (
                                <Suspense fallback={<span>{node.description}</span>}>
                                    <ReactMarkdown>{node.description}</ReactMarkdown>
                                </Suspense>
                            ) : "Add description..."}
                        </div>
                    )}
            </div>

            <div
                {...(!editField && bindStart())}
                style={{
                    padding: "8px",
                    borderRadius: "4px",
                    cursor: "pointer",
                    transition: `background-color ${holdDelay}ms ease-out`,
                    backgroundColor: pressingField === 'start_date' ? "rgba(241, 106, 80, 0.1)" : "transparent"
                }}
            >
                From:
                {editField === 'start_date' ?
                    <div
                        style={{ display: "flex", alignItems: "center" }}
                        onBlur={(e) => {
                            if (!e.currentTarget.contains(e.relatedTarget)) {
                                saveEdit()
                            }
                        }}
                    >
                        <input
                            type="date"
                            value={editVal}
                            autoFocus
                            onKeyDown={e => e.key === 'Enter' && saveEdit()}
                            onChange={e => setEditVal(e.target.value)}
                            style={{ marginLeft: "5px", background: "transparent", border: "none", colorScheme: "dark", cursor: "pointer", color: "inherit", fontFamily: "inherit", fontSize: "inherit" }}
                        />
                    </div>
                    :
                    <span style={{
                        marginLeft: "8px",
                        transition: `color ${holdDelay}ms ease-out`,
                        color: pressingField === 'start_date' ? "#f16a50" : "inherit"
                    }}>
                        {formatDate(node.start_date)}
                    </span>}
            </div>

            <div
                {...(!editField && bindEnd())}
                style={{
                    padding: "8px",
                    borderRadius: "4px",
                    cursor: "pointer",
                    transition: `background-color ${holdDelay}ms ease-out`,
                    backgroundColor: pressingField === 'end_date' ? "rgba(241, 106, 80, 0.1)" : "transparent"
                }}
            >
                To:
                {editField === 'end_date' ?
                    <div
                        style={{ display: "flex", alignItems: "center" }}
                        onBlur={(e) => {
                            if (!e.currentTarget.contains(e.relatedTarget)) {
                                saveEdit()
                            }
                        }}
                    >
                        <input
                            type="date"
                            value={editVal}
                            autoFocus
                            onKeyDown={e => e.key === 'Enter' && saveEdit()}
                            onChange={e => setEditVal(e.target.value)}
                            style={{ marginLeft: "5px", background: "transparent", border: "none", colorScheme: "dark", cursor: "pointer", color: "inherit", fontFamily: "inherit", fontSize: "inherit" }}
                        />
                    </div>
                    :
                    <span style={{
                        marginLeft: "8px",
                        transition: `color ${holdDelay}ms ease-out`,
                        color: pressingField === 'end_date' ? "#f16a50" : "inherit"
                    }}>
                        {formatDate(node.end_date)}
                    </span>}
            </div>

            <div
                {...(!editField && bindAssigned())}
                style={{
                    padding: "8px",
                    borderRadius: "4px",
                    cursor: "pointer",
                    transition: `background-color ${holdDelay}ms ease-out`,
                    backgroundColor: pressingField === 'assigned_to' ? "rgba(241, 106, 80, 0.1)" : "transparent"
                }}
            >
                Assigned:
                {editField === 'assigned_to' ?
                    <div
                        tabIndex={0}
                        style={{ marginTop: "8px", display: "flex", flexDirection: "column", gap: "6px", outline: "none" }}
                        onBlur={(e) => {
                            if (!e.currentTarget.contains(e.relatedTarget)) {
                                saveEdit()
                            }
                        }}
                    >
                        <div style={{ display: "flex", flexWrap: "wrap", gap: "6px" }}>
                            {allContributors.map(c => {
                                const currentList = editVal ? editVal.split(', ').filter(x => x) : []
                                const isSelected = currentList.includes(c.username)
                                return (
                                    <div
                                        key={c.id}
                                        onClick={(e) => {
                                            e.stopPropagation()
                                            let newList = [...currentList]
                                            if (isSelected) {
                                                newList = newList.filter(x => x !== c.username)
                                            } else {
                                                newList.push(c.username)
                                            }
                                            setEditVal(newList.join(', '))
                                        }}
                                        style={{
                                            padding: "4px 8px",
                                            borderRadius: "12px",
                                            fontSize: "11px",
                                            cursor: "pointer",
                                            border: isSelected ? "1px solid #f16a50" : "1px solid #444",
                                            backgroundColor: isSelected ? "rgba(241, 106, 80, 0.2)" : "#222",
                                            color: isSelected ? "wheat" : "#888",
                                            transition: "color 0.2s, background-color 0.2s, border-color 0.2s"
                                        }}
                                    >
                                        {c.username}
                                    </div>
                                )
                            })}
                        </div>
                    </div>
                    :
                    <span style={{
                        marginLeft: "8px",
                        transition: `color ${holdDelay}ms ease-out`,
                        color: pressingField === 'assigned_to' ? "#f16a50" : "inherit"
                    }}>
                        {node.assigned_to || "_"}
                    </span>}
            </div>

            <div
                {...(!editField && bindPriority())}
                style={{
                    padding: "8px",
                    borderRadius: "4px",
                    cursor: "pointer",
                    transition: `background-color ${holdDelay}ms ease-out`,
                    backgroundColor: pressingField === 'priority' ? "rgba(241, 106, 80, 0.1)" : "transparent"
                }}
            >
                Priority:
                {editField === 'priority' ?
                    <div
                        tabIndex={0}
                        style={{ marginTop: "8px", display: "flex", flexDirection: "column", gap: "6px", outline: "none" }}
                        onBlur={(e) => {
                            if (!e.currentTarget.contains(e.relatedTarget)) {
                                saveEdit()
                            }
                        }}
                    >
                        <div style={{ display: "flex", flexWrap: "wrap", gap: "6px" }}>
                            {['High', 'Medium', 'Low'].map(p => (
                                <div
                                    key={p}
                                    onClick={(e) => { e.stopPropagation(); setEditVal(p) }}
                                    style={{
                                        padding: "4px 12px",
                                        borderRadius: "12px",
                                        fontSize: "11px",
                                        cursor: "pointer",
                                        border: editVal === p ? "1px solid " + (p === 'High' ? "#f55" : p === 'Medium' ? "#fa0" : "#5a5") : "1px solid #444",
                                        backgroundColor: editVal === p ? (p === 'High' ? "rgba(255,85,85,0.2)" : p === 'Medium' ? "rgba(255,170,0,0.2)" : "rgba(85,170,85,0.2)") : "#222",
                                        color: editVal === p ? (p === 'High' ? "#f55" : p === 'Medium' ? "#fa0" : "#5a5") : "#888",
                                        transition: "color 0.2s, background-color 0.2s, border-color 0.2s"
                                    }}
                                >
                                    {p}
                                </div>
                            ))}
                        </div>
                    </div>
                    :
                    <span style={{
                        marginLeft: "8px",
                        transition: `color ${holdDelay}ms ease-out`,
                        color: pressingField === 'priority' ? "#f16a50" : (node.priority === 'High' ? "#f55" : node.priority === 'Medium' ? "#fa0" : node.priority === 'Low' ? "#5a5" : "inherit")
                    }}>
                        {node.priority || "_"}
                    </span>}
            </div>

            <div
                {...(!editField && bindLinks())}
                style={{
                    padding: "8px",
                    borderRadius: "4px",
                    cursor: "pointer",
                    transition: `background-color ${holdDelay}ms ease-out`,
                    backgroundColor: pressingField === 'links' ? "rgba(241, 106, 80, 0.1)" : "transparent"
                }}
            >
                Links:
                {editField === 'links' ?
                    <textarea
                        value={editVal}
                        onChange={e => setEditVal(e.target.value)}
                        onBlur={saveEdit}
                        autoFocus
                        style={{
                            background: "transparent",
                            color: "#f16a50",
                            border: "none",
                            outline: "none",
                            fontFamily: "inherit",
                            fontSize: "inherit",
                            width: "100%",
                            resize: "vertical"
                        }}
                    /> :
                    <div style={{
                        marginLeft: "8px",
                        display: "inline-block",
                        verticalAlign: "top",
                        maxWidth: "100%",
                        overflowWrap: "anywhere",
                        transition: `color ${holdDelay}ms ease-out`,
                        color: pressingField === 'links' ? "#f16a50" : "inherit"
                    }}>
                        {node.links ? node.links.split('\n').map((link, i) => (
                            <div key={i}>
                                <a
                                    href={link.startsWith('http') ? link : `https://${link}`}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    style={{ color: "#f16a50", textDecoration: "underline", cursor: "pointer" }}
                                    onClick={(e) => e.stopPropagation()}
                                >
                                    {link}
                                </a>
                            </div>
                        )) : <span style={{ color: "#f16a50", cursor: "pointer" }}>_</span>}
                    </div>}
            </div>

            <div
                {...(!editField && bindNotes())}
                style={{
                    marginTop: "16px",
                    cursor: "pointer",
                    padding: "8px",
                    borderRadius: "4px",
                    transition: `background-color ${holdDelay}ms ease-out`,
                    backgroundColor: pressingField === 'notes' ? "rgba(241, 106, 80, 0.1)" : "transparent"
                }}
            >
                {editField === 'notes' ?
                    <textarea
                        value={editVal}
                        onChange={e => setEditVal(e.target.value)}
                        onBlur={saveEdit}
                        autoFocus
                        style={{
                            background: "transparent",
                            color: "inherit",
                            border: "none",
                            outline: "none",
                            width: "100%",
                            fontFamily: "inherit",
                            fontSize: "inherit",
                            resize: "vertical",
                            minHeight: "60px"
                        }}
                    /> :
                    <div style={{
                        transition: `color ${holdDelay}ms ease-out`,
                        color: pressingField === 'notes' ? "#f16a50" : "inherit",
                        whiteSpace: "pre-wrap"
                    }}>
                        {node.notes || "Add note..."}
                    </div>}
            </div>

            {canShare && (
                <div style={{
                    marginTop: "16px",
                    padding: "8px",
                    borderRadius: "4px",
                    border: "1px dashed #333"
                }}>
                    <div style={{ marginBottom: "8px", color: "#666", fontSize: "12px" }}>Contributors:</div>

                    <div style={{ display: "flex", flexDirection: "column", gap: "4px", marginBottom: "8px" }}>
                        {contributors.map(c => (
                            <div key={c.id} style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px" }}>
                                <div style={{ display: "flex", alignItems: "center", gap: "8px", minWidth: 0 }}>
                                    {c.profile_pic ?
                                        <img
                                            src={c.profile_pic}
                                            alt=""
                                            width="20"
                                            height="20"
                                            loading="lazy"
                                            decoding="async"
                                            style={{ width: "20px", height: "20px", borderRadius: "50%", objectFit: "cover", flexShrink: 0 }}
                                        />
                                        : <div style={{ width: "20px", height: "20px", borderRadius: "50%", background: "#333", flexShrink: 0 }} />
                                    }
                                    <span style={{ color: "wheat", minWidth: 0, overflowWrap: "anywhere" }}>{c.username}</span>
                                </div>
                                <button onClick={() => handleRemContrib(c.id)} style={{ background: "transparent", color: "#f55", fontSize: "10px", cursor: "pointer", border: "none", flexShrink: 0 }}>[x]</button>
                            </div>
                        ))}
                    </div>

                    <div style={{ display: "flex", gap: "8px", marginTop: "4px" }}>
                        <form onSubmit={e => { e.preventDefault(); handleAddContrib(); }} style={{ flex: 1, display: "flex", gap: "8px", minWidth: 0 }}>
                            <input
                                placeholder="Username..."
                                value={contribInput}
                                onChange={e => setContribInput(e.target.value)}
                                style={{ background: "transparent", borderBottom: "1px solid #444", borderTop: "none", borderLeft: "none", borderRight: "none", color: "wheat", width: "100%", minWidth: 0, fontSize: "12px", outline: "none" }}
                            />
                            <button type="submit" style={{ color: "#f16a50", background: "transparent", border: "none", cursor: "pointer", flexShrink: 0 }}>+</button>
                        </form>
                    </div>
                </div>
            )}

        </div>
    )
}

export default memo(TaskDetailsPanel)
