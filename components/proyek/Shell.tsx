'use client';

// Frame of the Project Hours pages: sign-in (on this page, so people come back here), access by badge
// (ph_my_access, schema v11), Weave's light/dark setting, and the floating pill nav.
import { useCallback, useEffect, useState } from 'react';
import Image from 'next/image';
import { LogOut, Moon, Sun, Upload } from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { initials } from '@/lib/projectHours/explorer';

// can_plan: since schema v12 (absent = false).
export type PhAccess = { badge_known: boolean; can_upload: boolean; can_view: boolean; can_plan?: boolean; is_admin: boolean };
type AccessState =
  | { status: 'loading' } | { status: 'signed-out' } | { status: 'error'; message: string }
  | { status: 'ready'; access: PhAccess; name: string };

export function useProyekAccess() {
  const [state, setState] = useState<AccessState>({ status: 'loading' });
  const load = useCallback(async () => {
    const { data: { session } } = await supabase.auth.getSession();
    if (!session) return setState({ status: 'signed-out' });
    const [{ data, error }, { data: prof }] = await Promise.all([
      supabase.rpc('ph_my_access'),
      supabase.from('profiles').select('full_name').eq('id', session.user.id).maybeSingle(),
    ]);
    if (error) {
      return setState({ status: 'error', message: /failed to fetch|network/i.test(error.message)
        ? 'Server Weave tidak bisa dihubungi. Periksa koneksi, lalu muat ulang halaman.'
        : /ph_my_access|function|schema cache/i.test(error.message)
          ? 'Project Hours belum dipasang di database Weave (schema v11).' : error.message });
    }
    setState({ status: 'ready', access: data as PhAccess, name: (prof?.full_name as string) || session.user.email || '' });
  }, []);
  useEffect(() => {
    load();
    const { data } = supabase.auth.onAuthStateChange(() => load());
    return () => data.subscription.unsubscribe();
  }, [load]);
  return state;
}

// Same setting as the rest of Weave (localStorage "weave-theme").
// Nothing is written until the stored value has been read (null until then), so a first render can never
// overwrite "dark" with the default — also not when React runs effects twice in development.
export function useTheme(): ['light' | 'dark', () => void] {
  const [theme, setTheme] = useState<'light' | 'dark' | null>(null);
  useEffect(() => {
    let t: 'light' | 'dark' = 'light';
    try { const s = localStorage.getItem('weave-theme'); if (s === 'dark' || s === 'light') t = s; } catch {}
    setTheme(t);
  }, []);
  useEffect(() => {
    if (!theme) return;
    document.documentElement.setAttribute('data-theme', theme);
    try { localStorage.setItem('weave-theme', theme); } catch {}
  }, [theme]);
  return [theme ?? 'light', () => setTheme(t => (t === 'dark' ? 'light' : 'dark'))];
}

export const TABS = [
  { id: 'ringkasan', label: 'Ringkasan' }, { id: 'log', label: 'Log Jam' }, { id: 'timeline', label: 'Timeline' },
  { id: 'proyek', label: 'Proyek' }, { id: 'tim', label: 'Tim' }, { id: 'laporan', label: 'Laporan' },
] as const;
export type TabId = typeof TABS[number]['id'];

export function Nav({ tab, onTab, name, access, children }: {
  tab?: TabId | 'upload' | 'akses' | 'rencana' | 'mpp'; onTab?: (t: TabId) => void; name: string; access: PhAccess; children?: React.ReactNode;
}) {
  const [theme, toggle] = useTheme();
  return (
    <nav className="ph-nav" aria-label="Project Hours">
      <a className="ph-logo" href="/proyek"><Image src="/logo/weaver-icon.svg" alt="" width={28} height={28} />Project Hours</a>
      <div className="ph-tabs">
        {access.can_view && TABS.map(t => (
          onTab
            ? <button key={t.id} className="ph-tab" aria-current={tab === t.id ? 'page' : undefined} onClick={() => onTab(t.id)}>{t.label}</button>
            : <a key={t.id} className="ph-tab" href={`/proyek?tab=${t.id}`} style={{ textDecoration: 'none' }}>{t.label}</a>
        ))}
        {/* the views above, the planning below: Rencana (Gantt) and MS Project (the PM's file, both ways) */}
        {access.can_view && <span className="ph-tab-sep" aria-hidden="true" />}
        {access.can_view && <a className="ph-tab" href="/proyek/rencana" aria-current={tab === 'rencana' ? 'page' : undefined} style={{ textDecoration: 'none' }}>Rencana</a>}
        {access.can_view && <a className="ph-tab" href="/proyek/mpp" aria-current={tab === 'mpp' ? 'page' : undefined} style={{ textDecoration: 'none' }}>MS Project</a>}
        {access.is_admin && <a className="ph-tab" href="/proyek/akses" aria-current={tab === 'akses' ? 'page' : undefined} style={{ textDecoration: 'none' }}>Akses</a>}
      </div>
      <div className="ph-nav-tools">
        {children}
        <button className="ph-iconbtn" onClick={toggle} aria-label={theme === 'light' ? 'Mode gelap' : 'Mode terang'} title={theme === 'light' ? 'Mode gelap' : 'Mode terang'}>
          {theme === 'light' ? <Moon size={16} /> : <Sun size={16} />}
        </button>
        <span className="ph-avatar" title={name}>{initials(name)}</span>
        {access.can_upload && tab !== 'upload' && <a className="ph-btn" href="/proyek/upload" title="Upload workbook Excel Project Hour Tracker"><Upload size={15} />Upload Excel</a>}
        <button className="ph-iconbtn" onClick={() => supabase.auth.signOut()} aria-label="Keluar" title="Keluar"><LogOut size={15} /></button>
      </div>
    </nav>
  );
}

type LoginSettings = { login_method: 'password' | 'microsoft' | 'both'; use_domain_login: boolean; login_domain: string };

function SignIn() {
  const [s, setS] = useState<LoginSettings>({ login_method: 'both', use_domain_login: false, login_domain: '' });
  const [user, setUser] = useState('');
  const [pass, setPass] = useState('');
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    fetch('/api/admin/settings').then(r => (r.ok ? r.json() : null)).then(d => {
      if (d) setS({ login_method: ['password', 'microsoft', 'both'].includes(d.login_method) ? d.login_method : 'both',
        use_domain_login: d.use_domain_login !== 'false', login_domain: d.login_domain || '' });
    }).catch(() => {});
  }, []);
  const password = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true); setMsg(null);
    const email = s.use_domain_login && s.login_domain && !user.includes('@') ? `${user.trim()}@${s.login_domain}` : user.trim();
    const { error } = await supabase.auth.signInWithPassword({ email, password: pass });
    setBusy(false);
    if (error) setMsg(error.message);
  };
  const microsoft = async () => {
    const { error } = await supabase.auth.signInWithOAuth({ provider: 'azure',
      options: { redirectTo: `${window.location.origin}${window.location.pathname}`, scopes: 'openid profile email User.Read' } });
    if (error) setMsg(error.message);
  };
  return (
    <div className="ph-center">
      <div className="ph-card">
        <h1 className="ph-title" style={{ fontSize: 30 }}>Project Hours</h1>
        <p className="ph-muted">Masuk dengan akun Weave Anda.</p>
        {s.login_method !== 'password' && (
          <button className="ph-btn ph-btn-primary" style={{ justifyContent: 'center', height: 44 }} onClick={microsoft}>
            <Image src="/logo/Microsoft.svg" alt="" width={16} height={16} />Masuk dengan Microsoft
          </button>
        )}
        {s.login_method !== 'microsoft' && (
          <form onSubmit={password} style={{ display: 'flex', flexDirection: 'column', gap: 10, textAlign: 'left' }}>
            <input className="ph-input" placeholder={s.use_domain_login ? 'Username' : 'Email'} value={user} onChange={e => setUser(e.target.value)} autoComplete="username" required />
            <input className="ph-input" type="password" placeholder="Password" value={pass} onChange={e => setPass(e.target.value)} autoComplete="current-password" required />
            <button className="ph-btn" style={{ justifyContent: 'center', height: 44 }} disabled={busy}>{busy ? 'Masuk…' : 'Masuk'}</button>
          </form>
        )}
        {msg && <div className="ph-note error" role="alert">{msg}</div>}
      </div>
    </div>
  );
}

function NoAccess({ access, need }: { access: PhAccess; need: 'view' | 'upload' | 'admin' | 'project' }) {
  const text = need === 'admin' ? 'Halaman ini hanya untuk admin Weave.'
    : !access.badge_known ? 'Nomor badge Anda belum tersambung ke akun Weave ini. Sinkronisasi absensi mengisinya otomatis (untuk email yang sama di sistem absensi); bila belum, hubungi admin Weave.'
    : need === 'upload' ? 'Badge Anda belum diberi izin upload. Hubungi admin Weave.'
    : 'Badge Anda belum diberi akses Project Hours. Hubungi admin Weave.';
  return (
    <div className="ph-center">
      <div className="ph-card">
        <h1 className="ph-title" style={{ fontSize: 28 }}>Belum ada akses</h1>
        <p className="ph-muted">{text}</p>
        <div style={{ display: 'flex', gap: 8, justifyContent: 'center', flexWrap: 'wrap' }}>
          <a className="ph-btn" href="/">Kembali ke Weave</a>
          {access.is_admin && need !== 'admin' && <a className="ph-btn" href="/proyek/akses">Atur akses</a>}
          <button className="ph-btn" onClick={() => supabase.auth.signOut()}>Keluar</button>
        </div>
      </div>
    </div>
  );
}

// Renders children only for people allowed in; everyone else gets sign-in or a clear reason.
// 'project': one project's page (/proyek/[kode]): Project Hours viewers and Weave admins, as ph_project (schema v19).
export function Gate({ need, children }: { need: 'view' | 'upload' | 'admin' | 'project'; children: (access: PhAccess, name: string) => React.ReactNode }) {
  const state = useProyekAccess();
  useTheme();
  if (state.status === 'loading') return <div className="ph-wrap"><div className="ph-skeleton" style={{ height: 56, borderRadius: 999, marginBottom: 28 }} /><div className="ph-grid ph-g4">{[0, 1, 2, 3].map(i => <div key={i} className="ph-skeleton" />)}</div></div>;
  if (state.status === 'signed-out') return <SignIn />;
  if (state.status === 'error') return <div className="ph-center"><div className="ph-card"><h1 className="ph-title" style={{ fontSize: 26 }}>Tidak bisa dibuka</h1><p className="ph-muted">{state.message}</p></div></div>;
  const ok = need === 'admin' ? state.access.is_admin : need === 'upload' ? state.access.can_upload
    : need === 'project' ? state.access.can_view || state.access.is_admin : state.access.can_view;
  if (!ok) return <NoAccess access={state.access} need={need} />;
  return <>{children(state.access, state.name)}</>;
}
