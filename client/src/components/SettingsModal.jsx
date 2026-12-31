import { useState, useRef, useEffect } from 'react'
import axios from 'axios'
import { compressAvatarFile } from '../utils/image'
import { validateUsername, validatePassword } from '../utils/validation'

function SettingsModal({ user, onUpdate, prefs, onPrefUpdate, onOpenMcp, onClose }) {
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

  const toggleTimerRef = useRef(null)
  const closeTimerRef = useRef(null)

  useEffect(() => {
    return () => {
      if (toggleTimerRef.current) clearTimeout(toggleTimerRef.current)
      if (closeTimerRef.current) clearTimeout(closeTimerRef.current)
    }
  }, [])

  const triggerToggleAnim = (key) => {
    setToggleAnim(key)
    if (toggleTimerRef.current) clearTimeout(toggleTimerRef.current)
    toggleTimerRef.current = setTimeout(() => {
      toggleTimerRef.current = null
      setToggleAnim(null)
    }, 300)
  }

  const handleClose = () => {
    if (isClosing) return
    setIsClosing(true)
    if (closeTimerRef.current) clearTimeout(closeTimerRef.current)
    closeTimerRef.current = setTimeout(() => {
      closeTimerRef.current = null
      onClose()
    }, 300)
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

              <div className="pref-item" onClick={() => { onPrefUpdate({ ...prefs, moveDone: !prefs.moveDone }); triggerToggleAnim('moveDone') }}>
                <div className="pref-text">
                  <span className="pref-label">Push Completed to Bottom</span>
                  <span className="pref-desc">Move done tasks to end of list</span>
                </div>
                <div className={`toggle ${prefs.moveDone ? "active" : ""} ${toggleAnim === 'moveDone' ? "jiggle" : ""}`}>
                  <div className="toggle-knob"></div>
                </div>
              </div>

              <div className="pref-item" onClick={() => { onPrefUpdate({ ...prefs, autoNewTask: !prefs.autoNewTask }); triggerToggleAnim('autoNewTask') }}>
                <div className="pref-text">
                  <span className="pref-label">Auto New Task</span>
                  <span className="pref-desc">Continue creating tasks after pressing Enter</span>
                </div>
                <div className={`toggle ${prefs.autoNewTask ? "active" : ""} ${toggleAnim === 'autoNewTask' ? "jiggle" : ""}`}>
                  <div className="toggle-knob"></div>
                </div>
              </div>

              <div className="pref-item" onClick={() => { onPrefUpdate({ ...prefs, autoAssign: !prefs.autoAssign }); triggerToggleAnim('autoAssign') }}>
                <div className="pref-text">
                  <span className="pref-label">Auto Assign</span>
                  <span className="pref-desc">Automatically assign new tasks to yourself</span>
                </div>
                <div className={`toggle ${prefs.autoAssign ? "active" : ""} ${toggleAnim === 'autoAssign' ? "jiggle" : ""}`}>
                  <div className="toggle-knob"></div>
                </div>
              </div>

              <div className="pref-item" onClick={() => { onPrefUpdate({ ...prefs, enableJiggle: !prefs.enableJiggle }); triggerToggleAnim('enableJiggle') }}>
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

              {onOpenMcp && (
                <button
                  type="button"
                  className="settings-mcp-row"
                  onClick={onOpenMcp}
                >
                  <div className="pref-text">
                    <span className="pref-label">AI Agents (MCP)</span>
                    <span className="pref-desc">Manage API keys &amp; agent setup</span>
                  </div>
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <polyline points="9 18 15 12 9 6" />
                  </svg>
                </button>
              )}

            </div>
          )}
        </div>

      </div>
    </div>
  )
}

export default SettingsModal
