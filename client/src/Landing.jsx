import { useRef, useEffect } from 'react'
import './Landing.css'

const LIST_ITEMS = [
    { t: 'Security', d: 'Your data is encrypted and protected at all times.' },
    { t: 'Personal Focus', d: 'Perfect for daily todos and small/big projects.' },
    { t: 'Team Collab', d: 'Share subtrees with your team in real time.' }
]

function Landing({ onGo }) {
    const cardRef = useRef(null)
    const rafRef = useRef(null)
    const pendingTiltRef = useRef(null)

    useEffect(() => {
        return () => {
            if (rafRef.current !== null) {
                cancelAnimationFrame(rafRef.current)
                rafRef.current = null
            }
        }
    }, [])

    function handle_move(e) {
        const rect = e.currentTarget.getBoundingClientRect()
        const x = (e.clientX - rect.left) / rect.width - 0.5
        const y = (e.clientY - rect.top) / rect.height - 0.5
        pendingTiltRef.current = { x: x * 20, y: y * -20 }

        if (rafRef.current !== null) return
        rafRef.current = requestAnimationFrame(() => {
            rafRef.current = null
            const card = cardRef.current
            const tilt = pendingTiltRef.current
            if (!card || !tilt) return
            card.style.transform = `perspective(1000px) rotateX(${tilt.y}deg) rotateY(${tilt.x}deg) scale3d(1.05, 1.05, 1.05)`
            card.style.transition = tilt.x === 0 ? 'transform 0.5s' : 'transform 0.1s'
        })
    }

    function reset_tilt() {
        if (rafRef.current !== null) {
            cancelAnimationFrame(rafRef.current)
            rafRef.current = null
        }
        pendingTiltRef.current = null
        const card = cardRef.current
        if (!card) return
        card.style.transform = 'perspective(1000px) rotateX(0deg) rotateY(0deg) scale3d(1.05, 1.05, 1.05)'
        card.style.transition = 'transform 0.5s'
    }

    return (
        <div className="main_wrap">
            <nav className="nav_bar fade_up" style={{ animationDelay: '0.1s' }}>
                <div className="lg_txt">Tasky</div>

                <a href="https://github.com/BGtulk-on/TaskyV2" target="_blank" rel="noopener noreferrer" className="gh_lnk" data-tip="Yes, it's open source!">GitHub</a>
            </nav>

            <header className="hero_split">
                <div className="hero_left fade_up" style={{ animationDelay: '0.3s' }}>
                    <h1 className="main_titl">
                        Every task can be <span>reduced</span> to smaller ones
                    </h1>
                    <p className="sub_txt">
                        Built for big company projects and personal daily use. Scale your productivity with nested trees and team sharing.
                    </p>

                    <div className="btn_box">
                        <button className="btn_st p_btn pulse_btn" onClick={onGo}>Create your first task</button>
                    </div>
                </div>

                <div className="hero_right fade_up" style={{ animationDelay: '0.5s' }}>
                    <div
                        ref={cardRef}
                        className="img_card"
                        onMouseMove={handle_move}
                        onMouseLeave={reset_tilt}
                        style={{
                            transform: 'perspective(1000px) rotateX(0deg) rotateY(0deg) scale3d(1.05, 1.05, 1.05)',
                            transition: 'transform 0.5s'
                        }}
                    >
                        <div className="img_preview">
                            <img src="/image.png" alt="app preview" width="920" height="903" decoding="async" fetchPriority="high" />
                        </div>
                    </div>
                </div>
            </header>

            <section className="feat_grid">
                {LIST_ITEMS.map((x, i) => (
                    <div key={i} className="feat_card fade_up" style={{ animationDelay: (0.7 + i * 0.1) + 's' }}>
                        <div className="c_titl">{x.t}</div>
                        <div className="c_desc">{x.d}</div>
                    </div>
                ))}
            </section>

            <footer className="fade_up" style={{ padding: '32px', opacity: 0.5, fontSize: '14px', animationDelay: '1s' }}>
                © 2026 Tasky | Made with &lt;3 by <a href="https://bgtulk.dev" target="_blank" rel="noopener noreferrer" style={{ color: 'inherit' }}>BGtulk</a> | <a href="https://github.com/BGtulk-on/TaskyV2" target="_blank" rel="noopener noreferrer" style={{ color: 'inherit' }}>GitHub Repo</a>
            </footer>
        </div>
    )
}

export default Landing
