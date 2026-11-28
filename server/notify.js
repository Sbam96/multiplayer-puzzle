// Turn alerts and invites: email (Brevo or Resend HTTP API, since Render's free tier blocks SMTP)
// plus optional browser push (Web Push with VAPID keys).
const webpush = require('web-push');

let pushReady = false;
let vapidPublic = null;

async function initPush(store) {
  let keys = null;
  if (process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY) {
    keys = { publicKey: process.env.VAPID_PUBLIC_KEY, privateKey: process.env.VAPID_PRIVATE_KEY };
  } else {
    keys = await store.getMeta('vapid');
    if (!keys || !keys.publicKey || !keys.privateKey) { keys = webpush.generateVAPIDKeys(); await store.setMeta('vapid', keys); }
  }
  webpush.setVapidDetails(process.env.VAPID_SUBJECT || 'mailto:noreply@example.com', keys.publicKey, keys.privateKey);
  vapidPublic = keys.publicKey;
  pushReady = true;
}

function publicKey() { return vapidPublic; }

async function sendPush(subscription, payload) {
  if (!pushReady || !subscription) return { ok: false, reason: 'no-push' };
  try {
    await webpush.sendNotification(subscription, JSON.stringify(payload), { TTL: 60 * 60 * 24 });
    return { ok: true };
  } catch (err) {
    return { ok: false, reason: err.statusCode === 410 || err.statusCode === 404 ? 'expired' : 'error' };
  }
}

const sentLog = []; // kept for tests and the /api/health view in dev

async function sendEmail(to, subject, text, html) {
  const from = process.env.EMAIL_FROM || 'noreply@example.com';
  const fromName = process.env.EMAIL_FROM_NAME || 'Multiplayer Puzzle';
  const entry = { to, subject, text, at: Date.now() };
  sentLog.push(entry); if (sentLog.length > 200) sentLog.shift();
  try {
    if (process.env.BREVO_API_KEY) {
      const r = await fetch('https://api.brevo.com/v3/smtp/email', {
        method: 'POST',
        headers: { 'api-key': process.env.BREVO_API_KEY, 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({ sender: { email: from, name: fromName }, to: [{ email: to }], subject, textContent: text, htmlContent: html })
      });
      entry.provider = 'brevo'; entry.status = r.status;
      return r.ok;
    }
    if (process.env.RESEND_API_KEY) {
      const r = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: { authorization: 'Bearer ' + process.env.RESEND_API_KEY, 'content-type': 'application/json' },
        body: JSON.stringify({ from: `${fromName} <${from}>`, to: [to], subject, text, html })
      });
      entry.provider = 'resend'; entry.status = r.status;
      return r.ok;
    }
    entry.provider = 'log';
    console.log(`[email:dev] to=${to} subject="${subject}"\n${text}`);
    return true;
  } catch (err) {
    entry.provider = 'error'; entry.error = String(err.message || err);
    console.error('[email] failed', err.message);
    return false;
  }
}

function emailHtml(heading, body, linkText, link) {
  return `<div style="font-family:Georgia,serif;max-width:480px;margin:auto;padding:24px;background:#f6efe2;border-radius:12px;color:#2b2118">
  <h2 style="margin:0 0 12px">${esc(heading)}</h2><p style="font-size:16px;line-height:1.5">${esc(body)}</p>
  <p><a href="${esc(link)}" style="display:inline-block;background:#c2562f;color:#fff;padding:12px 20px;border-radius:8px;text-decoration:none;font-family:sans-serif">${esc(linkText)}</a></p></div>`;
}
function esc(s) { return String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }

module.exports = { initPush, publicKey, sendPush, sendEmail, emailHtml, sentLog };
