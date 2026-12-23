import { supabase } from './supabase'

let orgCache = { userId: null, orgId: null }

async function myOrg() {
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) throw new Error('Not signed in')
  if (orgCache.userId === user.id && orgCache.orgId) return orgCache.orgId
  const { data, error } = await supabase.from('users').select('org_id').eq('id', user.id).single()
  if (error || !data?.org_id) throw new Error('No company found for this account')
  orgCache = { userId: user.id, orgId: data.org_id }
  return data.org_id
}

// Works with old full public links AND new saved paths
export function toPath(bucket, value) {
  if (!value) return null
  if (/^https?:\/\//i.test(value)) {
    const marker = `/${bucket}/`
    const i = value.indexOf(marker)
    if (i === -1) return null
    return decodeURIComponent(value.slice(i + marker.length).split('?')[0])
  }
  return value
}

// Upload into the company's own folder. Save the returned path in doc_url / file_url.
export async function uploadFile(bucket, file) {
  const orgId = await myOrg()
  const ext = (file.name.split('.').pop() || 'bin').toLowerCase()
  const path = `${orgId}/${Date.now()}-${Math.random().toString(36).slice(2, 13)}.${ext}`
  const { error } = await supabase.storage.from(bucket).upload(path, file, {
    contentType: file.type || undefined,
    upsert: false,
  })
  if (error) throw error
  return path
}

// Temporary private link (default 1 hour)
export async function fileUrl(bucket, value, seconds = 3600) {
  const path = toPath(bucket, value)
  if (!path) return null
  const { data, error } = await supabase.storage.from(bucket).createSignedUrl(path, seconds)
  if (error) return null
  return data.signedUrl
}

// Open in a new tab (opens the tab first so pop-up blockers don't stop it)
export async function openFile(bucket, value) {
  const tab = window.open('', '_blank')
  const url = await fileUrl(bucket, value)
  if (url && tab) tab.location.href = url
  else {
    tab?.close()
    alert("Couldn't open this file. You may not have access to it.")
  }
}

export async function removeFile(bucket, value) {
  const path = toPath(bucket, value)
  if (!path) return
  await supabase.storage.from(bucket).remove([path])
}