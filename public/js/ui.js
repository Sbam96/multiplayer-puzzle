export const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export function toast(msg, kind = '', ms = 3200) {
  const box = document.getElementById('toasts');
  const t = document.createElement('div');
  t.className = 'toast ' + kind; t.textContent = msg;
  box.appendChild(t);
  while (box.children.length > 3) box.firstChild.remove();
  setTimeout(() => t.remove(), ms);
}

const COLORS = ['#c2562f', '#3f7d4e', '#3b6ea5', '#8a4fa3', '#b8862b', '#2f7f86', '#a33f5c'];
export function colorFor(id) { let h = 0; for (const c of String(id)) h = (h * 31 + c.charCodeAt(0)) >>> 0; return COLORS[h % COLORS.length]; }
export function avatar(p) { return `<span class="avatar" style="background:${colorFor(p.id)}">${esc((p.name || '?').trim().charAt(0).toUpperCase())}</span>`; }

// Browser storage can be missing or blocked, so every call is guarded.
export const store = {
  get(k) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : null; } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} },
  del(k) { try { localStorage.removeItem(k); } catch {} }
};

export const logo = `<svg viewBox="0 0 32 32" aria-hidden="true"><path fill="#c2562f" d="M4 4h10v3.2a2.8 2.8 0 1 0 0 5.6V16H10.8a2.8 2.8 0 1 1-5.6 0H4z"/><path fill="#3f7d4e" d="M16 4h12v12h-3.2a2.8 2.8 0 1 0-5.6 0H16v-3.2a2.8 2.8 0 1 1 0-5.6z"/><path fill="#3b6ea5" d="M4 18h3.2a2.8 2.8 0 1 0 5.6 0H16v3.2a2.8 2.8 0 1 1 0 5.6V28H4z"/><path fill="#b8862b" d="M18 18h3.2a2.8 2.8 0 1 1 5.6 0H28v10H18v-3.2a2.8 2.8 0 1 0 0-5.6z"/></svg>`;

export const icons = {
  home: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 11l9-7 9 7"/><path d="M5 10v10h14V10"/></svg>`,
  menu: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M4 7h16M4 12h16M4 17h16"/></svg>`
};

export async function copy(text) {
  try { await navigator.clipboard.writeText(text); toast('Link copied'); }
  catch { toast('Press and hold to copy the link'); }
}
