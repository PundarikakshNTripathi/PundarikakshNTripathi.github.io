import { useCallback, useEffect, useState } from 'react';
import {
  checkIsModerator,
  deleteComment,
  fetchComments,
  fetchProfileName,
  getActiveCommentSession,
  postComment,
  readerAuth,
  sendReaderMagicLink,
  signOutReader,
  updateComment,
  verifyReaderOtp,
} from '../lib/comments';
import { cloudEnabled } from '../lib/supabase';
import { person } from '../data/content';

function formatTimestamp(iso) {
  if (!iso) return '';
  try {
    return new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
  } catch {
    return '';
  }
}

export default function Comments({ postSlug }) {
  const [comments, setComments] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');

  const [sessionInfo, setSessionInfo] = useState(null); // { session, source: 'reader' | 'writer' }
  const [isModerator, setIsModerator] = useState(false);

  // Magic-link / OTP sign-in flow (readers never see the /write admin screen)
  const [email, setEmail] = useState('');
  const [otpSentTo, setOtpSentTo] = useState('');
  const [otpCode, setOtpCode] = useState('');
  const [authBusy, setAuthBusy] = useState(false);
  const [authMsg, setAuthMsg] = useState('');
  const [authError, setAuthError] = useState('');

  // Composer state
  const [displayName, setDisplayName] = useState('');
  const [body, setBody] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState('');

  // Inline edit state
  const [editingId, setEditingId] = useState(null);
  const [editBody, setEditBody] = useState('');
  const [editBusy, setEditBusy] = useState(false);

  const syncAuth = useCallback(async () => {
    const active = await getActiveCommentSession();
    setSessionInfo(active);
    if (!active) {
      setIsModerator(false);
      return;
    }
    const [mod, savedName] = await Promise.all([
      checkIsModerator(),
      fetchProfileName(active.session.user.id),
    ]);
    setIsModerator(mod);
    if (savedName) {
      setDisplayName(savedName);
    } else if (mod) {
      setDisplayName(person.name);
    } else if (active.session.user.email) {
      setDisplayName((prev) => prev || active.session.user.email.split('@')[0]);
    }
  }, []);

  useEffect(() => {
    if (!cloudEnabled || !postSlug) return undefined;
    let cancelled = false;
    fetchComments(postSlug)
      .then((rows) => {
        if (!cancelled) {
          setComments(rows);
          setLoadError('');
          setLoading(false);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setLoadError(err.message || 'Could not load comments.');
          setLoading(false);
        }
      });
    Promise.resolve().then(() => {
      if (!cancelled) void syncAuth();
    });
    const { data: sub } = readerAuth.onAuthStateChange(() => {
      Promise.resolve().then(() => {
      if (!cancelled) void syncAuth();
    });
    });
    return () => {
      cancelled = true;
      sub?.subscription?.unsubscribe();
    };
  }, [postSlug, syncAuth]);

  if (!cloudEnabled || !postSlug) return null;

  const user = sessionInfo?.session?.user || null;

  const handleSendLink = async (e) => {
    e.preventDefault();
    if (!email.trim()) return;
    setAuthBusy(true);
    setAuthError('');
    setAuthMsg('');
    try {
      const redirectUrl = `${window.location.origin}/blog/${postSlug}#comments`;
      await sendReaderMagicLink(email, redirectUrl);
      setOtpSentTo(email.trim());
      setAuthMsg('Sign-in link sent. Click the link in your email, or paste the 6-digit code below if you opened it on another device.');
    } catch (err) {
      setAuthError(err.message || 'Could not send sign-in link.');
    } finally {
      setAuthBusy(false);
    }
  };

  const handleVerifyOtp = async (e) => {
    e.preventDefault();
    if (!otpSentTo || !otpCode.trim()) return;
    setAuthBusy(true);
    setAuthError('');
    try {
      await verifyReaderOtp(otpSentTo, otpCode);
      setOtpCode('');
      setOtpSentTo('');
      setAuthMsg('');
      await syncAuth();
    } catch (err) {
      setAuthError(err.message || 'Invalid or expired code.');
    } finally {
      setAuthBusy(false);
    }
  };

  const handlePost = async (e) => {
    e.preventDefault();
    setSubmitting(true);
    setSubmitError('');
    try {
      const created = await postComment(postSlug, displayName, body);
      setComments((prev) => [...prev, created]);
      setBody('');
    } catch (err) {
      setSubmitError(err.message || 'Could not post comment.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleSaveEdit = async (id) => {
    setEditBusy(true);
    try {
      const updated = await updateComment(id, editBody);
      setComments((prev) => prev.map((c) => (c.id === id ? updated : c)));
      setEditingId(null);
      setEditBody('');
    } catch (err) {
      setSubmitError(err.message || 'Could not update comment.');
    } finally {
      setEditBusy(false);
    }
  };

  const handleDelete = async (id) => {
    if (!window.confirm('Delete this comment?')) return;
    try {
      await deleteComment(id);
      setComments((prev) => prev.filter((c) => c.id !== id));
    } catch (err) {
      setSubmitError(err.message || 'Could not delete comment.');
    }
  };

  return (
    <section id="comments" aria-labelledby="comments-heading" className="mt-14 border-t border-border pt-10">
      <div className="flex items-baseline justify-between gap-4">
        <h2 id="comments-heading" className="display text-2xl">
          Discussion{comments.length > 0 ? ` (${comments.length})` : ''}
        </h2>
        {user && sessionInfo?.source === 'reader' && (
          <button
            type="button"
            className="meta link cursor-pointer"
            onClick={async () => {
              await signOutReader();
              await syncAuth();
            }}
          >
            Sign out
          </button>
        )}
      </div>

      {/* Existing comments */}
      <div className="mt-6 space-y-6">
        {loading && <p className="meta">Loading discussion…</p>}
        {loadError && <p className="meta text-red-400">{loadError}</p>}
        {!loading && !loadError && comments.length === 0 && (
          <p className="meta text-text-secondary">No comments yet.</p>
        )}
        {comments.map((c) => {
          const isOwn = user?.id === c.user_id;
          const canDelete = isOwn || isModerator;
          const wasEdited = c.updated_at && c.created_at && new Date(c.updated_at) - new Date(c.created_at) > 5000;
          return (
            <div key={c.id} className="border-b border-border pb-5 last:border-b-0">
              <div className="meta flex flex-wrap items-center gap-x-3 gap-y-1">
                <span className="font-medium text-text-primary">{c.author_name}</span>
                <span>{formatTimestamp(c.created_at)}</span>
                {wasEdited && <span className="italic">(edited)</span>}
                <span className="ml-auto flex items-center gap-3">
                  {isOwn && editingId !== c.id && (
                    <button
                      type="button"
                      className="link cursor-pointer"
                      onClick={() => {
                        setEditingId(c.id);
                        setEditBody(c.body);
                      }}
                    >
                      Edit
                    </button>
                  )}
                  {canDelete && (
                    <button
                      type="button"
                      className="link cursor-pointer text-text-secondary hover:text-red-400"
                      onClick={() => handleDelete(c.id)}
                    >
                      Delete
                    </button>
                  )}
                </span>
              </div>
              {editingId === c.id ? (
                <div className="mt-3 space-y-2">
                  <textarea
                    rows={3}
                    maxLength={4000}
                    value={editBody}
                    onChange={(e) => setEditBody(e.target.value)}
                    className="w-full rounded-[3px] border border-border bg-transparent px-3 py-2 font-serif text-base text-text-primary focus:border-accent focus:outline-none"
                  />
                  <div className="flex items-center gap-3">
                    <button
                      type="button"
                      disabled={editBusy || !editBody.trim()}
                      onClick={() => handleSaveEdit(c.id)}
                      className="meta cursor-pointer rounded-[3px] border border-border px-3 py-1 text-text-primary hover:border-accent disabled:opacity-50"
                    >
                      {editBusy ? 'Saving…' : 'Save'}
                    </button>
                    <button
                      type="button"
                      className="meta link cursor-pointer"
                      onClick={() => {
                        setEditingId(null);
                        setEditBody('');
                      }}
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              ) : (
                <p className="mt-2 whitespace-pre-wrap font-serif text-[1.05rem] leading-relaxed text-text-primary">
                  {c.body}
                </p>
              )}
            </div>
          );
        })}
      </div>

      {/* Composer or prominent reader sign-in panel */}
      <div className="mt-8 rounded-[4px] border border-border bg-surface p-5 sm:p-6">
        {user ? (
          <form onSubmit={handlePost} className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label htmlFor="comment-name" className="meta text-text-secondary">
                Commenting as{' '}
                {sessionInfo?.source === 'writer' && (
                  <span className="ml-1 text-accent">(Author)</span>
                )}
              </label>
              <span className="meta text-text-muted">{user.email}</span>
            </div>
            <input
              id="comment-name"
              type="text"
              required
              maxLength={60}
              placeholder="Your display name"
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              className="w-full max-w-xs rounded-[3px] border border-[var(--field)] bg-bg-primary px-3 py-1.5 text-sm text-text-primary focus:border-accent focus:outline-none"
            />
            <div>
              <label htmlFor="comment-body" className="sr-only">
                Write a comment
              </label>
              <textarea
                id="comment-body"
                rows={4}
                required
                maxLength={4000}
                placeholder="Write a comment, correction, or question…"
                value={body}
                onChange={(e) => setBody(e.target.value)}
                className="w-full rounded-[3px] border border-[var(--field)] bg-bg-primary px-3 py-2 font-serif text-base text-text-primary focus:border-accent focus:outline-none"
              />
            </div>
            {submitError && <p className="meta text-red-400">{submitError}</p>}
            <button
              type="submit"
              disabled={submitting || !body.trim() || !displayName.trim()}
              className="cursor-pointer rounded-[3px] bg-accent px-4 py-2 text-sm font-medium text-bg-primary transition-opacity hover:opacity-90 disabled:opacity-50"
            >
              {submitting ? 'Posting…' : 'Post comment'}
            </button>
          </form>
        ) : (
          <div className="space-y-4">
            <div>
              <h3 className="font-serif text-xl text-text-primary">Sign in to leave a comment</h3>
              <p className="mt-1 text-sm leading-relaxed text-text-secondary">
                Enter your email for a one-click sign-in link (no password). Works across all your devices, and your email is never shown publicly.
              </p>
            </div>
            <form onSubmit={handleSendLink} className="flex flex-wrap items-center gap-3">
              <label htmlFor="reader-email" className="sr-only">
                Email address
              </label>
              <input
                id="reader-email"
                type="email"
                required
                placeholder="you@domain.com"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className="min-w-[14rem] flex-1 rounded-[3px] border border-[var(--field)] bg-bg-primary px-3 py-2 text-sm text-text-primary focus:border-accent focus:outline-none"
              />
              <button
                type="submit"
                disabled={authBusy || !email.trim()}
                className="cursor-pointer rounded-[3px] bg-accent px-4 py-2 text-sm font-medium text-bg-primary transition-opacity hover:opacity-90 disabled:opacity-50"
              >
                {authBusy ? 'Sending…' : otpSentTo ? 'Resend link' : 'Email sign-in link'}
              </button>
            </form>
            {otpSentTo && (
              <form onSubmit={handleVerifyOtp} className="flex flex-wrap items-center gap-3 pt-1">
                <label htmlFor="reader-otp" className="sr-only">
                  6-digit email code
                </label>
                <input
                  id="reader-otp"
                  type="text"
                  inputMode="numeric"
                  placeholder="Or paste 6-digit code"
                  value={otpCode}
                  onChange={(e) => setOtpCode(e.target.value)}
                  className="w-48 rounded-[3px] border border-[var(--field)] bg-bg-primary px-3 py-1.5 text-sm text-text-primary focus:border-accent focus:outline-none"
                />
                <button
                  type="submit"
                  disabled={authBusy || !otpCode.trim()}
                  className="meta cursor-pointer rounded-[3px] border border-accent px-3 py-1.5 text-text-primary hover:bg-accent/10 disabled:opacity-50"
                >
                  Verify code
                </button>
              </form>
            )}
            {authMsg && <p className="meta text-accent">{authMsg}</p>}
            {authError && <p className="meta text-red-400">{authError}</p>}
          </div>
        )}
      </div>
    </section>
  );
}
