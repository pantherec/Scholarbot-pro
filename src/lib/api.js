import { createClient } from "@supabase/supabase-js";

// ============================================================
// SUPABASE CONFIG & AUTH
// ============================================================
export const SUPABASE_URL = "https://zudczsepvkjbjgomgilz.supabase.co";
export const SUPABASE_KEY = (typeof import.meta !== "undefined" && import.meta.env?.VITE_SUPABASE_KEY)
  ? import.meta.env.VITE_SUPABASE_KEY
  : "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Inp1ZGN6c2VwdmtqYmpnb21naWx6Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzEwMjcyMjUsImV4cCI6MjA4NjYwMzIyNX0.cyslrHtWjzvvmZfdQHWdP5xIMfP2xkYltdwMKCpNG2w";

export const supabase = SUPABASE_KEY ? createClient(SUPABASE_URL, SUPABASE_KEY) : null;

// Race a promise against a timeout. Resolves null on timeout instead of hanging —
// a stale/deadlocked Supabase auth lock must never silently block the UI.
export function withTimeout(promise, ms) {
  return Promise.race([
    promise,
    new Promise(resolve => setTimeout(() => resolve(null), ms)),
  ]);
}

// Nuke the persisted Supabase session out of localStorage. Used whenever an auth
// call times out — a stuck/corrupted token can deadlock the client's internal
// lock for EVERY subsequent auth call in this tab (sign in, sign up, getSession,
// sign out all share it), so clearing it is what lets the next attempt succeed.
export function clearStaleSupabaseSession() {
  try {
    localStorage.removeItem("sb-" + SUPABASE_URL.replace("https://", "").split(".")[0] + "-auth-token");
  } catch (e) { /* best effort */ }
}

const AUTH_STORAGE_KEY = "sb-" + SUPABASE_URL.replace("https://", "").split(".")[0] + "-auth-token";

// The session supabase-js persists in localStorage, read without touching the
// client (so it can never wait on the client's auth lock).
export function readStoredSession() {
  try {
    const raw = localStorage.getItem(AUTH_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return parsed?.access_token ? parsed : parsed?.currentSession || null;
  } catch (e) { return null; }
}

// Get the current access token without ever hanging. A stored token with more
// than a minute left is used directly; only a missing or expiring token goes
// through getSession() (3s cap), which refreshes it.
export async function getAccessTokenSafe() {
  if (!supabase) return null;
  const stored = readStoredSession();
  if (stored?.access_token && stored.expires_at && stored.expires_at * 1000 > Date.now() + 60000) {
    return stored.access_token;
  }
  try {
    const result = await withTimeout(supabase.auth.getSession(), 3000);
    const token = result?.data?.session?.access_token;
    if (token) return token;
  } catch (e) { /* fall through to the stored token */ }
  return stored?.access_token || null;
}

// Every key the app keeps about the student in this browser. Cleared on sign-out
// and when a different account signs in, so a shared Chromebook never carries
// one student's profile, letters or tracker into another student's account.
export const STUDENT_STORAGE_KEYS = [
  "scholarbot-profile", "scholarbot-letters", "scholarbot-templates", "scholarbot-answers",
  "scholarbot-voice-profile", "scholarbot-brag-sheet", "scholarbot-brag-sheet-name", "scholarbot-draft", "scholarbot-matches",
  "scholarbot-tracked-apps", "scholarbot-owner",
];
export function clearStudentLocalData() {
  for (const k of STUDENT_STORAGE_KEYS) {
    try { localStorage.removeItem(k); } catch (e) { /* best effort */ }
  }
}

// Attach the Supabase access token to API requests so server endpoints can verify the user.
export async function authFetch(url, options = {}) {
  const headers = { ...(options.headers || {}) };
  const token = await getAccessTokenSafe();
  if (token) headers["Authorization"] = "Bearer " + token;
  return fetch(url, { ...options, headers });
}

// ============================================================
// STRIPE CONFIG
// ============================================================
export const STRIPE_PRICES = {
  premium: "price_1Tm50TC3noYRmoDviVtHCicV",   // LIVE — MeritLaunch Premium $9.99/mo (2026-06-25)
  seasonal: "price_1Tm51gC3noYRmoDvTQZJndll",  // LIVE — MeritLaunch Seasonal Pass $29.99 one-time
};

export function mapScholarshipRow(r) {
  return {
    id: r.id, name: r.name, criteria: r.criteria || "",
    link: r.link || "", deadline: r.deadline || "Varies",
    amount: r.amount || "Varies", needBased: r.need_based || "",
    country: r.country || "US", state: r.state || "",
    linkStatus: r.link_status || "", linkVerifiedAt: r.link_verified_at || null,
    addedAt: r.added_at || null,
  };
}

// Fetch scholarships with a raw REST call to PostgREST — deliberately bypasses the
// supabase-js client so this read can NEVER be blocked by a stuck/corrupted auth
// session in this browser tab. supabase-js coordinates auth refresh via a single
// shared client-side lock; a stale session can deadlock that lock, which then
// hangs every call routed through the client (including plain .from().select()
// reads) — this is what stranded users on the 30 built-in scholarships even
// though the 8s-timeout+retry logic on the client-wrapped call kept firing.
// Scholarships are public data (no RLS/auth needed), so a bare fetch() with just
// the anon key is both simpler and immune to that failure mode. Paginated past
// PostgREST's default 1000-row-per-request cap so the full table always loads.
// Cached catalog route (api/catalog.js): same rows, CDN-cached, ~1/5 the bytes.
// Returns raw rows, or null on any failure so the caller falls back to Supabase.
export async function fetchCatalogFromRoute() {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    let res;
    try {
      res = await fetch("/api/catalog", { signal: controller.signal });
    } finally {
      clearTimeout(timer);
    }
    if (!res.ok) return null;
    const body = await res.json();
    return Array.isArray(body?.rows) && body.rows.length > 0 ? body.rows : null;
  } catch (e) { return null; }
}

export async function fetchScholarshipsFromSupabase() {
  const cached = await fetchCatalogFromRoute();
  if (cached) return cached.map(mapScholarshipRow);
  return fetchScholarshipsDirect();
}

// The original direct-to-PostgREST read, kept as the fallback.
export async function fetchScholarshipsDirect() {
  if (!SUPABASE_URL || !SUPABASE_KEY) return null;
  const pageSize = 1000;
  let all = [];
  try {
    for (let offset = 0; ; offset += pageSize) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 8000);
      let res;
      try {
        res = await fetch(`${SUPABASE_URL}/rest/v1/scholarships?select=*&order=id`, {
          headers: {
            apikey: SUPABASE_KEY,
            Authorization: `Bearer ${SUPABASE_KEY}`,
            Range: `${offset}-${offset + pageSize - 1}`,
          },
          signal: controller.signal,
        });
      } finally {
        clearTimeout(timer);
      }
      if (!res.ok && res.status !== 206) break;
      const page = await res.json();
      if (!Array.isArray(page) || page.length === 0) break;
      all = all.concat(page);
      if (page.length < pageSize) break; // last page
    }
  } catch (e) { /* return whatever pages succeeded before the network error */ }
  return all.length > 0 ? all.map(mapScholarshipRow) : null;
}

// Save user profile to Supabase
export async function saveProfileToSupabase(userId, profileData) {
  if (!supabase || !userId) return false;
  try {
    const { error } = await supabase.from("user_profiles").upsert({
      id: userId,
      name: profileData.name || null,
      gpa: profileData.gpa || null,
      grade_level: profileData.gradeLevel || null,
      intended_major: profileData.intendedMajor || null,
      heritage: Array.isArray(profileData.heritage) ? profileData.heritage.join(", ") : profileData.heritage || null,
      citizenship: profileData.citizenship || null,
      financial_need: profileData.financialNeed || null,
      activities: profileData.activities || null,
      leadership: profileData.leadership || null,
      profile_data: profileData,
      updated_at: new Date().toISOString(),
    });
    return !error;
  } catch(e) { return false; }
}

// Load user profile from Supabase
export async function loadProfileFromSupabase(userId) {
  if (!supabase || !userId) return null;
  try {
    const { data, error } = await supabase.from("user_profiles").select("profile_data").eq("id", userId).single();
    if (error || !data?.profile_data) return null;
    return data.profile_data;
  } catch(e) { return null; }
}

// Save letter to Supabase
export async function saveLetterToSupabase(userId, letter, { isDraft = false } = {}) {
  if (!supabase || !userId) return false;
  try {
    const { data, error } = await supabase.from("saved_letters").insert({
      user_id: userId,
      scholarship_id: letter.scholarshipId || null,
      scholarship_name: letter.scholarshipName || "Unknown",
      template_name: letter.template || null,
      letter_content: letter.content,
      is_draft: isDraft,
    }).select("id").single();
    if (error) return false;
    return data?.id || true;
  } catch(e) { return false; }
}

// Remove a saved letter from the account. Letters saved in this browser before
// the cloud copy answered carry a numeric local id; those have no row to delete.
export async function deleteLetterFromSupabase(id) {
  if (!supabase || typeof id !== "string") return false;
  try {
    const { error } = await supabase.from("saved_letters").delete().eq("id", id);
    return !error;
  } catch(e) { return false; }
}

// Load saved letters from Supabase
export async function loadLettersFromSupabase(userId) {
  if (!supabase || !userId) return null;
  try {
    const { data, error } = await supabase.from("saved_letters").select("*").eq("user_id", userId).order("created_at", { ascending: false });
    if (error || !data) return null;
    return data.map(l => ({
      id: l.id,
      scholarshipName: l.scholarship_name,
      template: l.template_name,
      content: l.letter_content,
      isDraft: !!l.is_draft,
      date: new Date(l.created_at).toLocaleDateString(),
    }));
  } catch(e) { return null; }
}

// A draft the student decides to keep becomes a saved letter, with any edits.
export async function markLetterSaved(id, content) {
  if (!supabase || typeof id !== "string") return false;
  try {
    const { error } = await supabase.from("saved_letters").update({ is_draft: false, letter_content: content }).eq("id", id);
    return !error;
  } catch(e) { return false; }
}

// Practice answers, resume and brag sheet text, voice notes and custom styles.
// One row per student, readable and writable only by that student.
export async function loadStudentWork(userId) {
  if (!supabase || !userId) return null;
  try {
    const { data, error } = await supabase.from("student_work").select("practice_answers, documents, voice_profile, templates").eq("user_id", userId).maybeSingle();
    if (error) return null;
    return data || {};
  } catch(e) { return null; }
}
export async function saveStudentWork(userId, work) {
  if (!supabase || !userId) return false;
  try {
    const { error } = await supabase.from("student_work").upsert({
      user_id: userId,
      practice_answers: work.practiceAnswers || {},
      documents: work.documents || "",
      voice_profile: work.voiceProfile || "",
      templates: work.templates || null,
      updated_at: new Date().toISOString(),
    }, { onConflict: "user_id" });
    return !error;
  } catch(e) { return false; }
}

export const store = {
  get: (key) => { try { const v = localStorage.getItem(key); return v ? JSON.parse(v) : null; } catch(e) { return null; } },
  set: (key, val) => { try { localStorage.setItem(key, JSON.stringify(val)); } catch(e) {} },
};
