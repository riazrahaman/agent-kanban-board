import { useEffect, useRef, useState } from 'react'
import { ASK_SCOPE_NOTE, ASK_UNCONFIGURED_NOTE } from '../lib/aboutContent'
import {
  AskError,
  MAX_ASK_HISTORY,
  askQuestion,
  formatAskError,
  getAskConfig,
  readStoredAskPass,
  writeStoredAskPass,
  type AskConfig,
  type AskMode,
  type AskSource,
  type AskTurn,
} from '../lib/ask'
import SafeMarkdown from './SafeMarkdown'

type ChatMessage = {
  id: string
  role: 'user' | 'assistant'
  content: string
  model?: string
  provider?: string
  fallback?: boolean
  fast_path?: boolean
  verified?: boolean
  sources?: Array<string | AskSource>
  mode?: AskMode
  question?: string
}

type Props = {
  open: boolean
  onClose: () => void
  config: AskConfig | null
  onConfigChange?: (cfg: AskConfig) => void
  projects?: string[]
}

const SUGGESTED_PROMPTS = [
  { chip: 'Why claims expire', ask: 'Why do claims expire?' },
  { chip: 'The two 409s', ask: 'What are the two different 409 responses?' },
  { chip: 'The reaper', ask: 'What does the lease reaper do?' },
  { chip: 'Blocked cards', ask: 'Which cards are currently blocked or stalled?' },
]

function sourceLabel(src: string | AskSource): string {
  if (typeof src === 'string') return src
  if (typeof src.label === 'string' && src.label) return src.label
  if (typeof src.file === 'string' && src.file) return src.file
  if (typeof src.id === 'string' && src.id) return src.id
  if (typeof src.title === 'string' && src.title) return src.title
  return 'source'
}

export default function AskDrawer({
  open,
  onClose,
  config,
  onConfigChange,
  projects = [],
}: Props) {
  const [password, setPassword] = useState(() => readStoredAskPass())
  const [unlockInput, setUnlockInput] = useState('')
  const [unlockError, setUnlockError] = useState<string | null>(null)
  const [unlocking, setUnlocking] = useState(false)
  const [unlocked, setUnlocked] = useState<boolean>(() => Boolean(config?.provider))

  const [messages, setMessages] = useState<ChatMessage[]>([])
  const [draft, setDraft] = useState('')
  const [selectedProject, setSelectedProject] = useState('all')
  const [asking, setAsking] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const closeRef = useRef<HTMLButtonElement>(null)
  const endRef = useRef<HTMLDivElement>(null)
  const msgSeq = useRef(0)

  // Sync unlocked flag whenever the parent resolves config with a valid password.
  useEffect(() => {
    if (config?.enabled && config.provider !== undefined) {
      setUnlocked(true)
      const stored = readStoredAskPass()
      if (stored) setPassword(stored)
    }
  }, [config])

  // Close on Escape and move focus into the drawer when opened.
  useEffect(() => {
    if (!open) return
    closeRef.current?.focus({ preventScroll: true })
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return
      if (e.key === 'Escape') onClose()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [open, onClose])

  // Keep the latest reply in view (respecting prefers-reduced-motion).
  useEffect(() => {
    if (!open) return
    const behavior =
      typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches
        ? 'auto'
        : 'smooth'
    endRef.current?.scrollIntoView({ behavior, block: 'end' })
  }, [messages.length, asking, open])

  if (!open) return null

  const nextId = () => `ask-msg-${++msgSeq.current}`

  const handleUnlock = async () => {
    const candidate = unlockInput.trim()
    if (!candidate || unlocking) return
    setUnlocking(true)
    setUnlockError(null)
    try {
      const cfg = await getAskConfig(candidate)
      onConfigChange?.(cfg)
      if (!cfg.enabled) {
        setUnlockError('Ask-the-Board is not configured on this server.')
        return
      }
      if (cfg.provider === undefined) {
        writeStoredAskPass('')
        setPassword('')
        setUnlocked(false)
        setUnlockError('Wrong password.')
        return
      }
      writeStoredAskPass(candidate)
      setPassword(candidate)
      setUnlockInput('')
      setUnlocked(true)
    } catch (err) {
      setUnlockError(formatAskError(err))
    } finally {
      setUnlocking(false)
    }
  }

  const handleLock = () => {
    writeStoredAskPass('')
    setPassword('')
    setUnlocked(false)
    setUnlockError(null)
    setError(null)
  }

  const handleClear = () => {
    setMessages([])
    setError(null)
  }

  const sendQuestion = async (rawQuestion: string, mode: AskMode = 'short') => {
    const q = rawQuestion.trim()
    if (!q || asking) return
    if (q.length < 3) {
      setError('Ask a question between 3 and 500 characters.')
      return
    }

    const activePassword = password || readStoredAskPass()
    if (!activePassword) {
      setUnlocked(false)
      setUnlockError('Enter the access password to continue.')
      return
    }

    const history: AskTurn[] = messages
      .slice(-MAX_ASK_HISTORY)
      .map((m) => ({ role: m.role, content: m.content }))

    setAsking(true)
    setError(null)
    setDraft('')

    const userMsg: ChatMessage = {
      id: nextId(),
      role: 'user',
      content: mode === 'deep' ? `${q} (deeper)` : q,
    }
    setMessages((prev) => [...prev, userMsg])

    try {
      const res = await askQuestion(q, activePassword, { history, mode })
      const assistantMsg: ChatMessage = {
        id: nextId(),
        role: 'assistant',
        content: res.answer,
        model: res.model,
        provider: res.provider,
        fallback: res.fallback,
        fast_path: res.fast_path,
        verified: res.verified,
        sources: res.sources,
        mode,
        question: q,
      }
      setMessages((prev) => [...prev, assistantMsg])
      if (res.model && config) {
        onConfigChange?.({ ...config, model: res.model, provider: res.provider ?? config.provider })
      }
    } catch (err) {
      if (err instanceof AskError && (err.status === 401 || err.code === 'invalid_pass')) {
        writeStoredAskPass('')
        setPassword('')
        setUnlocked(false)
        setUnlockError('Wrong password.')
      }
      setError(formatAskError(err))
    } finally {
      setAsking(false)
    }
  }

  const trimmedDraft = draft.trim()
  const modelLabel = config?.model
  const activeProject =
    selectedProject !== 'all' && projects.includes(selectedProject) ? selectedProject : 'all'
  const lastAssistantIdx = messages.reduce(
    (acc, msg, idx) => (msg.role === 'assistant' ? idx : acc),
    -1,
  )

  const handleQuickStatus = () => {
    const q =
      activeProject === 'all'
        ? 'What is the status of the board?'
        : `What is the status of project ${activeProject}?`
    void sendQuestion(q)
  }

  const handleQuickBlocked = () => {
    const q =
      activeProject === 'all'
        ? 'Which cards are blocked?'
        : `Which cards are blocked in project ${activeProject}?`
    void sendQuestion(q)
  }

  return (
    <>
      <div
        data-testid="ask-drawer-backdrop"
        className="fixed inset-0 z-40 bg-black/40 dark:bg-black/60 sm:hidden"
        onClick={onClose}
        aria-hidden="true"
      />
      <aside
        role="dialog"
        aria-modal="false"
        aria-label="Ask the board"
        data-testid="ask-drawer"
        className="fixed inset-x-0 bottom-0 z-50 flex h-[85dvh] w-full flex-col border-t border-line bg-surface pb-[env(safe-area-inset-bottom,0px)] sm:inset-auto sm:right-4 sm:bottom-16 sm:h-[32rem] sm:max-h-[calc(100vh-5rem)] sm:w-[23rem] sm:border sm:border-line sm:pb-0"
      >
        {/* Header */}
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-line bg-muted-bg/30 px-3 py-2">
          <div className="flex min-w-0 items-center gap-1.5">
            <span className="inline-block h-2 w-2 shrink-0 bg-live" aria-hidden="true" />
            <span className="shrink-0 font-mono text-[11px] font-semibold uppercase tracking-[0.12em] text-ink">
              Ask the board
            </span>
            {unlocked && modelLabel && (
              <span
                className="truncate border border-line bg-muted-bg/50 px-1.5 py-0.5 font-mono text-[10.5px] text-muted"
                title={modelLabel}
              >
                {modelLabel}
              </span>
            )}
          </div>
          <div className="flex shrink-0 items-center gap-1">
            {unlocked && messages.length > 0 && (
              <button
                type="button"
                onClick={handleClear}
                className="border border-line bg-surface px-1.5 py-0.5 font-mono text-[10px] uppercase tracking-wider text-muted transition-colors hover:border-ink hover:text-ink pointer-coarse:min-h-11"
              >
                Clear
              </button>
            )}
            {unlocked && (
              <button
                type="button"
                onClick={handleLock}
                title="Clear saved password and lock Ask"
                className="border border-line bg-surface px-1.5 py-0.5 font-mono text-[10px] uppercase tracking-wider text-muted transition-colors hover:border-ink hover:text-ink pointer-coarse:min-h-11"
              >
                Lock
              </button>
            )}
            <button
              ref={closeRef}
              type="button"
              onClick={onClose}
              aria-label="Close Ask drawer"
              className="inline-flex items-center justify-center border border-line bg-surface px-1.5 py-0.5 font-mono text-[12px] leading-none text-ink transition-colors hover:bg-muted-bg pointer-coarse:min-h-11 pointer-coarse:min-w-11"
            >
              ×
            </button>
          </div>
        </div>

        {/* Body */}
        {config === null ? (
          <div className="flex flex-1 items-center justify-center p-5 font-mono text-xs text-muted">
            Checking availability…
          </div>
        ) : !config.enabled ? (
          <div className="flex-1 p-4">
            <p className="font-mono text-[11px] uppercase tracking-[0.14em] text-muted">
              Ask the board · not configured here
            </p>
            <p className="mt-2.5 text-[14px] leading-relaxed text-muted">{ASK_UNCONFIGURED_NOTE}</p>
          </div>
        ) : !unlocked ? (
          <div className="flex flex-1 flex-col justify-center overflow-y-auto p-4">
            <div className="border border-line bg-bg p-4">
              <p className="font-mono text-[11px] font-semibold uppercase tracking-[0.14em] text-live">
                Owner-only assistant
              </p>
              <h2 className="mt-1.5 font-serif text-xl text-ink">Unlock Ask the Board</h2>
              <p className="mt-2 text-[13.5px] leading-relaxed text-muted">
                This assistant reads the live board snapshot and source excerpts. Enter the shared
                access password (<code className="font-mono text-[12px] text-ink">x-ask-pass</code>)
                to start a session.
              </p>
              <form
                className="mt-3.5 space-y-2.5"
                onSubmit={(e) => {
                  e.preventDefault()
                  void handleUnlock()
                }}
              >
                <label className="block">
                  <span className="sr-only">Shared access password</span>
                  <input
                    type="password"
                    value={unlockInput}
                    onChange={(e) => {
                      setUnlockInput(e.target.value)
                      if (unlockError) setUnlockError(null)
                    }}
                    autoComplete="off"
                    placeholder="access password"
                    className="w-full border border-line bg-surface px-3 py-1.5 font-mono text-[13.5px] text-ink placeholder:text-muted focus:border-live pointer-coarse:min-h-11"
                  />
                </label>
                {unlockError && (
                  <p role="alert" className="border-l-2 border-warn pl-2.5 text-[13px] text-warn">
                    {unlockError}
                  </p>
                )}
                <button
                  type="submit"
                  disabled={unlocking || !unlockInput.trim()}
                  className="inline-flex items-center border border-ink bg-ink px-3.5 py-1.5 font-mono text-[11px] font-medium uppercase tracking-wider text-bg transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-60 pointer-coarse:min-h-11"
                >
                  {unlocking ? 'Checking…' : 'Unlock →'}
                </button>
              </form>
              <p className="mt-3.5 border-t border-line/60 pt-2.5 text-[12.5px] leading-relaxed text-muted">
                {ASK_SCOPE_NOTE}
              </p>
            </div>
          </div>
        ) : (
          <>
            {/* Quick-action toolbar */}
            <div
              data-testid="ask-quick-toolbar"
              className="flex shrink-0 items-center gap-1.5 border-b border-line bg-bg px-3 py-1.5"
            >
              <label className="flex min-w-0 flex-1 items-center gap-1.5">
                <span className="shrink-0 font-mono text-[10px] uppercase tracking-wider text-muted">
                  Project
                </span>
                <select
                  aria-label="Scope quick actions by project"
                  value={activeProject}
                  onChange={(e) => setSelectedProject(e.target.value)}
                  className="min-w-0 flex-1 border border-line bg-surface px-1.5 py-1 font-sans text-[12px] text-ink focus:border-live pointer-coarse:min-h-11"
                >
                  <option value="all">All</option>
                  {projects.map((p) => (
                    <option key={p} value={p}>
                      {p}
                    </option>
                  ))}
                </select>
              </label>
              <button
                type="button"
                onClick={handleQuickStatus}
                disabled={asking}
                className="shrink-0 border border-line bg-surface px-2 py-1 font-mono text-[10.5px] uppercase tracking-wider text-ink transition-colors hover:border-ink hover:bg-muted-bg disabled:cursor-not-allowed disabled:opacity-60 pointer-coarse:min-h-11"
              >
                Status
              </button>
              <button
                type="button"
                onClick={handleQuickBlocked}
                disabled={asking}
                className="shrink-0 border border-line bg-surface px-2 py-1 font-mono text-[10.5px] uppercase tracking-wider text-ink transition-colors hover:border-ink hover:bg-muted-bg disabled:cursor-not-allowed disabled:opacity-60 pointer-coarse:min-h-11"
              >
                Blocked
              </button>
            </div>

            {/* Message thread */}
            <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-3 space-y-3">
              {messages.length === 0 ? (
                <div className="space-y-3 py-2">
                  <p className="text-[13.5px] leading-relaxed text-muted">
                    Ask about the live board, recent transitions, leases, the reaper, or how the
                    server handles conflicts. Replies keep the last {MAX_ASK_HISTORY} turns in
                    context.
                  </p>
                  <div className="flex flex-wrap gap-1.5">
                    {SUGGESTED_PROMPTS.map((sp) => (
                      <button
                        key={sp.chip}
                        type="button"
                        onClick={() => void sendQuestion(sp.ask)}
                        className="border border-line bg-muted-bg/50 px-2 py-1 font-mono text-[11px] text-ink transition-colors hover:border-ink hover:bg-muted-bg pointer-coarse:min-h-11"
                      >
                        {sp.chip}
                      </button>
                    ))}
                  </div>
                </div>
              ) : (
                messages.map((msg, idx) =>
                  msg.role === 'user' ? (
                    <div key={msg.id} className="flex justify-end">
                      <div className="max-w-[85%] border border-ink bg-muted-bg/60 px-3 py-2 text-[13.5px] leading-relaxed text-ink">
                        {msg.content}
                      </div>
                    </div>
                  ) : (
                    <div key={msg.id} className="space-y-1.5">
                      <div className="border border-line bg-bg p-3 space-y-2">
                        <SafeMarkdown content={msg.content} />

                        {/* Badges */}
                        {(msg.model || msg.fast_path || msg.verified === false || msg.fallback) && (
                          <div className="flex flex-wrap items-center gap-1.5 border-t border-line/60 pt-2">
                            {msg.model && (
                              <span className="font-mono text-[10px] text-muted">
                                via {msg.model}
                              </span>
                            )}
                            {msg.fast_path && (
                              <span className="border border-line bg-muted-bg px-1.5 py-0.5 font-mono text-[10px] uppercase tracking-wider text-muted">
                                fast-path
                              </span>
                            )}
                            {msg.verified === false && (
                              <span className="border border-warn bg-warn-bg px-1.5 py-0.5 font-mono text-[10px] text-warn">
                                Couldn&apos;t double-check this answer
                              </span>
                            )}
                            {msg.fallback && (
                              <span className="border border-warn bg-warn-bg px-1.5 py-0.5 font-mono text-[10px] uppercase tracking-wider text-warn">
                                live figures unavailable
                              </span>
                            )}
                          </div>
                        )}

                        {/* Citations */}
                        {msg.sources && msg.sources.length > 0 && (
                          <div className="flex flex-wrap items-center gap-1 pt-0.5">
                            <span className="font-mono text-[10px] uppercase tracking-wider text-muted">
                              Sources
                            </span>
                            {msg.sources.map((src, sIdx) => (
                              <span
                                key={`${msg.id}-src-${sIdx}`}
                                className="border border-line bg-surface px-1.5 py-0.5 font-mono text-[10px] text-muted"
                              >
                                {sourceLabel(src)}
                              </span>
                            ))}
                          </div>
                        )}
                      </div>

                      {/* Inline follow-up chips beneath the latest assistant message */}
                      {idx === lastAssistantIdx && !asking && (
                        <div
                          data-testid="ask-followup-chips"
                          className="flex flex-wrap items-center gap-1.5"
                        >
                          <button
                            type="button"
                            onClick={() => void sendQuestion('Explain that more simply.')}
                            className="border border-line bg-surface px-2 py-0.5 font-mono text-[10px] uppercase tracking-wider text-muted transition-colors hover:border-ink hover:text-ink pointer-coarse:min-h-11"
                          >
                            Simpler
                          </button>
                          {msg.mode !== 'deep' && msg.question && (
                            <button
                              type="button"
                              onClick={() => void sendQuestion(msg.question!, 'deep')}
                              className="border border-line bg-surface px-2 py-0.5 font-mono text-[10px] uppercase tracking-wider text-live transition-colors hover:border-ink hover:text-ink pointer-coarse:min-h-11"
                            >
                              Go deeper
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() =>
                              void sendQuestion('Give a concrete example from this board.')
                            }
                            className="border border-line bg-surface px-2 py-0.5 font-mono text-[10px] uppercase tracking-wider text-muted transition-colors hover:border-ink hover:text-ink pointer-coarse:min-h-11"
                          >
                            Example
                          </button>
                        </div>
                      )}
                    </div>
                  ),
                )
              )}

              {asking && (
                <div className="border border-line bg-bg px-3 py-2 font-mono text-xs text-muted">
                  Thinking…
                </div>
              )}

              {error && (
                <p role="alert" className="border-l-2 border-warn pl-2.5 text-[13px] text-warn">
                  {error}
                </p>
              )}

              <div ref={endRef} />
            </div>

            {/* Single-row composer */}
            <form
              className="flex shrink-0 items-center gap-1.5 border-t border-line bg-surface p-2.5"
              onSubmit={(e) => {
                e.preventDefault()
                void sendQuestion(draft)
              }}
            >
              <label className="min-w-0 flex-1">
                <span className="sr-only">Your question about this board</span>
                <input
                  type="text"
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  maxLength={500}
                  placeholder="Ask a question…"
                  className="w-full border border-line bg-bg px-2.5 py-1.5 text-[13.5px] text-ink placeholder:text-muted focus:border-live pointer-coarse:min-h-11"
                />
              </label>
              <button
                type="submit"
                disabled={asking || trimmedDraft.length < 3}
                className="shrink-0 border border-ink bg-ink px-3 py-1.5 font-mono text-[11px] font-medium uppercase tracking-wider text-bg transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-60 pointer-coarse:min-h-11"
              >
                {asking ? '…' : 'Send'}
              </button>
            </form>
          </>
        )}
      </aside>
    </>
  )
}
