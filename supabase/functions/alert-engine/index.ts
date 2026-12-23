import { createClient } from 'npm:@supabase/supabase-js@2'

const SUPABASE_URL   = Deno.env.get('SUPABASE_URL')!
const SERVICE_KEY    = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
const RESEND_API_KEY = Deno.env.get('RESEND_API_KEY')
const FROM    = 'ResponseOS <noreply@responseos.net>'
const APP_URL = 'https://responseos.net'
const SUPER_EMAILS = ['jlane@responseos.net', 'hseals@responseos.net']
const KEEP_STATUS = ['pending_review', 'missing']   // statuses the engine never overwrites

const db = createClient(SUPABASE_URL, SERVICE_KEY)

type Row = { name: string; cert: string; days: number; expiry: string }

const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!))
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

// Houston calendar date, e.g. 2026-12-16
const todayStr = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Chicago' })
function daysUntil(date: string, today: string) {
  return Math.round((Date.parse(date.slice(0, 10) + 'T00:00:00Z') - Date.parse(today + 'T00:00:00Z')) / 86400000)
}
function chunk<T>(arr: T[], size: number) {
  const out: T[][] = []
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size))
  return out
}

// ---------- helpers ----------
async function createAlert(userId: string, orgId: string | null, type: string, tier: string, message: string, isDemo: boolean, today: string) {
  const { data: existing } = await db.from('alerts').select('id')
    .eq('user_id', userId).eq('message', message).gte('created_at', today).limit(1)
  if (existing?.length) return
  await db.from('alerts').insert({ user_id: userId, org_id: orgId, type, tier, message, acknowledged: false, is_demo: isDemo })
}

async function sendEmail(to: string, subject: string, html: string) {
  if (!RESEND_API_KEY || !to) return false
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${RESEND_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: FROM, to: [to], subject, html }),
  })
  return res.ok
}

function shell(inner: string, sub = '') {
  return `<!doctype html><html><body style="margin:0;background:#F5F3FF;font-family:Inter,Segoe UI,Arial,sans-serif">
  <table width="100%" cellpadding="0" cellspacing="0" style="padding:28px 12px"><tr><td align="center">
    <table width="600" cellpadding="0" cellspacing="0" style="max-width:600px;background:#fff;border-radius:14px;overflow:hidden;border:1px solid #E5E7EB">
      <tr><td style="background:#13082A;padding:18px 24px;color:#fff;font-size:18px;font-weight:800">ResponseOS${sub ? `<div style="font-size:12px;font-weight:500;color:rgba(255,255,255,.55);margin-top:4px">${sub}</div>` : ''}</td></tr>
      <tr><td style="height:3px;background:#7C3AED;line-height:3px;font-size:0">&nbsp;</td></tr>
      <tr><td style="padding:26px 24px">${inner}</td></tr>
      <tr><td style="padding:14px 24px;background:#F9FAFB;color:#9CA3AF;font-size:12px">ResponseOS · Houston, TX · responseos.net</td></tr>
    </table>
  </td></tr></table></body></html>`
}

function certEmailHtml(first: string, certName: string, days: number, expiry: string) {
  const urgent = days <= 7
  const color = urgent ? '#DC2626' : '#D97706'
  const bg    = urgent ? '#FEF2F2' : '#FFFBEB'
  const label = days <= 0 ? 'EXPIRED' : `${days} DAY${days !== 1 ? 'S' : ''} LEFT`
  const body = days <= 0
    ? `Your <strong>${esc(certName)}</strong> certification has <strong style="color:${color}">expired</strong>. Please renew it as soon as possible to stay compliant.`
    : `Your <strong>${esc(certName)}</strong> certification expires on <strong>${esc(expiry)}</strong>, which is <strong style="color:${color}">${days} day${days !== 1 ? 's' : ''}</strong> from now. Please renew it before it lapses.`
  return shell(`
    <div style="background:${bg};border-left:4px solid ${color};border-radius:6px;padding:14px 16px;margin-bottom:20px">
      <div style="font-size:11px;font-weight:700;color:${color};letter-spacing:.06em;margin-bottom:4px">${label}</div>
      <div style="font-size:16px;font-weight:800;color:#111827">${esc(certName)}</div>
    </div>
    <p style="color:#374151;font-size:14px;line-height:1.7">Hi ${esc(first)},</p>
    <p style="color:#374151;font-size:14px;line-height:1.7">${body}</p>
    <a href="${APP_URL}/certs" style="display:inline-block;margin-top:8px;padding:12px 22px;background:#7C3AED;color:#fff;text-decoration:none;border-radius:9px;font-weight:700;font-size:14px">View certifications</a>`)
}

function adminSummaryHtml(rows: Row[]) {
  const trs = rows.map(c => `
    <tr>
      <td style="padding:10px;border-bottom:1px solid #F3F4F6;font-weight:600;color:#111827;font-size:13px">${esc(c.name)}</td>
      <td style="padding:10px;border-bottom:1px solid #F3F4F6;font-size:13px;color:#374151">${esc(c.cert)}</td>
      <td style="padding:10px;border-bottom:1px solid #F3F4F6;font-size:13px;color:#374151">${esc(c.expiry)}</td>
      <td style="padding:10px;border-bottom:1px solid #F3F4F6;font-size:13px;font-weight:700;color:#DC2626">${c.days <= 0 ? `${Math.abs(c.days)}d overdue` : `${c.days}d left`}</td>
    </tr>`).join('')
  const th = 'padding:10px;text-align:left;font-size:11px;color:#6B7280;text-transform:uppercase;letter-spacing:.06em'
  return shell(`
    <div style="background:#FEF2F2;border-left:4px solid #DC2626;border-radius:6px;padding:14px 16px;margin-bottom:20px">
      <div style="font-size:14px;font-weight:700;color:#991B1B">Action required: ${rows.length} certification${rows.length !== 1 ? 's' : ''} need attention</div>
    </div>
    <table style="width:100%;border-collapse:collapse">
      <thead><tr style="background:#F9FAFB"><th style="${th}">Employee</th><th style="${th}">Certification</th><th style="${th}">Expiry</th><th style="${th}">Status</th></tr></thead>
      <tbody>${trs}</tbody>
    </table>
    <a href="${APP_URL}/certs" style="display:inline-block;margin-top:22px;padding:12px 22px;background:#7C3AED;color:#fff;text-decoration:none;border-radius:9px;font-weight:700;font-size:14px">Review in ResponseOS</a>`,
    'Certification alert summary')
}

// ---------- jobs ----------
async function checkCertifications(today: string) {
  const { data: certs } = await db.from('certifications')
    .select('*, users(id, full_name, email, is_demo, org_id)')
  if (!certs) return { certs: 0, emails: 0, adminEmails: 0 }

  const byOrg = new Map<string, Row[]>()   // admin summaries, one per company
  let emails = 0

  for (const cert of certs) {
    const user = cert.users
    if (!user || !cert.expiry_date) continue          // no expiry date = nothing to alert on
    const days = daysUntil(cert.expiry_date, today)
    const isDemo = user.is_demo === true
    const orgId: string | null = cert.org_id ?? user.org_id ?? null

    // Status (only write when it actually changes; never touch review/missing)
    if (!KEEP_STATUS.includes(cert.status)) {
      const next = days <= 0 ? 'expired' : days <= 30 ? 'expiring' : 'valid'
      if (cert.status !== next) await db.from('certifications').update({ status: next }).eq('id', cert.id)
    }

    // In-app alerts
    const critical = days <= 7
    if (days <= 0) {
      await createAlert(user.id, orgId, 'certification', 'critical', `Your ${cert.cert_name} has expired. Renew immediately.`, isDemo, today)
    } else if (days <= 7) {
      await createAlert(user.id, orgId, 'certification', 'critical', `Your ${cert.cert_name} expires in ${days} day(s). Renew immediately.`, isDemo, today)
    } else if (days <= 30) {
      await createAlert(user.id, orgId, 'certification', 'warning', `Your ${cert.cert_name} expires in ${days} days.`, isDemo, today)
    }

    // Admin summary rows: real companies only, grouped by company
    if (critical && !isDemo && orgId) {
      if (!byOrg.has(orgId)) byOrg.set(orgId, [])
      byOrg.get(orgId)!.push({ name: user.full_name || user.email, cert: cert.cert_name, days, expiry: cert.expiry_date })
    }

    // Employee emails at 30 days, 7 days and the day it expires (never for demo)
    if (!isDemo && user.email && (days === 30 || days === 7 || days === 0)) {
      const subject = days <= 0
        ? `Your ${cert.cert_name} has expired: action required`
        : `Your ${cert.cert_name} expires in ${days} days`
      if (await sendEmail(user.email, subject, certEmailHtml(user.full_name?.split(' ')[0] || 'there', cert.cert_name, days, cert.expiry_date))) emails++
    }
  }

  // One summary per company, to that company's admins only, max once a day
  let adminEmails = 0
  for (const [orgId, rows] of byOrg) {
    const { data: sent } = await db.from('audit_logs').select('id')
      .eq('org_id', orgId).eq('action', 'admin_alert_email').gte('created_at', today).limit(1)
    if (sent?.length) continue

    const { data: admins } = await db.from('users').select('email')
      .eq('org_id', orgId).eq('role', 'admin').eq('is_active', true).eq('is_demo', false)
    if (!admins?.length) continue

    rows.sort((a, b) => a.days - b.days)
    for (const a of admins) {
      if (await sendEmail(a.email, `ResponseOS: ${rows.length} certification${rows.length !== 1 ? 's' : ''} need attention`, adminSummaryHtml(rows))) adminEmails++
    }
    await db.from('audit_logs').insert({
      action: 'admin_alert_email', table_name: 'system', org_id: orgId,
      after_state: { certifications: rows.length, admins: admins.length },
    })
  }

  return { certs: certs.length, emails, adminEmails }
}

async function checkTasks(today: string) {
  const { data: tasks } = await db.from('tasks')
    .select('*, users!tasks_assigned_to_fkey(id, full_name, email, is_demo, org_id)')
    .lt('due_date', today)
    .neq('status', 'complete')
  if (!tasks) return 0
  for (const task of tasks) {
    const user = task.users
    if (!user) continue
    const daysOverdue = Math.abs(daysUntil(task.due_date, today))
    const tier = daysOverdue >= 3 ? 'critical' : 'warning'
    await createAlert(user.id, task.org_id ?? user.org_id ?? null, 'task', tier,
      `Task "${task.title}" is overdue by ${daysOverdue} day(s).`, user.is_demo === true, today)
    if (task.status !== 'overdue') await db.from('tasks').update({ status: 'overdue' }).eq('id', task.id)
  }
  return tasks.length
}

async function escalateAlerts() {
  const cutoff = new Date(Date.now() - 48 * 60 * 60 * 1000).toISOString()
  const { data: stale } = await db.from('alerts').select('id, message, org_id')
    .eq('acknowledged', false).lt('created_at', cutoff).limit(1000)
  if (!stale?.length) return 0

  // Skip alerts already escalated on an earlier run
  const done = new Set<string>()
  for (const ids of chunk(stale.map(a => a.id), 100)) {
    const { data } = await db.from('audit_logs').select('record_id').eq('action', 'alert_escalated').in('record_id', ids)
    for (const r of data || []) done.add(String(r.record_id))
  }
  const fresh = stale.filter(a => !done.has(String(a.id)))
  for (const part of chunk(fresh, 200)) {
    await db.from('audit_logs').insert(part.map(a => ({
      action: 'alert_escalated', table_name: 'alerts', record_id: a.id, org_id: a.org_id,
      after_state: { message: `ESCALATED: "${a.message}"` },
    })))
  }
  return fresh.length
}

// ---------- who can run it: the scheduler (service key) or you / Harrison ----------
async function allowed(req: Request) {
  const token = (req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '')
  if (!token) return false
  if (token === SERVICE_KEY) return true
  const { data } = await db.auth.getUser(token)
  return SUPER_EMAILS.includes(String(data?.user?.email || '').toLowerCase())
}

Deno.serve(async (req) => {
  try {
    if (!(await allowed(req))) return json({ error: 'Not allowed' }, 401)
    const today = todayStr()
    const certs = await checkCertifications(today)
    const overdueTasks = await checkTasks(today)
    const escalated = await escalateAlerts()
    const summary = { ...certs, overdueTasks, escalated }
    await db.from('audit_logs').insert({ action: 'alert_engine_run', table_name: 'system', after_state: summary })
    return json({ success: true, ...summary })
  } catch (err) {
    return json({ error: String((err as Error).message || err) }, 500)
  }
})