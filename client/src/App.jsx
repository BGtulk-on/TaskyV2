import { useState, useEffect, useRef, useMemo, useCallback } from 'react'
import axios from 'axios'
import TaskTree from './components/TaskTree'
import Auth from './components/Auth'
import TaskContext from './context/TaskContext'
import { Analytics } from "@vercel/analytics/react"
import { parseLocalDate } from './utils/dates'
import { compressAvatarFile } from './utils/image'
import { validateUsername, validatePassword } from './utils/validation'
import './App.css'
import Landing from './Landing'
import GuestPage from './GuestPage'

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

function buildTree(items, sort, moveDone, justDoneIds) {
  const priorityOrder = { 'High': 0, 'Medium': 1, 'Low': 2 }
  const rootItems = []
  const lookup = {}
  const entries = items.map(item => ({ ...item, children: [] }))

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

  const [selectedId, setSelectedId] = useState(null)
  const [pendingParentId, setPendingParentId] = useState(null)
  const [openDetailsIds, setOpenDetailsIds] = useState([])
  const [justDoneIds, setJustDoneIds] = useState([])
  const [reorderedSiblingIds, setReorderedSiblingIds] = useState([])

  const [isCreatingRoot, setIsCreatingRoot] = useState(false)
  const [rootPrjName, setRootPrjName] = useState("")
  const [isCreatingSubmitting, setIsCreatingSubmitting] = useState(false)
  const [showSettings, setShowSettings] = useState(false)
  const [isLoggingOut, setIsLoggingOut] = useState(false)
  const [showLanding, setShowLanding] = useState(true)
  const [showGuest, setShowGuest] = useState(false)
  const [isLoading, setIsLoading] = useState(false)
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
  const selectedIdRef = useRef(selectedId)
  const handleLogoutRef = useRef(() => {})

  useEffect(() => { dataListRef.current = dataList }, [dataList])
  useEffect(() => { userRef.current = user }, [user])
  useEffect(() => { tokenRef.current = token }, [token])
  useEffect(() => { prefsRef.current = prefs }, [prefs])
  useEffect(() => { selectedIdRef.current = selectedId }, [selectedId])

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
      setSelectedId(null)
      setPendingParentId(null)
      setOpenDetailsIds([])
      setJustDoneIds([])
      setIsCreatingRoot(false)
      setShowSettings(false)
      setTreeStale(false)
      setLoadError("")
      setActionError("")
      setIsLoggingOut(false)
      logoutTimerRef.current = null
    }, 400)
  }, [])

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
      if (!userRef.current) {
        const reqToken = tokenRef.current
        axios.get('/api/me')
          .then(res => {
            if (!cancelled && tokenRef.current === reqToken && res.data?.user) {
              userRef.current = res.data.user
              setUser(res.data.user)
              saveUserToStorage(res.data.user)
            }
          })
          .catch(() => {})
      }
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

  const triggerReorder = useCallback((id) => {
    const current = dataListRef.current
    const task = current.find(t => t.id === id)
    const siblings = current.filter(t => t.parent_id === task?.parent_id && t.id !== id).map(t => t.id)
    setReorderedSiblingIds(siblings)
    if (reorderTimerRef.current) clearTimeout(reorderTimerRef.current)
    reorderTimerRef.current = setTimeout(() => setReorderedSiblingIds([]), 400)
  }, [])

  const handleToggleDetails = useCallback((id) => {
    setOpenDetailsIds(prev => {
      if (prev.includes(id)) {
        setJustDoneIds(jd => jd.filter(x => x !== id))
        return prev.filter(pid => pid !== id)
      }
      const newIds = [...prev, id]
      if (newIds.length > 2) {
        newIds.shift()
      }
      return newIds
    })
  }, [])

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
          setPendingParentId(parent_id)
        } else {
          setIsCreatingRoot(true)
        }
      } else {
        setPendingParentId(null)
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
  }, [applyMutationDigest, showActionError])

  const toggl_stat = useCallback((id, status) => {
    const numericStatus = status ? 1 : 0
    const task = dataListRef.current.find(t => t.id === id)
    const prevStatus = task?.is_done ? 1 : 0

    triggerReorder(id)

    if (numericStatus) {
      setJustDoneIds(prev => (prev.includes(id) ? prev : [...prev, id]))
    } else {
      setJustDoneIds(prev => prev.filter(x => x !== id))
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
        setJustDoneIds(prev => prev.filter(x => x !== id))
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
        load_data()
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
    const toDel = [id]
    const findChildren = (pid) => {
      current.filter(t => t.parent_id === pid).forEach(c => {
        toDel.push(c.id)
        findChildren(c.id)
      })
    }
    findChildren(id)

    const backup = current.filter(t => toDel.includes(t.id))
    const wasSelected = selectedIdRef.current === id

    setDtac(prev => prev.filter(t => !toDel.includes(t.id)))
    if (wasSelected) setSelectedId(null)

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
  }, [applyMutationDigest, showActionError])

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

  const treeData = useMemo(
    () => buildTree(dataList, prefs.sort, prefs.moveDone, justDoneIds),
    [dataList, prefs.sort, prefs.moveDone, justDoneIds]
  )
  const myProjects = useMemo(() => user ? treeData.filter(t => t.user_id === user.id) : [], [treeData, user])
  const sharedProjects = useMemo(() => user ? treeData.filter(t => t.user_id !== user.id) : [], [treeData, user])

  const onSelect = useCallback((id) => {
    setSelectedId(id)
    if (id === null) setPendingParentId(null)
  }, [])
  const onSetPendingParent = useCallback((id) => setPendingParentId(id), [])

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
    onRemoveContributor: remove_contributor,
    prefs,
    currentUser: user,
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
    remove_contributor,
    prefs,
    user,
    reorderedSiblingIds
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

  if (showGuest) return <GuestPage onExit={() => setShowGuest(false)} />
  if (!user && showLanding) return <Landing onGo={() => setShowLanding(false)} />
  if (!user) {
    return (
      <Auth
        onLogin={handleLogin}
        onGuest={() => setShowGuest(true)}
        authError={authError}
        onClearAuthError={() => setAuthError("")}
      />
    )
  }

  return (
    <TaskContext.Provider value={ctxVal}>
      <div className={`main-layout ${isLoggingOut ? "fade-out" : ""}`} onClick={() => {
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

        <div className="app-header">
          <div className="user-info">
            {user.profile_pic && <img src={user.profile_pic} className="user-avatar" alt={user.username} />}
            <span className="user-greeting">Hi, {user.username}</span>
          </div>
          <div className="header-actions">
            <button onClick={() => setShowSettings(true)} title="Settings" className={`settings-btn ${showSettings ? "active" : ""}`}>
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

        {showSettings && (
          <SettingsModal
            user={user}
            onUpdate={handleProfileUpdate}
            prefs={prefs}
            onPrefUpdate={setPrefs}
            onClose={() => setShowSettings(false)}
          />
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

function SettingsModal({ user, onUpdate, prefs, onPrefUpdate, onClose }) {
  const [tab, setTab] = useState("profile")
  const [editForm, setEditForm] = useState({
    username: user.username,
    profile_pic: user.profile_pic,
    password: ""
  })
  const [msg, setMsg] = useState(null)
  const [selectOpen, setSelectOpen] = useState(false)
  const [holdDelayOpen, setHoldDelayOpen] = useState(false)
  const [toggleAnim, setToggleAnim] = useState(null)
  const [isClosing, setIsClosing] = useState(false)

  const handleClose = () => {
    setIsClosing(true)
    setTimeout(() => onClose(), 300)
  }

  const handleFile = async (e) => {
    const file = e.target.files?.[0]
    e.target.value = ""
    if (!file) return
    setMsg(null)

    try {
      const compressed = await compressAvatarFile(file)
      setEditForm(prev => ({ ...prev, profile_pic: compressed }))
    } catch (fileErr) {
      setMsg({ type: 'error', text: fileErr.message || "Invalid image file" })
    }
  }

  const handleSave = () => {
    const trimmedUsername = editForm.username.trim()
    const usernameErr = validateUsername(trimmedUsername)
    if (usernameErr) {
      setMsg({ type: 'error', text: usernameErr })
      return
    }

    if (editForm.password) {
      const passwordErr = validatePassword(editForm.password)
      if (passwordErr) {
        setMsg({ type: 'error', text: passwordErr })
        return
      }
    }

    setMsg(null)
    const payload = {
      id: user.id,
      username: trimmedUsername,
      profile_pic: editForm.profile_pic
    }
    if (editForm.password) {
      payload.password = editForm.password
    }

    const usernameChanged = trimmedUsername !== user.username

    axios.post("/api/update_profile", payload)
      .then(res => {
        if (res.data.message === "success") {
          const updatedUser = res.data.user || {
            ...user,
            username: trimmedUsername,
            profile_pic: editForm.profile_pic
          }
          setMsg({ type: 'success', text: "Profile Updated!" })
          setEditForm(prev => ({
            ...prev,
            username: updatedUser.username,
            profile_pic: updatedUser.profile_pic,
            password: ""
          }))
          onUpdate(updatedUser, res.data.token, usernameChanged)
        } else {
          setMsg({ type: 'error', text: res.data.error || "Error updating profile" })
        }
      })
      .catch(err => {
        if (err.response?.status === 413) {
          setMsg({ type: 'error', text: "Image too large (Server limit)" })
        } else {
          setMsg({
            type: 'error',
            text: err.response?.data?.error || "Error updating (" + (err.response?.status || "Net") + ")"
          })
        }
      })
  }

  return (
    <div className={`modal-overlay ${isClosing ? "closing" : ""}`} onClick={handleClose}>
      <div className={`settings-modal ${isClosing ? "closing" : ""}`} onClick={e => e.stopPropagation()}>

        <div className="settings-header">
          <h2 className="settings-title">Settings</h2>
          <button onClick={handleClose} className="close-btn">✕</button>
        </div>

        <div className="tabs" data-active={tab}>
          <div onClick={() => setTab("profile")} className={`tab ${tab === "profile" ? "active" : ""}`}>Profile</div>
          <div onClick={() => setTab("prefs")} className={`tab ${tab === "prefs" ? "active" : ""}`}>Preferences</div>
        </div>

        <div className="tab-content">
          {tab === "profile" && (
            <div className="profile-tab">

              <label className="hover-img">
                {editForm.profile_pic ? (
                  <img src={editForm.profile_pic} className="profile-avatar" alt={user.username} />
                ) : (
                  <div className="profile-avatar" />
                )}
                <div className="overlay">Change</div>
                <input type="file" accept="image/*" style={{ display: "none" }} onChange={handleFile} />
              </label>

              <div className="profile-form">
                <input
                  value={editForm.username}
                  onChange={e => setEditForm(prev => ({ ...prev, username: e.target.value }))}
                  placeholder="Username"
                  className="username-input"
                />
                <div className="user-email">{user.email}</div>

                <input
                  type="password"
                  value={editForm.password}
                  onChange={e => setEditForm(prev => ({ ...prev, password: e.target.value }))}
                  placeholder="New Password"
                  className="password-input"
                />
              </div>

              <div className="save-section">
                {msg && <div className={msg.type === 'error' ? "msg-error" : "msg-success"}>{msg.text}</div>}
                <button onClick={handleSave} className="save-btn">Save Changes</button>
              </div>

              <div className="user-id-box">
                User ID: {user.id}
              </div>
            </div>
          )}

          {tab === "prefs" && (
            <div className="prefs-tab">

              <div className="pref-item" onClick={() => { onPrefUpdate({ ...prefs, moveDone: !prefs.moveDone }); setToggleAnim('moveDone'); setTimeout(() => setToggleAnim(null), 300) }}>
                <div className="pref-text">
                  <span className="pref-label">Push Completed to Bottom</span>
                  <span className="pref-desc">Move done tasks to end of list</span>
                </div>
                <div className={`toggle ${prefs.moveDone ? "active" : ""} ${toggleAnim === 'moveDone' ? "jiggle" : ""}`}>
                  <div className="toggle-knob"></div>
                </div>
              </div>

              <div className="pref-item" onClick={() => { onPrefUpdate({ ...prefs, autoNewTask: !prefs.autoNewTask }); setToggleAnim('autoNewTask'); setTimeout(() => setToggleAnim(null), 300) }}>
                <div className="pref-text">
                  <span className="pref-label">Auto New Task</span>
                  <span className="pref-desc">Continue creating tasks after pressing Enter</span>
                </div>
                <div className={`toggle ${prefs.autoNewTask ? "active" : ""} ${toggleAnim === 'autoNewTask' ? "jiggle" : ""}`}>
                  <div className="toggle-knob"></div>
                </div>
              </div>

              <div className="pref-item" onClick={() => { onPrefUpdate({ ...prefs, autoAssign: !prefs.autoAssign }); setToggleAnim('autoAssign'); setTimeout(() => setToggleAnim(null), 300) }}>
                <div className="pref-text">
                  <span className="pref-label">Auto Assign</span>
                  <span className="pref-desc">Automatically assign new tasks to yourself</span>
                </div>
                <div className={`toggle ${prefs.autoAssign ? "active" : ""} ${toggleAnim === 'autoAssign' ? "jiggle" : ""}`}>
                  <div className="toggle-knob"></div>
                </div>
              </div>

              <div className="pref-item" onClick={() => { onPrefUpdate({ ...prefs, enableJiggle: !prefs.enableJiggle }); setToggleAnim('enableJiggle'); setTimeout(() => setToggleAnim(null), 300) }}>
                <div className="pref-text">
                  <span className="pref-label">Impact Jiggle</span>
                  <span className="pref-desc">Shake task slightly when closing subtasks or details</span>
                </div>
                <div className={`toggle ${prefs.enableJiggle ? "active" : ""} ${toggleAnim === 'enableJiggle' ? "jiggle" : ""}`}>
                  <div className="toggle-knob"></div>
                </div>
              </div>

              <div className="sort-section">
                <span className="sort-label">Hold Delay</span>
                <div className={`dropdown ${holdDelayOpen ? "open" : ""}`}>
                  <div className="dropdown-trigger" onClick={() => setHoldDelayOpen(!holdDelayOpen)}>
                    <span>{prefs.holdDelay / 1000}s</span>
                    <svg className="dropdown-arrow" viewBox="0 0 24 24">
                      <path d="M6 9l6 6 6-6" />
                    </svg>
                  </div>
                  <div className="dropdown-menu">
                    {[200, 500, 1000].map(val => (
                      <div
                        key={val}
                        className={`dropdown-item ${prefs.holdDelay === val ? "active" : ""}`}
                        onClick={() => { onPrefUpdate({ ...prefs, holdDelay: val }); setHoldDelayOpen(false) }}
                      >{val / 1000}s</div>
                    ))}
                  </div>
                </div>
              </div>

              <div className="sort-section">
                <span className="sort-label">Sort Tasks By</span>
                <div className={`dropdown ${selectOpen ? "open" : ""}`}>
                  <div className="dropdown-trigger" onClick={() => setSelectOpen(!selectOpen)}>
                    <span>{prefs.sort === "newest" ? "Created (Newest First)" : "Due Date (Closest First)"}</span>
                    <svg className="dropdown-arrow" viewBox="0 0 24 24">
                      <path d="M6 9l6 6 6-6" />
                    </svg>
                  </div>
                  <div className="dropdown-menu">
                    <div
                      className={`dropdown-item ${prefs.sort === "newest" ? "active" : ""}`}
                      onClick={() => { onPrefUpdate({ ...prefs, sort: "newest" }); setSelectOpen(false) }}
                    >Created (Newest First)</div>
                    <div
                      className={`dropdown-item ${prefs.sort === "due_closest" ? "active" : ""}`}
                      onClick={() => { onPrefUpdate({ ...prefs, sort: "due_closest" }); setSelectOpen(false) }}
                    >Due Date (Closest First)</div>
                  </div>
                </div>
              </div>

            </div>
          )}
        </div>

      </div>
    </div>
  )
}

export default App
