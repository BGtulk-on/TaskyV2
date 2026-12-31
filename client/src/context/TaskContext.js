import { createContext, useContext } from 'react'

const TaskContext = createContext(null)

export const useTaskContext = () => {
    const ctx = useContext(TaskContext)
    if (!ctx) throw new Error("useTaskContext must be used within TaskProvider")
    return ctx
}

export function createTaskUiStore(initial = {}) {
    const openDetailsIds = Array.isArray(initial.openDetailsIds) ? initial.openDetailsIds : []
    const reorderedSiblingIds = Array.isArray(initial.reorderedSiblingIds) ? initial.reorderedSiblingIds : []

    let state = {
        selectedId: initial.selectedId ?? null,
        pendingParentId: initial.pendingParentId ?? null,
        openDetailsIds,
        openDetailsSet: new Set(openDetailsIds),
        reorderedSiblingIds,
        reorderedSiblingSet: new Set(reorderedSiblingIds),
    }

    const listeners = new Set()

    const getState = () => state

    const setState = (updater) => {
        const partial = typeof updater === 'function' ? updater(state) : updater
        if (!partial || typeof partial !== 'object') return

        let changed = false
        const next = { ...state }

        if ('selectedId' in partial && !Object.is(partial.selectedId, state.selectedId)) {
            next.selectedId = partial.selectedId
            changed = true
        }
        if ('pendingParentId' in partial && !Object.is(partial.pendingParentId, state.pendingParentId)) {
            next.pendingParentId = partial.pendingParentId
            changed = true
        }
        if ('openDetailsIds' in partial && !Object.is(partial.openDetailsIds, state.openDetailsIds)) {
            const nextIds = Array.isArray(partial.openDetailsIds) ? partial.openDetailsIds : []
            next.openDetailsIds = nextIds
            next.openDetailsSet = new Set(nextIds)
            changed = true
        }
        if ('reorderedSiblingIds' in partial && !Object.is(partial.reorderedSiblingIds, state.reorderedSiblingIds)) {
            const nextIds = Array.isArray(partial.reorderedSiblingIds) ? partial.reorderedSiblingIds : []
            next.reorderedSiblingIds = nextIds
            next.reorderedSiblingSet = new Set(nextIds)
            changed = true
        }

        if (!changed) return
        state = next
        for (const listener of listeners) {
            listener()
        }
    }

    const subscribe = (listener) => {
        listeners.add(listener)
        return () => listeners.delete(listener)
    }

    return { getState, setState, subscribe }
}

export default TaskContext
