import { parseLocalDate } from './dates'

const PRIORITY_ORDER = { High: 0, Medium: 1, Low: 2 }
const EMPTY_SET = new Set()

export function buildTree(items, sort, moveDone, justDoneSet) {
    const doneSet = justDoneSet instanceof Set
        ? justDoneSet
        : (Array.isArray(justDoneSet) ? new Set(justDoneSet) : EMPTY_SET)

    const lookup = new Map()
    const endTimeById = new Map()
    const entries = new Array(items.length)
    const rootItems = []

    for (let i = 0; i < items.length; i++) {
        const item = items[i]
        const entry = { ...item, children: [] }
        entries[i] = entry
        lookup.set(item.id, entry)
        if (sort === 'due_closest') {
            endTimeById.set(item.id, parseLocalDate(item.end_date)?.getTime() ?? Infinity)
        }
    }

    for (let i = 0; i < entries.length; i++) {
        const entry = entries[i]
        const parent = entry.parent_id ? lookup.get(entry.parent_id) : null
        if (parent) {
            parent.children.push(entry)
        } else {
            rootItems.push(entry)
        }
    }

    const sortFn = (a, b) => {
        if (moveDone) {
            const pA = a.is_done && !doneSet.has(a.id) ? 1 : 0
            const pB = b.is_done && !doneSet.has(b.id) ? 1 : 0
            if (pA !== pB) return pA - pB
        }

        const prioA = PRIORITY_ORDER[a.priority] ?? 3
        const prioB = PRIORITY_ORDER[b.priority] ?? 3
        if (prioA !== prioB) return prioA - prioB

        if (sort === 'newest') {
            return b.id - a.id
        }

        if (sort === 'due_closest') {
            const timeA = endTimeById.get(a.id)
            const timeB = endTimeById.get(b.id)
            if (timeA === timeB) return 0
            return timeA < timeB ? -1 : 1
        }

        return 0
    }

    const sortRecursive = (list) => {
        list.sort(sortFn)
        for (let i = 0; i < list.length; i++) {
            if (list[i].children.length > 0) {
                sortRecursive(list[i].children)
            }
        }
        return list
    }

    return sortRecursive(rootItems)
}

export function collectSubtreeIds(items, rootId) {
    const childrenByParent = new Map()
    for (let i = 0; i < items.length; i++) {
        const item = items[i]
        const pid = item.parent_id
        let list = childrenByParent.get(pid)
        if (!list) {
            list = []
            childrenByParent.set(pid, list)
        }
        list.push(item.id)
    }

    const collected = new Set()
    const stack = [rootId]
    while (stack.length > 0) {
        const currentId = stack.pop()
        if (collected.has(currentId)) continue
        collected.add(currentId)
        const children = childrenByParent.get(currentId)
        if (children) {
            for (let i = 0; i < children.length; i++) {
                stack.push(children[i])
            }
        }
    }

    return collected
}
