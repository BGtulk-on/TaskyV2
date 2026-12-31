import { useState, useRef, useEffect, useCallback } from 'react'
import './HelpModal.css'

const VIDEO_BASE = `${import.meta.env.BASE_URL}help-videos/`

const HELP_SECTIONS = [
  {
    id: 'projects-subtasks',
    title: 'Projects & Subtasks',
    description:
      'Break any project into nested subtasks as deep as you need. Click any task row to expand or collapse its branch.',
    icon: (
      <svg className="help-nav-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M6 3v12" />
        <circle cx="18" cy="6" r="3" />
        <circle cx="6" cy="18" r="3" />
        <path d="M18 9a9 9 0 0 1-9 9" />
      </svg>
    ),
    tipsDesktop: [
      { key: 'Click bg + Enter', text: 'Create a new top-level project' },
      { key: 'Enter', text: 'Add a subtask under the selected task' },
      { key: 'Click task', text: 'Show or hide nested subtasks' }
    ],
    tipsMobile: [
      { key: 'Double-tap bg', text: 'Create a new top-level project' },
      { key: 'Swipe right', text: 'Add a subtask under a task' },
      { key: 'Tap task', text: 'Show or hide nested subtasks' }
    ]
  },
  {
    id: 'hold-menu',
    title: 'Hold for Details',
    description:
      'Press and hold a task until the orange wave finishes sweeping across the text to reveal its details panel and quick actions.',
    icon: (
      <svg className="help-nav-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <circle cx="12" cy="12" r="9" />
        <circle cx="12" cy="12" r="3" />
        <path d="M12 3v2" />
        <path d="M12 19v2" />
      </svg>
    ),
    tipsDesktop: [
      { key: 'Hold task', text: 'Open or close Details and inline actions' },
      { key: '[done] / [rename]', text: 'Toggle completion or rename in place' },
      { key: 'Up to 2', text: 'Keep two task detail panels open side by side' }
    ],
    tipsMobile: [
      { key: 'Hold task', text: 'Open or close Details and inline actions' },
      { key: '[done] / [rename]', text: 'Toggle completion or rename in place' },
      { key: '[delete]', text: 'Remove a task and its subtasks after confirm' }
    ]
  },
  {
    id: 'edit-fields',
    title: 'Edit Fields & Dates',
    description:
      'Press and hold or click the edit icon on any Details card to edit Markdown description, dates, priority, or links. Tasks assigned to you show a wavy coral underline.',
    icon: (
      <svg className="help-nav-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <rect x="3" y="4" width="18" height="18" rx="2" ry="2" />
        <line x1="16" y1="2" x2="16" y2="6" />
        <line x1="8" y1="2" x2="8" y2="6" />
        <line x1="3" y1="10" x2="21" y2="10" />
      </svg>
    ),
    tipsDesktop: [
      { key: 'Hold or ✎', text: 'Edit Description, From/To dates, Priority, or Links' },
      { key: 'From / To', text: 'Add due dates for live countdown badges' },
      { key: 'Priority', text: 'Pick High, Medium, or Low to sort tasks' }
    ],
    tipsMobile: [
      { key: 'Hold or ✎', text: 'Edit Description, From/To dates, Priority, or Links' },
      { key: 'From / To', text: 'Add due dates for live countdown badges' },
      { key: 'Priority', text: 'Pick High, Medium, or Low to sort tasks' }
    ]
  },
  {
    id: 'sharing',
    title: 'Team Sharing',
    description:
      'Share any subtree with teammates by adding their username under Contributors. Overlapping avatars appear right beside shared tasks.',
    icon: (
      <svg className="help-nav-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2" />
        <circle cx="9" cy="7" r="4" />
        <path d="M23 21v-2a4 4 0 0 0-3-3.87" />
        <path d="M16 3.13a4 4 0 0 1 0 7.75" />
      </svg>
    ),
    tipsDesktop: [
      { key: '+ Add', text: 'Share a task subtree by adding a teammate’s username' },
      { key: 'Assigned', text: 'Hold or edit Assigned to tag contributors' },
      { key: '× chip', text: 'Remove a contributor from the task anytime' }
    ],
    tipsMobile: [
      { key: '+ Add', text: 'Share a task subtree by adding a teammate’s username' },
      { key: 'Assigned', text: 'Hold or edit Assigned to tag contributors' },
      { key: '× chip', text: 'Remove a contributor from the task anytime' }
    ]
  },
  {
    id: 'comments',
    title: 'Comments Timeline',
    description:
      'Discuss work directly inside each task using the Timeline. Switch between Write and Preview for Markdown notes, code, and links.',
    icon: (
      <svg className="help-nav-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
      </svg>
    ),
    tipsDesktop: [
      { key: 'Write / Preview', text: 'Format comments with Markdown before posting' },
      { key: 'Ctrl+Enter', text: 'Post a new comment or save an edit quickly' },
      { key: 'Edit / Delete', text: 'Manage your own comments from each card header' }
    ],
    tipsMobile: [
      { key: 'Write / Preview', text: 'Format comments with Markdown before posting' },
      { key: 'Comment', text: 'Tap Comment to post onto the task timeline' },
      { key: 'Refresh', text: 'Reload the timeline for teammates’ latest notes' }
    ]
  },
  {
    id: 'settings-prefs',
    title: 'Settings & Preferences',
    description:
      'Open the gear icon next to this guide to update your profile, avatar, and password, or tune how Tasky behaves.',
    icon: (
      <svg className="help-nav-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <circle cx="12" cy="12" r="3" />
        <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
      </svg>
    ),
    tipsDesktop: [
      { key: 'Hold Delay', text: 'Switch press-and-hold speed (0.2s, 0.5s, 1s)' },
      { key: 'Sort Tasks By', text: 'Order by newest created or closest due date' },
      { key: 'Auto toggles', text: 'Move done to bottom, auto-new task, auto-assign' }
    ],
    tipsMobile: [
      { key: 'Hold Delay', text: 'Switch press-and-hold speed (0.2s, 0.5s, 1s)' },
      { key: 'Sort Tasks By', text: 'Order by newest created or closest due date' },
      { key: 'Auto toggles', text: 'Move done to bottom, auto-new task, auto-assign' }
    ]
  }
]

function HelpVideoPlayer({ section }) {
  const [prefersReducedMotion] = useState(() =>
    typeof window !== 'undefined'
      ? window.matchMedia('(prefers-reduced-motion: reduce)').matches
      : false
  )
  const [status, setStatus] = useState('loading')
  const [isPlaying, setIsPlaying] = useState(!prefersReducedMotion)
  const [progress, setProgress] = useState(0)
  const [retryNonce, setRetryNonce] = useState(0)
  const videoRef = useRef(null)

  const handleTogglePlay = () => {
    const video = videoRef.current
    if (!video || status === 'error') return
    if (video.paused) {
      video.play()
        .then(() => setIsPlaying(true))
        .catch(() => setIsPlaying(false))
    } else {
      video.pause()
      setIsPlaying(false)
    }
  }

  const handleReplay = () => {
    const video = videoRef.current
    if (!video || status === 'error') return
    video.currentTime = 0
    setProgress(0)
    video.play()
      .then(() => setIsPlaying(true))
      .catch(() => setIsPlaying(false))
  }

  const handleRetry = () => {
    setStatus('loading')
    setProgress(0)
    setIsPlaying(!prefersReducedMotion)
    setRetryNonce((n) => n + 1)
  }

  const handleTimeUpdate = (e) => {
    const video = e.currentTarget
    if (!video.duration || !Number.isFinite(video.duration)) return
    setProgress(Math.min(100, (video.currentTime / video.duration) * 100))
  }

  const videoSrc = `${VIDEO_BASE}${section.id}.mp4`
  const posterSrc = `${VIDEO_BASE}${section.id}.jpg`

  return (
    <div className="help-video-stage">
      {status !== 'error' && (
        <video
          key={retryNonce}
          ref={videoRef}
          className="help-video"
          src={videoSrc}
          poster={posterSrc}
          muted
          loop
          playsInline
          autoPlay={!prefersReducedMotion}
          preload="auto"
          aria-label={`${section.title} demo video`}
          onClick={handleTogglePlay}
          onLoadedData={() => setStatus('ready')}
          onCanPlay={() => setStatus('ready')}
          onPlay={() => setIsPlaying(true)}
          onPause={() => setIsPlaying(false)}
          onTimeUpdate={handleTimeUpdate}
          onError={() => {
            setStatus('error')
            setIsPlaying(false)
          }}
        />
      )}

      {status === 'loading' && (
        <div className="help-video-skeleton" aria-label="Loading demo clip" />
      )}

      {status === 'error' && (
        <div className="help-video-error" role="alert">
          <svg className="help-video-error-icon" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <circle cx="12" cy="12" r="10" />
            <line x1="12" y1="8" x2="12" y2="12" />
            <line x1="12" y1="16" x2="12.01" y2="16" />
          </svg>
          <span>This short clip couldn’t load right now.</span>
          <button type="button" className="help-video-retry-btn" onClick={handleRetry}>
            Try again
          </button>
        </div>
      )}

      {status === 'ready' && !isPlaying && (
        <button
          type="button"
          className="help-video-play-badge"
          onClick={handleTogglePlay}
          aria-label="Play demo clip"
        >
          <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
            <polygon points="7 4 20 12 7 20 7 4" />
          </svg>
        </button>
      )}

      {status === 'ready' && (
        <>
          <div className="help-video-controls">
            <button
              type="button"
              className="help-video-ctrl-btn"
              onClick={handleTogglePlay}
              aria-label={isPlaying ? 'Pause demo clip' : 'Play demo clip'}
              title={isPlaying ? 'Pause' : 'Play'}
            >
              {isPlaying ? (
                <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                  <rect x="6" y="4" width="4" height="16" rx="1" />
                  <rect x="14" y="4" width="4" height="16" rx="1" />
                </svg>
              ) : (
                <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                  <polygon points="6 4 20 12 6 20 6 4" />
                </svg>
              )}
            </button>
            <button
              type="button"
              className="help-video-ctrl-btn"
              onClick={handleReplay}
              aria-label="Replay demo clip"
              title="Replay"
            >
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <polyline points="1 4 1 10 7 10" />
                <path d="M3.51 15a9 9 0 1 0 2.13-9.36L1 10" />
              </svg>
            </button>
          </div>
          <div className="help-video-progress" aria-hidden="true">
            <div className="help-video-progress-fill" style={{ width: `${progress}%` }} />
          </div>
        </>
      )}
    </div>
  )
}

function HelpModal({ isMobile = false, onClose }) {
  const [activeIndex, setActiveIndex] = useState(0)
  const [isClosing, setIsClosing] = useState(false)
  const closeTimerRef = useRef(null)
  const tabRefs = useRef({})

  const handleClose = useCallback(() => {
    if (isClosing) return
    setIsClosing(true)
    if (closeTimerRef.current) clearTimeout(closeTimerRef.current)
    closeTimerRef.current = setTimeout(() => {
      closeTimerRef.current = null
      onClose()
    }, 300)
  }, [isClosing, onClose])

  useEffect(() => {
    return () => {
      if (closeTimerRef.current) clearTimeout(closeTimerRef.current)
    }
  }, [])

  useEffect(() => {
    const prevBodyOverflow = document.body.style.overflow
    const prevHtmlOverflow = document.documentElement.style.overflow
    const prevBodyOverscroll = document.body.style.overscrollBehavior
    const prevHtmlOverscroll = document.documentElement.style.overscrollBehavior

    document.body.style.overflow = 'hidden'
    document.documentElement.style.overflow = 'hidden'
    document.body.style.overscrollBehavior = 'none'
    document.documentElement.style.overscrollBehavior = 'none'

    return () => {
      document.body.style.overflow = prevBodyOverflow
      document.documentElement.style.overflow = prevHtmlOverflow
      document.body.style.overscrollBehavior = prevBodyOverscroll
      document.documentElement.style.overscrollBehavior = prevHtmlOverscroll
    }
  }, [])

  useEffect(() => {
    const onKeyDown = (e) => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        handleClose()
        return
      }

      const activeEl = document.activeElement
      if (activeEl?.closest?.('.help-video-stage')) return

      if (!isMobile && e.key === 'ArrowDown') {
        e.preventDefault()
        setActiveIndex((idx) => (idx + 1) % HELP_SECTIONS.length)
      } else if (!isMobile && e.key === 'ArrowUp') {
        e.preventDefault()
        setActiveIndex((idx) => (idx - 1 + HELP_SECTIONS.length) % HELP_SECTIONS.length)
      } else if (isMobile && e.key === 'ArrowRight') {
        e.preventDefault()
        setActiveIndex((idx) => (idx + 1) % HELP_SECTIONS.length)
      } else if (isMobile && e.key === 'ArrowLeft') {
        e.preventDefault()
        setActiveIndex((idx) => (idx - 1 + HELP_SECTIONS.length) % HELP_SECTIONS.length)
      }
    }

    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [handleClose, isMobile])

  useEffect(() => {
    const activeSection = HELP_SECTIONS[activeIndex]
    const btn = tabRefs.current[activeSection.id]
    if (btn && typeof btn.scrollIntoView === 'function') {
      btn.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    }
  }, [activeIndex])

  const section = HELP_SECTIONS[activeIndex]
  const tips = isMobile ? section.tipsMobile : section.tipsDesktop
  const total = HELP_SECTIONS.length

  return (
    <div
      className={`modal-overlay help-modal-overlay ${isClosing ? 'closing' : ''}`}
      onClick={(e) => {
        e.stopPropagation()
        handleClose()
      }}
    >
      <div
        className={`help-modal ${isClosing ? 'closing' : ''}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby="help-modal-title"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="help-header">
          <div className="help-header-left">
            <h2 id="help-modal-title" className="help-title">How to use Tasky</h2>
            <span className="help-step-badge">{activeIndex + 1} / {total}</span>
          </div>
          <button
            type="button"
            className="help-close-btn"
            onClick={handleClose}
            aria-label="Close help guide"
          >
            ✕
          </button>
        </div>

        <div className="help-body">
          <nav
            className="help-sidebar"
            role="tablist"
            aria-label="Help sections"
            aria-orientation={isMobile ? 'horizontal' : 'vertical'}
          >
            {HELP_SECTIONS.map((item, idx) => {
              const isActive = idx === activeIndex
              return (
                <button
                  key={item.id}
                  ref={(el) => { tabRefs.current[item.id] = el }}
                  id={`help-tab-${item.id}`}
                  type="button"
                  role="tab"
                  aria-selected={isActive}
                  aria-controls={`help-panel-${item.id}`}
                  className={`help-nav-item ${isActive ? 'active' : ''}`}
                  onClick={() => setActiveIndex(idx)}
                >
                  {item.icon}
                  <span className="help-nav-label">{item.title}</span>
                </button>
              )
            })}
          </nav>

          <div
            key={section.id}
            id={`help-panel-${section.id}`}
            role="tabpanel"
            aria-labelledby={`help-tab-${section.id}`}
            className="help-content"
          >
            <HelpVideoPlayer key={section.id} section={section} />

            <div className="help-text-block">
              <h3 className="help-section-heading">{section.title}</h3>
              <p className="help-section-desc">{section.description}</p>
              <ul className="help-tips">
                {tips.map((tip) => (
                  <li key={tip.key} className="help-tip-item">
                    <kbd className="help-kbd">{tip.key}</kbd>
                    <span className="help-tip-text">{tip.text}</span>
                  </li>
                ))}
              </ul>
            </div>
          </div>
        </div>

        <div className="help-footer">
          <button
            type="button"
            className="help-nav-btn"
            disabled={activeIndex === 0}
            onClick={() => setActiveIndex((idx) => Math.max(0, idx - 1))}
          >
            <span aria-hidden="true">←</span>
            <span>Prev</span>
          </button>

          <span className="help-footer-count">{activeIndex + 1} of {total}</span>

          <button
            type="button"
            className="help-nav-btn help-nav-btn--next"
            disabled={activeIndex === total - 1}
            onClick={() => setActiveIndex((idx) => Math.min(total - 1, idx + 1))}
          >
            <span>Next</span>
            <span aria-hidden="true">→</span>
          </button>
        </div>
      </div>
    </div>
  )
}

export default HelpModal
