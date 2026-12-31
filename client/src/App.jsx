import { useState, useEffect, useRef, useMemo, useCallback, lazy, Suspense } from 'react'
import axios from 'axios'
import TaskTree from './components/TaskTree'
import TaskContext, { createTaskUiStore } from './context/TaskContext'
import { GoogleOAuthProvider } from '@react-oauth/google'
import { Analytics } from "@vercel/analytics/react"
import { buildTree, collectSubtreeIds } from './utils/tree'
import Landing from './Landing'
import Auth from './components/Auth'
import './App.css'

const GuestPage = lazy(() => import('./GuestPage'))
const SettingsModal = lazy(() => import('./components/SettingsModal'))
const HelpModal = lazy(() => import('./components/HelpModal'))
const preloadMcpModal = () => { import('./components/McpModal') }
const McpModal = lazy(() => import('./components/McpModal'))

const GOOGLE_CLIENT_ID = import.meta.env.VITE_GOOGLE_CLIENT_ID

const DEFAULT_PREFS = {
  sort: "newest",
  moveDone: false,
  autoNewTask: true,
  holdDelay: 500,
  enableJiggle: true,
  autoAssign: false
}

const AUTH_ENDPOINTS = [
  '/api/login',
  '/api/register',
  '/api/login_google',
  '/api/login_github',
  '/api/logout'
]

function safeParseJson(key, fallback) {
  try {
    const raw = localStorage.getItem(key)
    return raw ? JSON.parse(raw) : fallback
  } catch {
    return fallback
  }
}

function saveUserToStorage(u) {
  if (!u) return
  try {
    const safeUser = {
      id: u.id,
      username: u.username,
      email: u.email,
      profile_pic: typeof u.profile_pic === 'string' && u.profile_pic.startsWith('http')
        ? u.profile_pic
        : null
    }
    localStorage.setItem("tasky_user", JSON.stringify(safeUser))
  } catch {
    // Ignore storage quota or privacy mode errors
  }
}

function App() {
  const [dataList, setDtac] = useState([])
  const [user, setUser] = useState(() => safeParseJson("tasky_user", null))
  const [token, setToken] = useState(() => {
    try {
      return localStorage.getItem("tasky_token")
    } catch {
      return null
    }
  })

  const [justDoneIds, setJustDoneIds] = useState([])

  const [isCreatingRoot, setIsCreatingRoot] = useState(false)
  const [rootPrjName, setRootPrjName] = useState("")
  const [isCreatingSubmitting, setIsCreatingSubmitting] = useState(false)
  const [showSettings, setShowSettings] = useState(false)
  const [showHelp, setShowHelp] = useState(false)
  const [showMcp, setShowMcp] = useState(false)
  const [isLoggingOut, setIsLoggingOut] = useState(false)
  const [showLanding, setShowLanding] = useState(true)
  const [showGuest, setShowGuest] = useState(false)
  const [isLoading, setIsLoading] = useState(false)
  const [hasLoaded, setHasLoaded] = useState(false)
  const [loadError, setLoadError] = useState("")
  const [actionError, setActionError] = useState("")
  const [authError, setAuthError] = useState("")
  const [treeStale, setTreeStale] = useState(false)
  const [isMobile, setIsMobile] = useState(() =>
    typeof window !== 'undefined' ? window.matchMedia('(max-width: 768px)').matches : false
  )

  const [prefs, setPrefs] = useState(() => {
    const saved = safeParseJson("tasky_prefs", null)
    return saved && typeof saved === 'object' ? { ...DEFAULT_PREFS, ...saved } : DEFAULT_PREFS
  })

  const uiStore = useMemo(() => createTaskUiStore(), [])

  const digestRef = useRef(null)
  const inFlightMutationsRef = useRef(0)
  const lastPollRef = useRef(0)
  const skipNextPollRef = useRef(false)
  const lastTap = useRef(0)
  const ghCodeUsed = useRef(false)
  const isCreatingSubmittingRef = useRef(false)
  const errorTimerRef = useRef(null)
  const reorderTimerRef = useRef(null)
  const logoutTimerRef = useRef(null)

  const dataListRef = useRef(dataList)
  const userRef = useRef(user)
  const tokenRef = useRef(token)
  const prefsRef = useRef(prefs)
  const modalOpenRef = useRef(false)
  const handleLogoutRef = useRef(() => {})

  useEffect(() => { dataListRef.current = dataList }, [dataList])
  useEffect(() => { userRef.current = user }, [user])
  useEffect(() => { tokenRef.current = token }, [token])
  useEffect(() => { prefsRef.current = prefs }, [prefs])
  useEffect(() => { modalOpenRef.current = showHelp || showSettings || showMcp }, [showHelp, showSettings, showMcp])

  useEffect(() => {
    try {
      localStorage.setItem("tasky_prefs", JSON.stringify(prefs))
    } catch {
      // Ignore storage quota or privacy mode errors
    }
  }, [prefs])

  useEffect(() => {
    const mq = window.matchMedia('(max-width: 768px)')
    const handleChange = (e) => setIsMobile(e.matches)
    mq.addEventListener('change', handleChange)
    return () => mq.removeEventListener('change', handleChange)
  }, [])

  useEffect(() => {
    return () => {
      if (errorTimerRef.current) clearTimeout(errorTimerRef.current)
      if (reorderTimerRef.current) clearTimeout(reorderTimerRef.current)
      if (logoutTimerRef.current) clearTimeout(logoutTimerRef.current)
    }
  }, [])

  const showActionError = useCallback((message) => {
    setActionError(message)
    if (errorTimerRef.current) clearTimeout(errorTimerRef.current)
    errorTimerRef.current = setTimeout(() => setActionError(""), 5000)
  }, [])

  const applyMutationDigest = useCallback((data) => {
    if (!data) return
    if (digestRef.current && data.prev_digest && data.prev_digest !== digestRef.current) {
      setTreeStale(true)
    } else if (data.digest) {
      digestRef.current = data.digest
    }
  }, [])

  const handleLogin = useCallback((u, t) => {
    if (logoutTimerRef.current) {
      clearTimeout(logoutTimerRef.current)
      logoutTimerRef.current = null
    }
    digestRef.current = null
    skipNextPollRef.current = false
    lastPollRef.current = 0
    tokenRef.current = t
    userRef.current = u
    setAuthError("")
    setHasLoaded(false)
    setLoadError("")
    setActionError("")
    setTreeStale(false)
    setIsLoggingOut(false)
    setUser(u)
    setToken(t)
    saveUserToStorage(u)
    try {
      localStorage.setItem("tasky_token", t)
    } catch {
      // Ignore storage quota or privacy mode errors
    }
  }, [])

  const handleLogout = useCallback((skipServerCall = false) => {
    const shouldRevoke = skipServerCall !== true
    const currentToken = tokenRef.current
    if (shouldRevoke && currentToken) {
      axios.post('/api/logout', {}, {
        headers: { Authorization: `Bearer ${currentToken}` }
      }).catch(() => {})
    }

    tokenRef.current = null
    digestRef.current = null
    skipNextPollRef.current = false
    setIsLoggingOut(true)
    try {
      localStorage.removeItem("tasky_user")
      localStorage.removeItem("tasky_token")
    } catch {
      // Ignore storage errors
    }

    if (logoutTimerRef.current) clearTimeout(logoutTimerRef.current)
    logoutTimerRef.current = setTimeout(() => {
      userRef.current = null
      setUser(null)
      setToken(null)
      setDtac([])
      uiStore.setState(prev => ({
        selectedId: null,
        pendingParentId: null,
        openDetailsIds: prev.openDetailsIds.length === 0 ? prev.openDetailsIds : [],
        reorderedSiblingIds: prev.reorderedSiblingIds.length === 0 ? prev.reorderedSiblingIds : []
      }))
      setJustDoneIds([])
      setIsCreatingRoot(false)
      setShowSettings(false)
      setShowHelp(false)
      setShowMcp(false)
      setHasLoaded(false)
      setTreeStale(false)
      setLoadError("")
      setActionError("")
      setIsLoggingOut(false)
      logoutTimerRef.current = null
    }, 400)
  }, [uiStore])

  useEffect(() => {
    handleLogoutRef.current = handleLogout
  }, [handleLogout])

  useEffect(() => {
    const reqInt = axios.interceptors.request.use(config => {
      const currentToken = tokenRef.current
      if (currentToken && !config.headers.Authorization) {
        config.headers.Authorization = `Bearer ${currentToken}`
      }
      return config
    })

    const resInt = axios.interceptors.response.use(
      res => res,
      err => {
        const reqUrl = err.config?.url || ''
        const isAuthEndpoint = AUTH_ENDPOINTS.some(ep => reqUrl.includes(ep))
        if (err.response?.status === 401 && !isAuthEndpoint) {
          handleLogoutRef.current(true)
        }
        return Promise.reject(err)
      }
    )

    return () => {
      axios.interceptors.request.eject(reqInt)
      axios.interceptors.response.eject(resInt)
    }
  }, [])

  const load_data = useCallback(() => {
    const reqToken = tokenRef.current
    if (!reqToken) return Promise.resolve()
    setIsLoading(true)
    setLoadError("")
    return axios.get('/api/get_all')
      .then(res => {
        if (tokenRef.current !== reqToken) return
        setDtac(Array.isArray(res.data.data) ? res.data.data : [])
        if (res.data.digest !== undefined) {
          digestRef.current = res.data.digest
        }
        lastPollRef.current = Date.now()
        if (res.data.user) {
          userRef.current = res.data.user
          setUser(res.data.user)
          saveUserToStorage(res.data.user)
        }
        setHasLoaded(true)
        setIsLoading(false)
      })
      .catch(err => {
        if (tokenRef.current !== reqToken) return
        console.log(err)
        setIsLoading(false)
        if (err.response?.status === 401) return
        if (dataListRef.current.length === 0) {
          setLoadError(err.response?.data?.error || "Failed to load tasks.")
        } else {
          showActionError(err.response?.data?.error || "Failed to refresh tasks.")
        }
      })
  }, [showActionError])

  useEffect(() => {
    if (!token) return
    let cancelled = false
    Promise.resolve().then(() => {
      if (cancelled || !tokenRef.current) return
      load_data()
    })
    return () => {
      cancelled = true
    }
  }, [token, load_data])

  useEffect(() => {
    if (!token) return

    const poll = () => {
      if (document.hidden || inFlightMutationsRef.current > 0) return
      if (skipNextPollRef.current) {
        skipNextPollRef.current = false
        return
      }
      lastPollRef.current = Date.now()
      axios.get('/api/tree_digest').then(res => {
        if (inFlightMutationsRef.current > 0) return
        const d = res.data.digest
        if (digestRef.current === null) {
          digestRef.current = d
          return
        }
        if (d !== digestRef.current) {
          setTreeStale(true)
        }
      }).catch(err => {
        if (err.response?.status === 429) {
          skipNextPollRef.current = true
        }
      })
    }

    const handleVisibility = () => {
      if (!document.hidden && Date.now() - lastPollRef.current > 10000) {
        poll()
      }
    }

    const timer = setInterval(poll, 30000)
    document.addEventListener('visibilitychange', handleVisibility)
    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', handleVisibility)
    }
  }, [token])

  useEffect(() => {
    const urlParams = new URLSearchParams(window.location.search)
    const code = urlParams.get('code')
    if (!code || ghCodeUsed.current) return

    ghCodeUsed.current = true
    const returnedState = urlParams.get('state')
    let expectedState = null
    try {
      expectedState = sessionStorage.getItem('github_oauth_state')
      sessionStorage.removeItem('github_oauth_state')
    } catch {
      expectedState = null
    }
    window.history.replaceState({}, document.title, "/")

    if (!returnedState || !expectedState || returnedState !== expectedState) {
      const msg = "GitHub login failed: invalid or expired session state. Please try again."
      Promise.resolve().then(() => {
        setShowLanding(false)
        setAuthError(msg)
        showActionError(msg)
      })
      return
    }

    Promise.resolve().then(() => setShowLanding(false))
    axios.post('/api/login_github', { code })
      .then(res => {
        if (res.data.message === "success") {
          setAuthError("")
          handleLogin(res.data.user, res.data.token)
        } else {
          const msg = res.data.error || "GitHub login failed."
          setAuthError(msg)
          showActionError(msg)
          ghCodeUsed.current = false
        }
      })
      .catch(err => {
        console.error("Github login failed", err)
        const msg = err.response?.data?.error || "GitHub login failed. Please try again."
        setAuthError(msg)
        showActionError(msg)
        ghCodeUsed.current = false
      })
  }, [handleLogin, showActionError])

  useEffect(() => {
    const handleKeyDown = (e) => {
      if (e.key === 'Escape') {
        if (modalOpenRef.current) return
        setIsCreatingRoot(false)
        uiStore.setState({ pendingParentId: null })
        return
      }

      if (e.key === 'Enter') {
        if (modalOpenRef.current) return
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

  const handleToggleDetails = useCallback((id) => {
    const prev = uiStore.getState()
    if (prev.openDetailsIds.includes(id)) {
      setJustDoneIds(jd => (jd.includes(id) ? jd.filter(x => x !== id) : jd))
      uiStore.setState({ openDetailsIds: prev.openDetailsIds.filter(pid => pid !== id) })
      return
    }
    const newIds = [...prev.openDetailsIds, id]
    if (newIds.length > 2) {
      newIds.shift()
    }
    uiStore.setState({ openDetailsIds: newIds })
  }, [uiStore])

  const add_task = useCallback((name, parent_id = null) => {
    const assigned_to = prefsRef.current.autoAssign && userRef.current?.username
      ? userRef.current.username
      : ''

    inFlightMutationsRef.current += 1
    return axios.post("/api/add_tsk", {
      name,
      parent_id,
      assigned_to
    }).then(res => {
      applyMutationDigest(res.data)
      const serverTask = res.data.data || {}
      const newT = {
        ...serverTask,
        id: res.data.id ?? serverTask.id,
        name: serverTask.name ?? name,
        parent_id: serverTask.parent_id !== undefined ? serverTask.parent_id : parent_id,
        user_id: serverTask.user_id ?? userRef.current?.id,
        is_done: serverTask.is_done ? 1 : 0,
        is_expanded: serverTask.is_expanded === 0 ? 0 : 1,
        description: serverTask.description ?? '',
        start_date: serverTask.start_date ?? '',
        end_date: serverTask.end_date ?? '',
        assigned_to: serverTask.assigned_to ?? assigned_to,
        links: serverTask.links ?? '',
        notes: serverTask.notes ?? '',
        priority: serverTask.priority ?? '',
        contributors: serverTask.contributors ?? []
      }
      setDtac(prev => [...prev, newT])

      if (prefsRef.current.autoNewTask) {
        if (parent_id) {
          uiStore.setState({ pendingParentId: parent_id })
        } else {
          setIsCreatingRoot(true)
        }
      } else {
        uiStore.setState({ pendingParentId: null })
        setIsCreatingRoot(false)
      }
      return res
    }).catch(err => {
      if (err.response?.status !== 401) {
        showActionError(err.response?.data?.error || "Failed to add task.")
      }
      throw err
    }).finally(() => {
      inFlightMutationsRef.current = Math.max(0, inFlightMutationsRef.current - 1)
    })
  }, [applyMutationDigest, showActionError, uiStore])

  const toggl_stat = useCallback((id, status) => {
    const numericStatus = status ? 1 : 0
    const task = dataListRef.current.find(t => t.id === id)
    const prevStatus = task?.is_done ? 1 : 0

    triggerReorder(id)

    if (numericStatus) {
      setJustDoneIds(prev => (prev.includes(id) ? prev : [...prev, id]))
    } else {
      setJustDoneIds(prev => (prev.includes(id) ? prev.filter(x => x !== id) : prev))
    }

    setDtac(prev => prev.map(t => t.id === id ? { ...t, is_done: numericStatus } : t))

    inFlightMutationsRef.current += 1
    return axios.post("/api/update_status", {
      id,
      is_done: numericStatus
    }).then(res => {
      applyMutationDigest(res.data)
      return res
    }).catch(err => {
      setDtac(prev => prev.map(t => t.id === id ? { ...t, is_done: prevStatus } : t))
      if (prevStatus) {
        setJustDoneIds(prev => (prev.includes(id) ? prev : [...prev, id]))
      } else {
        setJustDoneIds(prev => (prev.includes(id) ? prev.filter(x => x !== id) : prev))
      }
      if (err.response?.status !== 401) {
        showActionError(err.response?.data?.error || "Failed to update task status.")
      }
    }).finally(() => {
      inFlightMutationsRef.current = Math.max(0, inFlightMutationsRef.current - 1)
    })
  }, [applyMutationDigest, showActionError, triggerReorder])

  const update_details = useCallback((id, field, value) => {
    const task = dataListRef.current.find(t => t.id === id)
    const prevValue = task ? task[field] : undefined

    if (field === 'priority') {
      triggerReorder(id)
    }

    setDtac(prev => prev.map(t => t.id === id ? { ...t, [field]: value } : t))

    inFlightMutationsRef.current += 1
    return axios.post("/api/update_details", {
      id,
      field,
      value
    }).then(res => {
      applyMutationDigest(res.data)
      return res
    }).catch(err => {
      if (prevValue !== undefined) {
        setDtac(prev => prev.map(t => t.id === id ? { ...t, [field]: prevValue } : t))
      }
      if (err.response?.status !== 401) {
        showActionError(err.response?.data?.error || "Failed to update task details.")
      }
    }).finally(() => {
      inFlightMutationsRef.current = Math.max(0, inFlightMutationsRef.current - 1)
    })
  }, [applyMutationDigest, showActionError, triggerReorder])

  const toggle_expanded = useCallback((id, val) => {
    const numericVal = val ? 1 : 0
    const task = dataListRef.current.find(t => t.id === id)
    const prevVal = task?.is_expanded === 0 ? 0 : 1

    setDtac(prev => prev.map(t => t.id === id ? { ...t, is_expanded: numericVal } : t))

    inFlightMutationsRef.current += 1
    return axios.post("/api/update_expanded", {
      id,
      is_expanded: numericVal
    }).catch(err => {
      setDtac(prev => prev.map(t => t.id === id ? { ...t, is_expanded: prevVal } : t))
      if (err.response?.status !== 401) {
        showActionError(err.response?.data?.error || "Failed to save expanded state.")
      }
    }).finally(() => {
      inFlightMutationsRef.current = Math.max(0, inFlightMutationsRef.current - 1)
    })
  }, [showActionError])

  const share_task = useCallback((task_id, username) => {
    inFlightMutationsRef.current += 1
    return axios.post("/api/share_task", { task_id, username })
      .then(res => {
        applyMutationDigest(res.data)
        const contributor = res.data?.contributor
        if (contributor && contributor.id !== undefined) {
          setDtac(prev => prev.map(t => {
            if (t.id !== task_id) return t
            const existing = t.contributors || []
            if (existing.some(c => c.id === contributor.id)) return t
            return { ...t, contributors: [...existing, contributor] }
          }))
        } else {
          load_data()
        }
        return res
      })
      .finally(() => {
        inFlightMutationsRef.current = Math.max(0, inFlightMutationsRef.current - 1)
      })
  }, [applyMutationDigest, load_data])

  const remove_contributor = useCallback((task_id, uid) => {
    inFlightMutationsRef.current += 1
    return axios.post("/api/rem_contr", { task_id, user_id: uid })
      .then(res => {
        applyMutationDigest(res.data)
        setDtac(prev => prev.map(t => {
          if (t.id !== task_id) return t
          return { ...t, contributors: (t.contributors || []).filter(c => c.id !== uid) }
        }))
        return res
      })
      .catch(err => {
        if (err.response?.status !== 401) {
          showActionError(err.response?.data?.error || "Failed to remove contributor.")
        }
        throw err
      })
      .finally(() => {
        inFlightMutationsRef.current = Math.max(0, inFlightMutationsRef.current - 1)
      })
  }, [applyMutationDigest, showActionError])

  const del_it = useCallback((id) => {
    const current = dataListRef.current
    const toDelSet = collectSubtreeIds(current, id)

    const backup = current.filter(t => toDelSet.has(t.id))
    const wasSelected = uiStore.getState().selectedId === id

    setDtac(prev => prev.filter(t => !toDelSet.has(t.id)))
    if (wasSelected) uiStore.setState({ selectedId: null })

    inFlightMutationsRef.current += 1
    return axios.post("/api/del_tsk", { id })
      .then(res => {
        applyMutationDigest(res.data)
        return res
      })
      .catch(err => {
        console.warn("delete failed, restoring tasks", err)
        setDtac(prev => {
          const existingIds = new Set(prev.map(t => t.id))
          return [...prev, ...backup.filter(t => !existingIds.has(t.id))]
        })
        if (err.response?.status !== 401) {
          showActionError(err.response?.data?.error || "Failed to delete task.")
        }
      })
      .finally(() => {
        inFlightMutationsRef.current = Math.max(0, inFlightMutationsRef.current - 1)
      })
  }, [applyMutationDigest, showActionError, uiStore])

  const handleProfileUpdate = useCallback((updatedUser, newToken, usernameChanged) => {
    userRef.current = updatedUser
    setUser(updatedUser)
    saveUserToStorage(updatedUser)
    if (newToken) {
      tokenRef.current = newToken
      setToken(newToken)
      try {
        localStorage.setItem("tasky_token", newToken)
      } catch {
        // Ignore storage quota or privacy mode errors
      }
    }
    if (usernameChanged && (!newToken || newToken === token)) {
      load_data()
    }
  }, [load_data, token])

  const justDoneSet = useMemo(() => new Set(justDoneIds), [justDoneIds])

  const treeData = useMemo(
    () => buildTree(dataList, prefs.sort, prefs.moveDone, justDoneSet),
    [dataList, prefs.sort, prefs.moveDone, justDoneSet]
  )
  const myProjects = useMemo(() => user ? treeData.filter(t => t.user_id === user.id) : [], [treeData, user])
  const sharedProjects = useMemo(() => user ? treeData.filter(t => t.user_id !== user.id) : [], [treeData, user])

  const onSelect = useCallback((id) => {
    uiStore.setState(id === null ? { selectedId: null, pendingParentId: null } : { selectedId: id })
  }, [uiStore])
  const onSetPendingParent = useCallback((id) => {
    uiStore.setState({ pendingParentId: id })
  }, [uiStore])

  const commentApi = useMemo(() => ({
    list: (taskId, before) => axios.get('/api/comments', {
      params: before != null ? { task_id: taskId, before } : { task_id: taskId }
    }).then(res => res.data),
    create: (taskId, body) => axios.post('/api/comments', { task_id: taskId, body }).then(res => res.data),
    edit: (taskId, id, body) => axios.post('/api/edit_comment', { task_id: taskId, id, body }).then(res => res.data),
    remove: (taskId, id) => axios.post('/api/delete_comment', { task_id: taskId, id }).then(res => res.data)
  }), [])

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
    onRemoveContributor: remove_contributor,
    commentApi,
    prefs,
    currentUser: user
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
    remove_contributor,
    commentApi,
    prefs,
    user
  ])

  const handleRootSubmit = (e) => {
    e.preventDefault()
    const trimmed = rootPrjName.trim()
    if (!trimmed || isCreatingSubmittingRef.current) return

    isCreatingSubmittingRef.current = true
    setIsCreatingSubmitting(true)
    Promise.resolve(add_task(trimmed))
      .then(() => {
        setRootPrjName("")
      })
      .catch(() => {
        setIsCreatingRoot(true)
      })
      .finally(() => {
        isCreatingSubmittingRef.current = false
        setIsCreatingSubmitting(false)
      })
  }

  if (showGuest) {
    return (
      <Suspense fallback={null}>
        <GuestPage onExit={() => setShowGuest(false)} />
      </Suspense>
    )
  }
  if (!user) {
    const content = showLanding ? (
      <Landing onGo={() => setShowLanding(false)} />
    ) : (
      <Auth
        onLogin={handleLogin}
        onGuest={() => setShowGuest(true)}
        authError={authError}
        onClearAuthError={() => setAuthError("")}
      />
    )
    return GOOGLE_CLIENT_ID ? (
      <GoogleOAuthProvider clientId={GOOGLE_CLIENT_ID}>
        {content}
      </GoogleOAuthProvider>
    ) : content
  }

  return (
    <TaskContext.Provider value={ctxVal}>
      <div className={`main-layout ${isLoggingOut ? "fade-out" : ""}`} onClick={() => {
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

        <div className="app-header">
          <div className="user-info">
            {user.profile_pic && (
              <img
                src={user.profile_pic}
                className="user-avatar"
                alt={user.username}
                width="40"
                height="40"
                decoding="async"
              />
            )}
            <span className="user-greeting">Hi, {user.username}</span>
          </div>
          <div className="header-actions">
            <button
              type="button"
              onMouseEnter={preloadMcpModal}
              onFocus={preloadMcpModal}
              onClick={(e) => { e.stopPropagation(); setShowMcp(true) }}
              title="Connect AI Agents (MCP)"
              aria-label="Connect AI Agents (MCP)"
              aria-expanded={showMcp}
              className={`mcp-header-btn ${showMcp ? "active" : ""}`}
            >
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M12 22v-5" />
                <path d="M9 8V2" />
                <path d="M15 8V2" />
                <path d="M18 8v5a4 4 0 0 1-4 4h-4a4 4 0 0 1-4-4V8Z" />
              </svg>
            </button>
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
            <button
              type="button"
              onClick={(e) => { e.stopPropagation(); setShowSettings(true) }}
              title="Settings"
              aria-label="Settings"
              className={`settings-btn ${showSettings ? "active" : ""}`}
            >
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <circle cx="12" cy="12" r="3"></circle>
                <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z"></path>
              </svg>
            </button>
            <button onClick={() => handleLogout(false)} className="logout-btn">Logout</button>
          </div>
        </div>

        {isCreatingRoot && (
          <div className="new-project-wrap" onClick={e => e.stopPropagation()}>
            <form onSubmit={handleRootSubmit}>
              <input
                autoFocus
                placeholder="New Project..."
                className="new-project-input"
                value={rootPrjName}
                readOnly={isCreatingSubmitting}
                onChange={e => setRootPrjName(e.target.value)}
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
          {isLoading ? (
            <div className="loading-container">
              <div className="loading-dot"></div>
              <div className="loading-dot"></div>
              <div className="loading-dot"></div>
            </div>
          ) : loadError ? (
            <div className="load-error" onClick={e => e.stopPropagation()}>
              <span>{loadError}</span>
              <button type="button" className="retry-btn" onClick={() => load_data()}>Retry</button>
            </div>
          ) : (
            <>
              {hasLoaded && myProjects.length === 0 && sharedProjects.length === 0 && (
                <div className="empty-tutorial-card" onClick={e => e.stopPropagation()}>
                  <h3 className="empty-tutorial-title">No projects yet</h3>
                  <p className="empty-tutorial-desc">
                    Create your first project or walk through the quick video tutorial to learn how Tasky works.
                  </p>
                  <div className="empty-tutorial-actions">
                    <button
                      type="button"
                      className="tutorial-cta-btn"
                      onClick={(e) => { e.stopPropagation(); setShowHelp(true) }}
                    >
                      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        <circle cx="12" cy="12" r="10"></circle>
                        <polygon points="10 8 16 12 10 16 10 8" fill="currentColor" stroke="none"></polygon>
                      </svg>
                      <span>Watch Tutorial</span>
                    </button>
                    <button
                      type="button"
                      className="tutorial-secondary-btn"
                      onClick={(e) => { e.stopPropagation(); setIsCreatingRoot(true) }}
                    >
                      + New Project
                    </button>
                  </div>
                </div>
              )}

              {myProjects.map((node, index) => (
                <div key={node.id} className="project-item">
                  <TaskTree
                    node={node}
                    isRoot={true}
                    isLast={index === myProjects.length - 1}
                    canShare={true}
                  />
                </div>
              ))}

              {sharedProjects.length > 0 && (
                <>
                  <div className="shared-divider" />
                  <div className="shared-label">Shared with me:</div>
                  {sharedProjects.map((node, index) => (
                    <div key={node.id} className="project-item">
                      <TaskTree
                        ownerName={node.owner_name}
                        projectName={node.project_name && node.project_name !== node.name ? node.project_name : null}
                        node={node}
                        isRoot={true}
                        isLast={index === sharedProjects.length - 1}
                        canShare={false}
                      />
                    </div>
                  ))}
                </>
              )}
            </>
          )}
        </div>

        <div className="hints">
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

        {showMcp && (
          <Suspense fallback={null}>
            <McpModal userId={user.id} onClose={() => setShowMcp(false)} />
          </Suspense>
        )}

        {showHelp && (
          <Suspense fallback={null}>
            <HelpModal
              isMobile={isMobile}
              onClose={() => setShowHelp(false)}
            />
          </Suspense>
        )}

        {showSettings && (
          <Suspense fallback={null}>
            <SettingsModal
              user={user}
              onUpdate={handleProfileUpdate}
              prefs={prefs}
              onPrefUpdate={setPrefs}
              onOpenMcp={() => { setShowSettings(false); setShowMcp(true) }}
              onClose={() => setShowSettings(false)}
            />
          </Suspense>
        )}

        {actionError && (
          <div className="error-toast" role="alert" onClick={e => e.stopPropagation()}>
            <span className="error-toast-text">{actionError}</span>
            <button
              type="button"
              className="error-toast-dismiss"
              onClick={() => setActionError("")}
              aria-label="Dismiss error"
            >
              ✕
            </button>
          </div>
        )}

        {treeStale && (
          <div className="update-toast" onClick={e => e.stopPropagation()}>
            <div className="update-toast-icon">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <polyline points="23 4 23 10 17 10" />
                <polyline points="1 20 1 14 7 14" />
                <path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15" />
              </svg>
            </div>
            <div className="update-toast-text">
              <span className="update-toast-title">Tree updated</span>
              <span className="update-toast-sub">Changes detected from another session</span>
            </div>
            <button className="update-toast-btn" onClick={() => {
              setTreeStale(false)
              load_data()
            }}>Refresh</button>
            <button className="update-toast-dismiss" onClick={() => setTreeStale(false)}>✕</button>
          </div>
        )}

        <Analytics />
      </div>
    </TaskContext.Provider>
  )
}

export default App
