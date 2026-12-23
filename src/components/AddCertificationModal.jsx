import { useState, useEffect } from 'react'
import Modal from './Modal'
import { supabase } from '../lib/supabase'
import { uploadFile, removeFile } from '../lib/files'

const BUCKET = 'certifications'

export default function AddCertificationModal({ onClose, onSaved }) {
  const [loading, setLoading] = useState(false)
  const [uploading, setUploading] = useState(false)
  const [error, setError] = useState(null)
  const [docPath, setDocPath] = useState(null)   // private storage path, not a public link
  const [docName, setDocName] = useState(null)
  const [form, setForm] = useState({
    user_id: '',
    cert_name: '',
    issuing_body: '',
    issued_date: '',
    expiry_date: '',
    status: 'valid',
  })
  const [users, setUsers] = useState([])

  useEffect(() => {
    async function loadUsers() {
      const { data: { user: authUser } } = await supabase.auth.getUser()
      if (!authUser) return
      const { data: profile } = await supabase
        .from('users').select('is_demo').eq('id', authUser.id).single()
      const isDemo = profile?.is_demo === true
      const { data } = await supabase
        .from('users')
        .select('id, full_name')
        .eq('is_active', true)
        .eq('is_demo', isDemo)
        .order('full_name')
      setUsers(data || [])
    }
    loadUsers()
  }, [])

  function set(field, value) {
    setForm(prev => ({ ...prev, [field]: value }))
  }

  async function handleFileUpload(e) {
    const file = e.target.files[0]
    e.target.value = ''
    if (!file) return
    if (file.size > 10 * 1024 * 1024) { setError('File must be under 10MB.'); return }
    setUploading(true)
    setError(null)
    try {
      if (docPath) await removeFile(BUCKET, docPath)   // replacing an earlier pick
      const path = await uploadFile(BUCKET, file)       // goes into your company's private folder
      setDocPath(path)
      setDocName(file.name)
    } catch (err) {
      setError(err.message || 'Upload failed.')
    }
    setUploading(false)
  }

  async function removeDoc() {
    if (docPath) await removeFile(BUCKET, docPath)
    setDocPath(null)
    setDocName(null)
  }

  // Closing without saving cleans up any file that was already uploaded
  async function handleCancel() {
    if (docPath) await removeFile(BUCKET, docPath)
    onClose()
  }

  async function handleSave() {
    if (!form.user_id || !form.cert_name || !form.expiry_date) {
      setError('Please fill in employee, certification name, and expiry date.')
      return
    }
    setLoading(true)
    setError(null)

    const { data: { user: authUser } } = await supabase.auth.getUser()
    const { data: profile } = await supabase
      .from('users').select('is_demo').eq('id', authUser.id).single()
    const isDemo = profile?.is_demo === true

    const { error } = await supabase.from('certifications').insert({
      ...form,
      issued_date: form.issued_date || null,
      doc_url: docPath,
      is_demo: isDemo
    })
    if (error) { setError(error.message); setLoading(false); return }

    await supabase.from('audit_logs').insert({
      actor_id: authUser.id,
      action: 'certification_added',
      table_name: 'certifications',
      after_state: { cert: form.cert_name, user: form.user_id, has_document: !!docPath }
    })

    setLoading(false)
    onSaved('Certification added successfully.')
    onClose()
  }

  const inputStyle = {
    width: '100%', padding: '9px 12px',
    borderRadius: 6, border: '1px solid rgba(139,92,246,0.25)',
    background: 'rgba(20,10,45,0.6)', color: '#F0EEFF',
    fontSize: 13, fontFamily: 'Inter, sans-serif', outline: 'none'
  }
  const labelStyle = { fontSize: 12, color: '#C4B5FD', marginBottom: 5, display: 'block', fontWeight: 600 }

  return (
    <Modal title="Add certification" onClose={handleCancel}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>

        <div>
          <label style={labelStyle}>Employee *</label>
          <select value={form.user_id} onChange={e => set('user_id', e.target.value)} style={inputStyle}>
            <option value="">Select employee...</option>
            {users.map(u => <option key={u.id} value={u.id}>{u.full_name}</option>)}
          </select>
        </div>

        <div>
          <label style={labelStyle}>Certification name *</label>
          <input type="text" placeholder="e.g. OSHA 30-Hour"
            value={form.cert_name} onChange={e => set('cert_name', e.target.value)} style={inputStyle} />
        </div>

        <div>
          <label style={labelStyle}>Issuing body</label>
          <input type="text" placeholder="e.g. OSHA, ISO, NERC"
            value={form.issuing_body} onChange={e => set('issuing_body', e.target.value)} style={inputStyle} />
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
          <div>
            <label style={labelStyle}>Issue date</label>
            <input type="date" value={form.issued_date} onChange={e => set('issued_date', e.target.value)} style={inputStyle} />
          </div>
          <div>
            <label style={labelStyle}>Expiry date *</label>
            <input type="date" value={form.expiry_date} onChange={e => set('expiry_date', e.target.value)} style={inputStyle} />
          </div>
        </div>

        <div>
          <label style={labelStyle}>Status</label>
          <select value={form.status} onChange={e => set('status', e.target.value)} style={inputStyle}>
            <option value="valid">Valid</option>
            <option value="expiring">Expiring soon</option>
            <option value="expired">Expired</option>
          </select>
        </div>

        {/* File upload */}
        <div>
          <label style={labelStyle}>Attach certificate document</label>
          <div style={{
            border: '2px dashed rgba(139,92,246,0.3)', borderRadius: 8, padding: '16px',
            textAlign: 'center', background: 'rgba(20,10,45,0.4)', transition: 'all .12s'
          }}
            onMouseOver={e => e.currentTarget.style.borderColor = 'rgba(139,92,246,0.6)'}
            onMouseOut={e => e.currentTarget.style.borderColor = 'rgba(139,92,246,0.3)'}
          >
            {docPath ? (
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, justifyContent: 'center' }}>
                <div style={{ width: 32, height: 32, borderRadius: 6, background: 'rgba(139,92,246,0.15)', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 16 }}>📄</div>
                <div>
                  <div style={{ fontSize: 13, fontWeight: 600, color: '#F0EEFF' }}>{docName}</div>
                  <div style={{ fontSize: 11, color: '#34D399', fontWeight: 500 }}>✓ Uploaded securely</div>
                </div>
                <button type="button" onClick={removeDoc}
                  style={{ marginLeft: 8, padding: '3px 8px', borderRadius: 4, border: '1px solid rgba(248,113,113,0.3)', background: 'rgba(248,113,113,0.1)', color: '#F87171', fontSize: 11, cursor: 'pointer' }}>
                  Remove
                </button>
              </div>
            ) : (
              <>
                <div style={{ fontSize: 24, marginBottom: 8 }}>📎</div>
                <div style={{ fontSize: 13, color: '#9B8ABB', marginBottom: 8 }}>
                  {uploading ? 'Uploading...' : 'Drop your certificate here or click to browse'}
                </div>
                <label style={{
                  padding: '7px 16px', background: 'linear-gradient(135deg, #7C3AED, #5B21B6)',
                  color: '#fff', borderRadius: 6, fontSize: 12, fontWeight: 600, cursor: 'pointer',
                  opacity: uploading ? 0.6 : 1
                }}>
                  {uploading ? 'Uploading...' : 'Browse files'}
                  <input type="file" accept=".pdf,.jpg,.jpeg,.png,.doc,.docx" onChange={handleFileUpload}
                    style={{ display: 'none' }} disabled={uploading} />
                </label>
                <div style={{ fontSize: 11, color: '#6060AA', marginTop: 8 }}>PDF, JPG, PNG, DOC — max 10MB</div>
              </>
            )}
          </div>
        </div>

        {error && (
          <div style={{ background: 'rgba(248,113,113,0.1)', border: '1px solid rgba(248,113,113,0.3)', borderRadius: 6, padding: '10px 12px', fontSize: 13, color: '#FCA5A5' }}>
            {error}
          </div>
        )}

        <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', marginTop: 4 }}>
          <button type="button" className="btn btn-ghost" onClick={handleCancel}>Cancel</button>
          <button type="button" className="btn btn-primary" onClick={handleSave}
            disabled={loading || uploading} style={{ opacity: loading || uploading ? 0.6 : 1 }}>
            {loading ? 'Saving...' : 'Add certification'}
          </button>
        </div>
      </div>
    </Modal>
  )
}