import { createClient } from 'npm:@supabase/supabase-js@2'

const SUPABASE_URL   = Deno.env.get('SUPABASE_URL')!
const SERVICE_KEY    = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
const RESEND_API_KEY = Deno.env.get('RESEND_API_KEY')!
const FROM    = 'ResponseOS <noreply@responseos.net>'
const APP_URL = 'https://responseos.net'
const SUPER_EMAILS = ['jlane@responseos.net', 'hseals@responseos.net']
const ROLES = ['admin', 'supervisor', 'employee', 'auditor']
const MAX_BULK = 500

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } })
const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!))
const validEmail = (e: string) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e)
const randomPassword = () => crypto.randomUUID() + 'Aa1!'

function welcomeHtml(first: string, company: string, email: string, link: string) {
  return `<!doctype html><html><body style="margin:0;background:#F5F3FF;font-family:Inter,Segoe UI,Arial,sans-serif">
  <table width="100%" cellpadding="0" cellspacing="0" style="padding:28px 12px"><tr><td align="center">
    <table width="560" cellpadding="0" cellspacing="0" style="max-width:560px;background:#fff;border-radius:14px;overflow:hidden;border:1px solid #E5E7EB">
      <tr><td style="background:#13082A;padding:18px 24px;color:#fff;font-size:18px;font-weight:800">ResponseOS</td></tr>
      <tr><td style="height:3px;background:#7C3AED;line-height:3px;font-size:0">&nbsp;</td></tr>
      <tr><td style="padding:26px 24px 6px">
        <div style="font-size:20px;font-weight:800;color:#111827;margin-bottom:8px">Welcome to ResponseOS, ${esc(first)}</div>
        <div style="font-size:14px;color:#4B5563;line-height:1.7">${company ? `<strong>${esc(company)}</strong> added you to ResponseOS` : 'Your ResponseOS account is ready'}, where you can see your certifications, training and assignments.</div>
      </td></tr>
      <tr><td style="padding:16px 24px">
        <a href="${link}" style="display:inline-block;background:#7C3AED;color:#fff;text-decoration:none;font-weight:700;font-size:14px;padding:12px 22px;border-radius:9px">Set your password</a>
        <div style="font-size:12px;color:#9CA3AF;margin-top:10px">Sign in with ${esc(email)}. If the link has expired, use “Forgot password” on the <a href="${APP_URL}/login" style="color:#7C3AED">login page</a>.</div>
      </td></tr>
      <tr><td style="padding:14px 24px;background:#F9FAFB;color:#9CA3AF;font-size:12px">ResponseOS · responseos.net</td></tr>
    </table>
  </td></tr></table></body></html>`
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })

  try {
    const db = createClient(SUPABASE_URL, SERVICE_KEY)

    // ---- Caller must be a signed-in admin ----
    const token = (req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '')
    const { data: { user: caller } } = await db.auth.getUser(token)
    if (!caller) return json({ error: 'Not signed in' }, 401)
    const { data: me } = await db.from('users')
      .select('id, role, org_id, is_demo').eq('id', caller.id).single()
    const isSuper = SUPER_EMAILS.includes(String(caller.email || '').toLowerCase())
    if (!me?.org_id || (String(me.role || '').toLowerCase() !== 'admin' && !isSuper)) {
      return json({ error: 'Only admins can add users' }, 403)
    }

    // New users always join the caller's company and demo status
    const orgId = me.org_id
    const isDemo = me.is_demo === true
    const { data: company } = await db.from('company_profiles').select('name').eq('org_id', orgId).maybeSingle()
    const companyName = company?.name || ''

    async function addOne(input: Record<string, unknown>) {
      const email = String(input.email || '').trim().toLowerCase()
      const full_name = String(input.full_name || '').trim()
      const role = ROLES.includes(String(input.role || '').toLowerCase()) ? String(input.role).toLowerCase() : 'employee'
      const department = String(input.department || '').trim() || null
      const password = typeof input.password === 'string' && input.password.length >= 8 ? input.password : randomPassword()

      if (!validEmail(email)) return { email, success: false, error: 'Invalid email' }
      if (!full_name) return { email, success: false, error: 'Name is required' }

      const { data: authData, error: authError } = await db.auth.admin.createUser({
        email, password, email_confirm: true,
      })
      if (authError || !authData?.user) {
        const msg = /already/i.test(authError?.message || '') ? 'This email already has an account' : (authError?.message || 'Could not create login')
        return { email, success: false, error: msg }
      }

      const { error: profileError } = await db.from('users').insert({
        id: authData.user.id, full_name, email, role, department,
        is_active: true, onboarded: false, is_demo: isDemo, org_id: orgId,
      })
      if (profileError) {
        await db.auth.admin.deleteUser(authData.user.id)   // roll back the login
        return { email, success: false, error: profileError.message }
      }

      // Welcome email with a secure set-password link (no passwords in email)
      let emailed = false
      if (!isDemo) {
        const { data: link } = await db.auth.admin.generateLink({
          type: 'recovery', email, options: { redirectTo: `${APP_URL}/reset-password` },
        })
        const actionLink = link?.properties?.action_link || `${APP_URL}/login`
        const res = await fetch('https://api.resend.com/emails', {
          method: 'POST',
          headers: { Authorization: `Bearer ${RESEND_API_KEY}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            from: FROM, to: [email],
            subject: "You've been added to ResponseOS",
            html: welcomeHtml(full_name.split(' ')[0], companyName, email, actionLink),
          }),
        })
        emailed = res.ok
      }

      await db.from('audit_logs').insert({
        actor_id: me.id, action: 'user_created', table_name: 'users',
        record_id: authData.user.id, after_state: { email, role, department }, org_id: orgId,
      })

      return { email, success: true, userId: authData.user.id, emailed }
    }

    const body = await req.json()

    // ---- Bulk mode (CSV roster import) ----
    if (Array.isArray(body.users)) {
      if (body.users.length > MAX_BULK) return json({ error: `Import up to ${MAX_BULK} people at a time` }, 400)
      const results = []
      for (const u of body.users) results.push(await addOne(u))
      return json({ results })
    }

    // ---- Single user mode ----
    const r = await addOne(body)
    if (!r.success) return json({ error: r.error }, 400)
    return json({ success: true, userId: r.userId, emailed: r.emailed })
  } catch (e) {
    return json({ error: String((e as Error).message || e) }, 400)
  }
})