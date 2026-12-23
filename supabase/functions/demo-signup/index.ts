import { createClient } from 'npm:@supabase/supabase-js@2'

const SUPABASE_URL   = Deno.env.get('SUPABASE_URL')!
const SERVICE_KEY    = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
const RESEND_API_KEY = Deno.env.get('RESEND_API_KEY')!
const FROM    = 'ResponseOS <noreply@responseos.net>'
const APP_URL = 'https://responseos.net'
const SUPER_EMAILS = ['jlane@responseos.net', 'hseals@responseos.net']

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } })
const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!))

function dayOffset(n: number) {
  const d = new Date(); d.setUTCDate(d.getUTCDate() + n)
  return d.toISOString().slice(0, 10)
}
function certStatus(expiry: string) {
  const days = Math.round((Date.parse(expiry + 'T00:00:00Z') - Date.parse(dayOffset(0) + 'T00:00:00Z')) / 86400000)
  return days < 0 ? 'expired' : days <= 30 ? 'expiring' : 'valid'
}
const randomPassword = () => crypto.randomUUID() + 'Aa1!'

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  const warnings: string[] = []

  try {
    const db = createClient(SUPABASE_URL, SERVICE_KEY)

    // Only ResponseOS staff can approve demos
    const token = (req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '')
    const { data: { user: caller } } = await db.auth.getUser(token)
    if (!caller || !SUPER_EMAILS.includes(String(caller.email || '').toLowerCase())) {
      return json({ error: 'Not allowed' }, 403)
    }

    const body = await req.json()
    const email = String(body.email || '').trim().toLowerCase()
    const full_name = String(body.full_name || '').trim() || 'Demo Admin'
    const demoCompany = String(body.company || '').trim() || 'Demo Company'
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return json({ error: 'Valid email required' }, 400)

    const { data: existingDemo } = await db.from('demo_users')
      .select('demo_count').eq('email', email).maybeSingle()
    if (existingDemo && existingDemo.demo_count >= 2) {
      return json({ error: 'This email has already used 2 free demos.' }, 400)
    }

    // 1) Private demo company for this prospect
    const { data: org, error: orgErr } = await db.from('organizations')
      .insert({ name: `${demoCompany} (Demo)`, is_demo: true })
      .select('id').single()
    if (orgErr) throw new Error(orgErr.message)
    const orgId = org.id
    const expiresAt = new Date(Date.now() + 14 * 86400000).toISOString()

    // 2) Prospect's admin account
    let userId: string | undefined
    const { data: created, error: authErr } = await db.auth.admin.createUser({
      email, password: randomPassword(), email_confirm: true,
    })
    if (created?.user) {
      userId = created.user.id
    } else if (authErr && /already/i.test(authErr.message)) {
      const { data: existing } = await db.from('users').select('id, is_demo').eq('email', email).maybeSingle()
      if (!existing) throw new Error('Login exists but has no profile — contact support.')
      if (existing.is_demo !== true) throw new Error('This email belongs to a live customer account.')
      userId = existing.id
    } else {
      throw new Error(authErr?.message || 'Could not create account')
    }

    const { error: profErr } = await db.from('users').upsert({
      id: userId, full_name, email, role: 'admin', department: 'Management',
      is_active: true, onboarded: false, is_demo: true,
      demo_expires_at: expiresAt, demo_company: demoCompany, org_id: orgId,
    })
    if (profErr) throw new Error(profErr.message)

    if (existingDemo) {
      await db.from('demo_users').update({
        user_id: userId, company: demoCompany, expires_at: expiresAt,
        demo_count: existingDemo.demo_count + 1,
      }).eq('email', email)
    } else {
      await db.from('demo_users').insert({
        user_id: userId, email, company: demoCompany, demo_count: 1, expires_at: expiresAt,
      })
    }

    // 3) Sample teammates (random passwords, no usable logins)
    const tag = userId!.slice(0, 6)
    const people = [
      { full_name: 'Marcus Johnson', email: `marcus.${tag}@demo.responseos.net`, role: 'employee',   department: 'Operations' },
      { full_name: 'Sarah Chen',     email: `sarah.${tag}@demo.responseos.net`,  role: 'supervisor', department: 'Safety' },
      { full_name: 'Derek Williams', email: `derek.${tag}@demo.responseos.net`,  role: 'auditor',    department: 'Compliance' },
    ]
    const ids: string[] = []
    for (const p of people) {
      const { data: a } = await db.auth.admin.createUser({ email: p.email, password: randomPassword(), email_confirm: true })
      if (!a?.user) { warnings.push(`Could not create ${p.full_name}`); continue }
      const { error } = await db.from('users').insert({
        id: a.user.id, ...p, is_active: true, onboarded: true, is_demo: true,
        demo_expires_at: expiresAt, org_id: orgId,
      })
      if (error) warnings.push(`${p.full_name}: ${error.message}`)
      else ids.push(a.user.id)
    }
    const [marcus, sarah, derek] = [ids[0] || userId, ids[1] || userId, ids[2] || userId]
    const base = { is_demo: true, org_id: orgId }

    // 4) Sample data, dated relative to today
    const certs = [
      { user_id: userId, cert_name: 'NERC CIP Operator',      issuing_body: 'NERC',      issued_date: dayOffset(-300), expiry_date: dayOffset(400) },
      { user_id: marcus, cert_name: 'OSHA 30-Hour Safety',    issuing_body: 'OSHA',      issued_date: dayOffset(-700), expiry_date: dayOffset(18) },
      { user_id: sarah,  cert_name: 'First Aid & CPR',        issuing_body: 'Red Cross', issued_date: dayOffset(-680), expiry_date: dayOffset(40) },
      { user_id: marcus, cert_name: 'Confined Space Entry',   issuing_body: 'ANSI',      issued_date: dayOffset(-760), expiry_date: dayOffset(-25) },
      { user_id: derek,  cert_name: 'ISO 27001 Lead Auditor', issuing_body: 'BSI',       issued_date: dayOffset(-200), expiry_date: dayOffset(900) },
    ].map(c => ({ ...c, ...base, status: certStatus(c.expiry_date) }))
    const { error: cErr } = await db.from('certifications').insert(certs)
    if (cErr) warnings.push(`certs: ${cErr.message}`)

    const tasks = [
      { assigned_to: marcus, assigned_by: userId, title: 'Monthly safety inspection',      type: 'inspection', status: 'overdue',     due_date: dayOffset(-10) },
      { assigned_to: sarah,  assigned_by: userId, title: 'Quarterly compliance checklist', type: 'checklist',  status: 'in_progress', due_date: dayOffset(14) },
      { assigned_to: userId, assigned_by: userId, title: 'NERC CIP audit preparation',     type: 'report',     status: 'scheduled',   due_date: dayOffset(30) },
    ].map(t => ({ ...t, ...base }))
    const { error: tErr } = await db.from('tasks').insert(tasks)
    if (tErr) warnings.push(`tasks: ${tErr.message}`)

    const alerts = [
      { user_id: userId, triggered_by: userId, type: 'certification', tier: 'critical', message: 'Marcus Johnson — Confined Space Entry expired 25 days ago.', acknowledged: false },
      { user_id: userId, triggered_by: userId, type: 'certification', tier: 'warning',  message: 'Marcus Johnson — OSHA 30-Hour Safety expires in 18 days.', acknowledged: false },
      { user_id: userId, triggered_by: userId, type: 'task',          tier: 'critical', message: 'Monthly safety inspection is 10 days overdue.', acknowledged: false },
    ].map(a => ({ ...a, ...base }))
    const { error: aErr } = await db.from('alerts').insert(alerts)
    if (aErr) warnings.push(`alerts: ${aErr.message}`)

    const sessions = [
      { title: 'SCBA donning drill',       category: 'fire',    topic: 'SCBA Operations', training_date: dayOffset(-3),  duration_hours: 2,   participants: [marcus, sarah] },
      { title: 'Spill response refresher', category: 'hazmat',  topic: 'Spill Control',   training_date: dayOffset(-9),  duration_hours: 1.5, participants: [marcus, derek] },
      { title: 'CPR/AED practice',         category: 'medical', topic: 'CPR/AED',         training_date: dayOffset(-16), duration_hours: 3,   participants: [sarah, derek, marcus] },
    ].map(s => ({ ...s, ...base, logged_by: userId, instructor_id: sarah, location: 'Training Bay' }))
    const { error: sErr } = await db.from('training_sessions').insert(sessions)
    if (sErr) warnings.push(`training: ${sErr.message}`)

    // 5) Secure "set your password" link
    const { data: link, error: linkErr } = await db.auth.admin.generateLink({
      type: 'recovery', email, options: { redirectTo: `${APP_URL}/reset-password` },
    })
    if (linkErr) warnings.push(`link: ${linkErr.message}`)
    const actionLink = link?.properties?.action_link || `${APP_URL}/login`

    // 6) Welcome email
    const first = esc(full_name.split(' ')[0])
    const html = `<!doctype html><html><body style="margin:0;background:#F5F3FF;font-family:Inter,Segoe UI,Arial,sans-serif">
    <table width="100%" cellpadding="0" cellspacing="0" style="padding:28px 12px"><tr><td align="center">
      <table width="560" cellpadding="0" cellspacing="0" style="max-width:560px;background:#fff;border-radius:14px;overflow:hidden;border:1px solid #E5E7EB">
        <tr><td style="background:#13082A;padding:18px 24px;color:#fff;font-size:18px;font-weight:800">ResponseOS</td></tr>
        <tr><td style="height:3px;background:#7C3AED;line-height:3px;font-size:0">&nbsp;</td></tr>
        <tr><td style="padding:26px 24px 6px">
          <div style="font-size:20px;font-weight:800;color:#111827;margin-bottom:8px">Your demo is ready, ${first}</div>
          <div style="font-size:14px;color:#4B5563;line-height:1.7">We set up a private 14-day workspace for <strong>${esc(demoCompany)}</strong> with sample employees, certifications, training and alerts so you can explore every feature right away.</div>
        </td></tr>
        <tr><td style="padding:16px 24px">
          <a href="${actionLink}" style="display:inline-block;background:#7C3AED;color:#fff;text-decoration:none;font-weight:700;font-size:14px;padding:12px 22px;border-radius:9px">Set your password &amp; start</a>
          <div style="font-size:12px;color:#9CA3AF;margin-top:10px">Sign in with ${esc(email)}. If the link has expired, use “Forgot password” on the <a href="${APP_URL}/login" style="color:#7C3AED">login page</a>.</div>
        </td></tr>
        <tr><td style="padding:14px 24px;background:#F9FAFB;color:#9CA3AF;font-size:12px">Questions? Reply to this email or contact jlane@responseos.net</td></tr>
      </table>
    </td></tr></table></body></html>`

    const mail = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${RESEND_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: FROM, to: [email], reply_to: 'jlane@responseos.net', subject: 'Your ResponseOS demo is ready', html }),
    })
    if (!mail.ok) warnings.push(`email: ${await mail.text()}`)

    return json({ success: true, org_id: orgId, warnings })
  } catch (e) {
    return json({ error: String((e as Error).message || e), warnings }, 400)
  }
})