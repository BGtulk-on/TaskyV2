import { useState, useRef, useEffect, useLayoutEffect } from 'react'
import axios from 'axios'
import { GoogleLogin } from '@react-oauth/google'
import { compressAvatarFile } from '../utils/image'
import { validateUsername, validatePassword, validateEmail } from '../utils/validation'
import './Auth.css'

const GOOGLE_CLIENT_ID = import.meta.env.VITE_GOOGLE_CLIENT_ID

function Auth({ onLogin, onGuest, authError = '', onClearAuthError }) {
    const [isLogin, setIsLogin] = useState(true)
    const [isAnimating, setIsAnimating] = useState(false)
    const [isExiting, setIsExiting] = useState(false)
    const [form, setForm] = useState({
        username: "",
        email: "",
        password: "",
        profile_pic: ""
    })
    const [err, setErr] = useState("")
    const [loading, setLoading] = useState(false)

    const toggleTimerRef = useRef(null)
    const exitTimerRef = useRef(null)
    const oauthWrapRef = useRef(null)
    const [googleBtnWidth, setGoogleBtnWidth] = useState(null)

    useLayoutEffect(() => {
        const el = oauthWrapRef.current
        if (!el) return

        const updateWidth = () => {
            const measured = Math.floor(el.getBoundingClientRect().width)
            if (!measured) return
            const clamped = Math.min(400, Math.max(200, measured))
            setGoogleBtnWidth(prev => (prev === clamped ? prev : clamped))
        }

        updateWidth()

        if (typeof ResizeObserver === 'undefined') return
        const observer = new ResizeObserver(updateWidth)
        observer.observe(el)
        return () => observer.disconnect()
    }, [])

    useEffect(() => {
        return () => {
            if (toggleTimerRef.current) clearTimeout(toggleTimerRef.current)
            if (exitTimerRef.current) clearTimeout(exitTimerRef.current)
        }
    }, [])

    const displayErr = err || authError

    const clearErrors = () => {
        setErr("")
        if (authError && onClearAuthError) onClearAuthError()
    }

    const scheduleLoginExit = (user, token) => {
        setIsExiting(true)
        if (exitTimerRef.current) clearTimeout(exitTimerRef.current)
        exitTimerRef.current = setTimeout(() => {
            exitTimerRef.current = null
            onLogin(user, token)
        }, 450)
    }

    const toggleMode = () => {
        setIsAnimating(true)
        if (toggleTimerRef.current) clearTimeout(toggleTimerRef.current)
        toggleTimerRef.current = setTimeout(() => {
            toggleTimerRef.current = null
            setIsLogin(prev => !prev)
            clearErrors()
            setIsAnimating(false)
        }, 300)
    }

    const handleFile = async (e) => {
        const file = e.target.files?.[0]
        e.target.value = ""
        if (!file) return

        clearErrors()
        try {
            const compressed = await compressAvatarFile(file)
            setForm(prev => ({ ...prev, profile_pic: compressed }))
        } catch (fileErr) {
            setErr(fileErr.message || "Invalid image file")
        }
    }

    const submit = async (e) => {
        e.preventDefault()
        clearErrors()

        const trimmedUsername = form.username.trim()
        const trimmedEmail = form.email.trim()

        if (!isLogin) {
            const usernameErr = validateUsername(trimmedUsername)
            if (usernameErr) return setErr(usernameErr)

            const passwordErr = validatePassword(form.password)
            if (passwordErr) return setErr(passwordErr)

            const emailErr = validateEmail(trimmedEmail)
            if (emailErr) return setErr(emailErr)
        }

        setLoading(true)
        try {
            const url = isLogin ? "/api/login" : "/api/register"
            const payload = isLogin
                ? { username: trimmedUsername, password: form.password }
                : { ...form, username: trimmedUsername, email: trimmedEmail }
            const res = await axios.post(url, payload)

            if (res.data.message === 'success') {
                scheduleLoginExit(res.data.user, res.data.token)
            }
        } catch (submitErr) {
            setErr(submitErr.response?.data?.error || "Error")
        } finally {
            setLoading(false)
        }
    }

    const handleGoogleSuccess = async (credentialResponse) => {
        clearErrors()
        try {
            const res = await axios.post('/api/login_google', {
                token: credentialResponse.credential
            })
            if (res.data.message === 'success') {
                scheduleLoginExit(res.data.user, res.data.token)
            }
        } catch {
            setErr("Google Login Failed")
        }
    }

    const handleGithubLogin = () => {
        clearErrors()
        const clientId = import.meta.env.VITE_GITHUB_CLIENT_ID
        if (!clientId) {
            setErr("GitHub login is not configured")
            return
        }
        const bytes = new Uint8Array(16)
        crypto.getRandomValues(bytes)
        const state = Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('')
        sessionStorage.setItem('github_oauth_state', state)
        window.location.href = `https://github.com/login/oauth/authorize?client_id=${encodeURIComponent(clientId)}&scope=user:email&state=${encodeURIComponent(state)}`
    }

    return (
        <div className="auth-overlay">
            <form
                onSubmit={submit}
                className="auth-form"
                style={{
                    animation: isExiting ? "authPopOut 0.45s ease forwards" : (isAnimating ? "none" : "authPopIn 0.5s ease-out"),
                    transform: isAnimating ? "scale(0.95) translateY(10px)" : undefined,
                    opacity: isAnimating ? 0.5 : undefined,
                    transition: isAnimating ? "transform 0.3s cubic-bezier(0.25, 0.8, 0.25, 1), opacity 0.3s cubic-bezier(0.25, 0.8, 0.25, 1)" : undefined
                }}
            >
                <h2 className="auth-title">{isLogin ? "Login" : "Sign Up"}</h2>

                <Input
                    placeholder="Username"
                    value={form.username}
                    onChange={e => { setForm(prev => ({ ...prev, username: e.target.value })); clearErrors() }}
                />

                {!isLogin && (
                    <div className="auth-signup-fields">
                        <Input
                            placeholder="Email"
                            value={form.email}
                            type="email"
                            onChange={e => { setForm(prev => ({ ...prev, email: e.target.value })); clearErrors() }}
                        />
                        <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
                            <label htmlFor="file-upload" className="hover-btn auth-upload-label">
                                {form.profile_pic ? "Change Picture" : "Upload Profile Pic (< 4MB)"}
                            </label>
                            <input
                                id="file-upload"
                                type="file"
                                accept="image/*"
                                onChange={handleFile}
                                style={{ display: "none" }}
                            />
                            {form.profile_pic && (
                                <img
                                    src={form.profile_pic}
                                    alt="Preview"
                                    style={{ width: "40px", height: "40px", borderRadius: "50%", objectFit: "cover", border: "1px solid #333", animation: "popIn 0.3s cubic-bezier(0.175, 0.885, 0.32, 1.275)" }}
                                />
                            )}
                        </div>
                    </div>
                )}

                <Input
                    placeholder="Password"
                    type="password"
                    value={form.password}
                    onChange={e => {
                        const newPass = e.target.value
                        setForm(prev => ({ ...prev, password: newPass }))
                        clearErrors()
                    }}
                />

                {!isLogin && (
                    <div style={{ minHeight: '20px', display: 'flex', justifyContent: 'center', alignItems: 'center' }}>
                        {(() => {
                            const trimmedLen = form.username.trim().length
                            const rules = [
                                { valid: trimmedLen > 0 && trimmedLen <= 10, text: "Username: 1-10 characters" },
                                { valid: form.password.length >= 8, text: "Password: At least 8 characters" },
                                { valid: /[A-Z]/.test(form.password), text: "Password: One uppercase letter" },
                                { valid: /[a-z]/.test(form.password), text: "Password: One lowercase letter" },
                                { valid: /[0-9]/.test(form.password), text: "Password: One number" },
                                { valid: /[^A-Za-z0-9]/.test(form.password), text: "Password: One special symbol" },
                            ]

                            if (displayErr) {
                                return (
                                    <div style={{ color: "#f55", fontSize: "11px", animation: "shake 0.3s linear" }}>
                                        • {displayErr}
                                    </div>
                                )
                            }

                            const next = rules.find(r => !r.valid)

                            if (next) {
                                return (
                                    <div key={next.text} style={{ color: "#f16a50", fontSize: "11px", animation: "fadeIn 0.3s" }}>
                                        • {next.text}
                                    </div>
                                )
                            }
                            return (
                                <div style={{ color: "#4caf50", fontSize: "11px", animation: "fadeIn 0.3s" }}>
                                    ✓ All requirements met
                                </div>
                            )
                        })()}
                    </div>
                )}

                {isLogin && displayErr && (
                    <div style={{ color: "#f55", fontSize: "11px", textAlign: "center", animation: "shake 0.3s linear" }}>
                        • {displayErr}
                    </div>
                )}

                <button className="submit-btn" disabled={loading}>
                    {loading ? "..." : (isLogin ? "Enter" : "Create Account")}
                </button>

                <div style={{ textAlign: "center", fontSize: "12px", color: "#666", cursor: "pointer", marginTop: "16px", userSelect: "none" }}
                    onClick={toggleMode}>
                    {isLogin ? "Need an account? Sign up" : "Already have an account? Log in"}
                </div>

                <div style={{ borderTop: "1px solid #333", margin: "16px 0 8px 0" }}></div>

                {GOOGLE_CLIENT_ID && (
                    <div style={{ display: 'flex', justifyContent: 'center', marginBottom: '10px' }}>
                        <div ref={oauthWrapRef} style={{ width: '100%', minHeight: '40px', display: 'flex', justifyContent: 'center' }}>
                            {googleBtnWidth !== null && (
                                <GoogleLogin
                                    onSuccess={handleGoogleSuccess}
                                    onError={() => {
                                        clearErrors()
                                        setErr("Google Login Failed")
                                    }}
                                    theme="filled_black"
                                    shape="pill"
                                    width={String(googleBtnWidth)}
                                />
                            )}
                        </div>
                    </div>
                )}

                <div style={{ display: 'flex', justifyContent: 'center', marginBottom: '10px' }}>
                    <button type="button" onClick={handleGithubLogin} style={{
                        display: 'flex', alignItems: 'center', gap: '10px', justifyContent: 'center',
                        height: '40px', padding: '0 20px', borderRadius: '20px', border: '1px solid #333',
                        background: '#24292e', color: 'white', cursor: 'pointer',
                        fontSize: '14px', fontWeight: '500', width: '100%', boxSizing: 'border-box'
                    }}>
                        <svg height="20" viewBox="0 0 16 16" version="1.1" width="20" aria-hidden="true" fill="currentColor">
                            <path fillRule="evenodd" d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0016 8c0-4.42-3.58-8-8-8z"></path>
                        </svg>
                        Sign in with GitHub
                    </button>
                </div>

                <div style={{ borderTop: "1px solid #333", margin: "16px 0 8px 0" }}></div>

                <button type="button" onClick={onGuest} className="hover-btn auth-guest-btn">
                    Guest Mode (No Sign In)
                </button>
            </form>
        </div>
    )
}

function Input({ ...props }) {
    const [focused, setFocused] = useState(false)
    return (
        <input
            {...props}
            onFocus={() => setFocused(true)}
            onBlur={() => setFocused(false)}
            required
            className={`auth-input ${focused ? "focused" : ""}`}
        />
    )
}

export default Auth
