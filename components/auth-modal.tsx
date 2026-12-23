"use client"

import { useState } from "react"
import { useAuth } from "../lib/auth-context"
import { BOT_CHECK_MESSAGE, isBotCheckError, prepareFanBotCheck } from "../lib/fan-bot-check"

interface AuthModalProps {
  isOpen: boolean
  onClose: () => void
}

export default function AuthModal({ isOpen, onClose }: AuthModalProps) {
  const { signInWithGoogle, signInWithEmail, signUpWithEmail } = useAuth()
  const [mode, setMode] = useState<"sign-in" | "sign-up">("sign-in")
  const [email, setEmail] = useState("")
  const [password, setPassword] = useState("")
  const [error, setError] = useState("")
  const [loading, setLoading] = useState(false)

  if (!isOpen) return null

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    setError("")
    setLoading(true)

    try {
      if (mode === "sign-up") {
        await signUpWithEmail(email, password)
      } else {
        await signInWithEmail(email, password)
      }
      onClose()
    } catch (err) {
      if (err instanceof Error) {
        if (err.message.includes("email-already-in-use")) {
          setError("An account with this email already exists.")
        } else if (err.message.includes("wrong-password") || err.message.includes("invalid-credential")) {
          setError("Invalid email or password.")
        } else if (err.message.includes("weak-password")) {
          setError("Password must be at least 6 characters.")
        } else if (isBotCheckError(err)) {
          setError(BOT_CHECK_MESSAGE)
        } else {
          setError("Something went wrong. Please try again.")
        }
      }
    } finally {
      setLoading(false)
    }
  }

  const handleGoogle = async () => {
    setError("")
    setLoading(true)
    try {
      await signInWithGoogle()
      onClose()
    } catch (err) {
      if (err instanceof Error && !err.message.includes("popup-closed")) {
        setError("Google sign-in failed. Please try again.")
      }
    } finally {
      setLoading(false)
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center">
      {/* Backdrop */}
      <div
        className="absolute inset-0 bg-black/80 backdrop-blur-sm"
        onClick={onClose}
      />

      {/* Modal */}
      <div className="relative z-10 w-full max-w-sm mx-4 bg-black border border-white/10 p-8">
        <button
          onClick={onClose}
          className="absolute top-4 right-4 text-white/30 hover:text-white/60 transition-colors"
          aria-label="Close"
        >
          <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
          </svg>
        </button>

        <div className="text-center mb-8">
          <div className="flex items-center justify-center gap-2 mb-3">
            <span className="inline-block w-1.5 h-1.5 bg-amber-500" />
            <p className="text-amber-500 text-[10px] font-bold tracking-[0.25em] uppercase">
              TXMX BOXING
            </p>
            <span className="inline-block w-1.5 h-1.5 bg-amber-500" />
          </div>
          <h2 className="text-white text-2xl font-black tracking-tight uppercase">
            {mode === "sign-in" ? "Welcome Back" : "Join TXMX"}
          </h2>
          <p className="text-white/40 text-xs font-medium tracking-wide mt-2">
            {mode === "sign-in" ? "Sign in to your account" : "Create your free account"}
          </p>
        </div>

        {error && (
          <div className="bg-red-500/10 border border-red-500/20 p-3 mb-4">
            <p className="text-red-400 text-xs text-center">{error}</p>
          </div>
        )}

        <form onSubmit={handleSubmit} onFocus={() => void prepareFanBotCheck()} className="space-y-3 mb-5">
          <div>
            <label className="text-white/30 text-[9px] font-semibold tracking-widest uppercase mb-1.5 block">Email</label>
            <input
              type="email"
              placeholder="you@email.com"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              required
              className="w-full bg-white/5 border border-white/10 px-4 py-3 text-white text-sm placeholder:text-white/20 focus:outline-none focus:border-amber-500/40 transition-colors"
            />
          </div>
          <div>
            <label className="text-white/30 text-[9px] font-semibold tracking-widest uppercase mb-1.5 block">Password</label>
            <input
              type="password"
              placeholder="••••••••"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
              minLength={6}
              className="w-full bg-white/5 border border-white/10 px-4 py-3 text-white text-sm placeholder:text-white/20 focus:outline-none focus:border-amber-500/40 transition-colors"
            />
          </div>
          <button
            type="submit"
            disabled={loading}
            className="w-full bg-amber-500 text-black font-semibold text-[11px] tracking-widest uppercase px-6 py-3 hover:bg-amber-400 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {loading ? (
              <span className="flex items-center justify-center gap-2">
                <span className="animate-spin w-4 h-4 border-2 border-black border-t-transparent rounded-full" />
                {mode === "sign-in" ? "SIGNING IN..." : "CREATING ACCOUNT..."}
              </span>
            ) : mode === "sign-in" ? (
              "SIGN IN"
            ) : (
              "CREATE ACCOUNT"
            )}
          </button>
        </form>

        <div className="flex items-center gap-3 mb-5">
          <div className="flex-1 h-px bg-white/5" />
          <span className="text-white/20 text-[9px] font-semibold tracking-widest">OR</span>
          <div className="flex-1 h-px bg-white/5" />
        </div>

        <button
          onClick={handleGoogle}
          disabled={loading}
          className="w-full flex items-center justify-center gap-3 bg-white/5 border border-white/10 text-white font-semibold text-[11px] tracking-widest uppercase px-6 py-3 hover:bg-white/10 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
        >
          <svg className="w-4 h-4" viewBox="0 0 24 24">
            <path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92a5.06 5.06 0 01-2.2 3.32v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.1z" />
            <path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" />
            <path fill="#FBBC05" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z" />
            <path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z" />
          </svg>
          Continue with Google
        </button>

        <p className="text-center mt-6">
          <button
            onClick={() => {
              setMode(mode === "sign-in" ? "sign-up" : "sign-in")
              setError("")
            }}
            className="text-white/30 text-[11px] font-medium tracking-wide hover:text-white/60 transition-colors"
          >
            {mode === "sign-in"
              ? "Don't have an account? Sign up"
              : "Already have an account? Sign in"}
          </button>
        </p>
      </div>
    </div>
  )
}
