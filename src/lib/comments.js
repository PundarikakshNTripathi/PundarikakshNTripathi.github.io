import { AuthClient } from '@supabase/auth-js';
import { PostgrestClient } from '@supabase/postgrest-js';
import { SUPABASE_KEY, SUPABASE_URL, anonHeaders, cloudEnabled } from './supabase';

// Reader commenting client — completely separate from the /write admin auth screen.
// Uses its own localStorage key ('pnt-reader-auth') with detectSessionInUrl: true so email
// magic links bring readers straight back to the article they were reading, on any device.
// If the site owner is already signed into /write ('pnt-writer-auth') with 2FA, we also detect
// that session for seamless commenting and moderation without making the owner sign in twice.

const persistentStorage = (() => {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      const k = '__pnt_reader_storage_test__';
      window.localStorage.setItem(k, '1');
      window.localStorage.removeItem(k);
      return window.localStorage;
    }
  } catch {
    // Private browsing or blocked storage; fall back to in-memory Map.
  }
  const mem = new Map();
  return { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => void mem.set(k, v), removeItem: (k) => void mem.delete(k) };
})();

export const readerAuth = cloudEnabled
  ? new AuthClient({
      url: `${SUPABASE_URL}/auth/v1`,
      headers: { apikey: SUPABASE_KEY },
      storageKey: 'pnt-reader-auth',
      storage: persistentStorage,
      persistSession: true,
      autoRefreshToken: true,
      detectSessionInUrl: true,
    })
  : null;

const writerSessionAuth = cloudEnabled
  ? new AuthClient({
      url: `${SUPABASE_URL}/auth/v1`,
      headers: { apikey: SUPABASE_KEY },
      storageKey: 'pnt-writer-auth',
      storage: persistentStorage,
      persistSession: true,
      autoRefreshToken: true,
      detectSessionInUrl: false,
    })
  : null;

// Prefer an active reader session; fall back to an active writer session so the author can
// comment and moderate articles using their existing /write login.
export async function getActiveCommentSession() {
  if (!cloudEnabled) return null;
  const { data: r } = await readerAuth.getSession();
  if (r?.session) return { session: r.session, source: 'reader' };
  const { data: w } = await writerSessionAuth.getSession();
  if (w?.session) return { session: w.session, source: 'writer' };
  return null;
}

async function authedDb() {
  const active = await getActiveCommentSession();
  if (!active) throw new Error('Sign in with your email first to comment.');
  return {
    active,
    db: new PostgrestClient(`${SUPABASE_URL}/rest/v1`, {
      headers: { apikey: SUPABASE_KEY, Authorization: `Bearer ${active.session.access_token}` },
    }),
  };
}

export async function checkIsModerator() {
  const active = await getActiveCommentSession();
  if (!active) return false;
  const db = new PostgrestClient(`${SUPABASE_URL}/rest/v1`, {
    headers: { apikey: SUPABASE_KEY, Authorization: `Bearer ${active.session.access_token}` },
  });
  const { data, error } = await db.rpc('is_blog_admin');
  return !error && !!data;
}

export async function sendReaderMagicLink(email, redirectUrl) {
  if (!readerAuth) throw new Error('Comments are unavailable right now.');
  const { error } = await readerAuth.signInWithOtp({
    email: email.trim(),
    options: { emailRedirectTo: redirectUrl },
  });
  if (error) throw new Error(error.message || 'Could not send sign-in link.');
}

export async function verifyReaderOtp(email, code) {
  if (!readerAuth) throw new Error('Comments are unavailable right now.');
  const { data, error } = await readerAuth.verifyOtp({
    email: email.trim(),
    token: code.replace(/\s/g, ''),
    type: 'email',
  });
  if (error) throw new Error(/expired|invalid/i.test(error.message) ? 'That code is invalid or expired. Request a fresh email.' : error.message);
  return data.session;
}

export async function signOutReader() {
  if (readerAuth) await readerAuth.signOut();
}

export async function fetchComments(postSlug) {
  if (!cloudEnabled || !/^[a-z0-9-]+$/.test(postSlug)) return [];
  const res = await fetch(
    `${SUPABASE_URL}/rest/v1/comments?select=id,post_slug,user_id,author_name,body,created_at,updated_at&post_slug=eq.${postSlug}&order=created_at.asc`,
    { headers: anonHeaders() },
  );
  if (!res.ok) throw new Error(`Could not load comments (${res.status})`);
  return res.json();
}

export async function fetchProfileName(userId) {
  if (!cloudEnabled || !userId) return '';
  const res = await fetch(
    `${SUPABASE_URL}/rest/v1/comment_profiles?select=display_name&user_id=eq.${userId}&limit=1`,
    { headers: anonHeaders() },
  );
  if (!res.ok) return '';
  const [row] = await res.json();
  return row?.display_name || '';
}

export async function saveProfileName(displayName) {
  const clean = displayName.trim();
  if (!clean || clean.length > 60) throw new Error('Display name must be between 1 and 60 characters.');
  const { active, db } = await authedDb();
  const { error } = await db
    .from('comment_profiles')
    .upsert({ user_id: active.session.user.id, display_name: clean }, { onConflict: 'user_id' });
  if (error) throw new Error(error.message || 'Could not save display name.');
  return clean;
}

export async function postComment(postSlug, authorName, body) {
  const cleanName = authorName.trim();
  const cleanBody = body.trim();
  if (!cleanName || cleanName.length > 60) throw new Error('Enter a display name (1–60 characters).');
  if (!cleanBody || cleanBody.length > 4000) throw new Error('Comment must be between 1 and 4,000 characters.');
  const { active, db } = await authedDb();
  // Persist the chosen display name in comment_profiles so it follows the reader across devices.
  await db
    .from('comment_profiles')
    .upsert({ user_id: active.session.user.id, display_name: cleanName }, { onConflict: 'user_id' });
  const { data, error } = await db
    .from('comments')
    .insert({ post_slug: postSlug, user_id: active.session.user.id, author_name: cleanName, body: cleanBody })
    .select('id,post_slug,user_id,author_name,body,created_at,updated_at')
    .single();
  if (error) throw new Error(error.message || 'Could not post comment.');
  return data;
}

export async function updateComment(id, body) {
  const cleanBody = body.trim();
  if (!cleanBody || cleanBody.length > 4000) throw new Error('Comment must be between 1 and 4,000 characters.');
  const { db } = await authedDb();
  const { data, error } = await db
    .from('comments')
    .update({ body: cleanBody })
    .eq('id', id)
    .select('id,post_slug,user_id,author_name,body,created_at,updated_at')
    .single();
  if (error) throw new Error(error.message || 'Could not update comment.');
  return data;
}

export async function deleteComment(id) {
  const { db } = await authedDb();
  const { error } = await db.from('comments').delete().eq('id', id);
  if (error) throw new Error(error.message || 'Could not delete comment.');
}
