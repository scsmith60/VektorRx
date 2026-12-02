import { useEffect, useState } from 'react'

const HOLD_MS = 3400
const FADE_MS = 600

/**
 * VektorRx splash intro: animated brand artwork (upward vector arrow + DNA helix + Rx mark).
 * Plays /vektorrx-splash.mp4 (H.264, hardware-decoded, same file as the one in public/)
 * full-screen with object-cover — no letterboxing, side panels or loading bar.
 * Click / any key skips; replay from the header "Splash Intro" button.
 *
 * Users with reduced-motion preference get the still 4K frame instead.
 */
export function SplashScreen({ onDone }: { onDone: () => void }) {
  const [leaving, setLeaving] = useState(false)
  const [reducedMotion] = useState(() => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false)

  useEffect(() => {
    const hold = window.setTimeout(() => setLeaving(true), HOLD_MS)
    return () => window.clearTimeout(hold)
  }, [])

  useEffect(() => {
    if (!leaving) return
    const t = window.setTimeout(onDone, FADE_MS)
    return () => window.clearTimeout(t)
  }, [leaving, onDone])

  useEffect(() => {
    const skip = () => setLeaving(true)
    window.addEventListener('keydown', skip)
    return () => window.removeEventListener('keydown', skip)
  }, [])

  return (
    <div
      role="dialog"
      aria-label="VektorRx intro"
      onClick={() => setLeaving(true)}
      className="fixed inset-0 z-[100] cursor-pointer overflow-hidden bg-obsidian-950"
      style={{ opacity: leaving ? 0 : 1, transition: `opacity ${FADE_MS}ms ease-in-out` }}
    >
      {reducedMotion ? (
        <img
          src="/splash-4k.jpg"
          alt="VektorRx - Pharma Pricing & Contracts Command Center"
          draggable={false}
          className="anim-splash absolute inset-0 h-full w-full select-none object-cover object-center"
        />
      ) : (
        <video
          src="/vektorrx-splash.mp4"
          poster="/splash-4k.jpg"
          autoPlay
          loop
          muted
          playsInline
          preload="auto"
          aria-label="VektorRx intro animation"
          className="anim-splash-animated pointer-events-none absolute inset-0 h-full w-full object-cover object-center"
        />
      )}
      {/* Subtle edge darkening so the artwork sits on the obsidian background without letterboxing. */}
      <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_at_center,transparent_55%,rgba(2,5,12,0.55)_100%)]" />
      <div className="absolute bottom-6 left-1/2 -translate-x-1/2 whitespace-nowrap text-[11px] tracking-[0.25em] text-slate-300/80">CLICK OR PRESS ANY KEY TO CONTINUE</div>
    </div>
  )
}
