import { useState } from 'react'
import Modal from './Modal'
import { supabase } from '../lib/supabase'
import { uploadFile, removeFile, openFile } from '../lib/files'

const BUCKET = 'certifications'

export default function EditCertificationModal({ cert, onClose, onSaved }) {
  const original = cert.doc_url || null            // file on record before this edit
  const [loading, setLoading] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [uploading, setUploading] = useState(false)
  const [error, setError] = useState(null)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [docPath, setDocPath] = useState(original)
  const [docName, setDocName] = useState(original ? 'Existing document' : null)
  const [form, setForm] = useState({
    cert_name: cert.cert_name || '',
    issuing_body: cert.issuing_body || '',
    issued_date: cert.issued_date || '',
    expiry_date: cert.expiry_date || '',
    status: cert.status || 'valid',
  })

  const isNewUpload = p => !!p && p !== original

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
      if (isNewUpload(docPath)) await removeFile(BUCKET, docPath)   // replacing an unsaved pick
      const path = await uploadFile(BUCKET, file)                   // company's private folder
      setDocPath(path)
      setDocName(file.name)
    } catch (err) {
      setError(err.message || 'Upload failed.')
    }
    setUploading(false)
  }

  // Original file is only deleted once you hit Save
  async function removeDoc() {
    if (isNewUpload(docPath)) await removeFile(BUCKET, docPath)
    setDocPath(null)
    setDocName(null)
  }

  async function handleCancel() {
    if (isNewUpload(docPath)) await removeFile(BUCKET, docPath)
    onClose()
  }

  async function handleSave() {
    if (!form.cert_name || !form.expiry_date) {
      setError('Please fill in certification name and expiry date.')
      return
    }
    setLoading(true)
    setError(null)
    const { error } = await supabase
      .from('certifications')
      .update({ ...form, issued_date: form.issued_date || null, doc_url: docPath })
      .eq('id', cert.id)
    if (error) { setError(error.message); setLoading(false); return }

    // Old file was replaced or removed, so clean it up
    if (original && original !== docPath) await removeFile(BUCKET, original)

    const { data: { user: authUser } } = await supabase.auth.getUser()
    await supabase.from('audit_logs').insert({
      actor_id: authUser?.id,
      action: 'certification_updated',
      table_name: 'certifications',
      record_id: cert.id,
      after_state: { cert: form.cert_name, document_changed: original !== docPath }
    })
    setLoading(false)
    onClose()
    onSaved('Certification updated successfully.', 'success')
  }

  async function handleDelete() {
    setDeleting(true)
    setError(null)
    const { error } = await supabase
      .from('certifications')
      .delete()
      .eq('id', cert.id)
    if (error) {
      setError(error.message)
      setDeleting(false)
      setConfirmDelete(false)
      return
    }
    // Remove the stored file(s) too
    if (original) await removeFile(BUCKET, original)
    if (isNewUpload(docPath)) await removeFile(BUCKET, docPath)

    const { data: { user: authUser } } = await supabase.auth.getUser()
    await supabase.from('audit_logs').insert({
      actor_id: authUser?.id,
      action: 'certification_deleted',
      table_name: 'certifications',
      record_id: cert.id,
      after_state: { cert: cert.cert_name }
    })
    setDeleting(false)
    onClose()
    onSaved('Certification deleted.', 'error')
  }

  const inputStyle = {
    width: '100%', padding: '9px 12px',
    borderRadius: 6, border: '1px solid #E4E6EF',
    background: '#fff', color: '#0F1117',
    fontSize: 13, fontFamily: 'Inter, sans-serif', outline: 'none'
  }
  const labelStyle = { fontSize: 12, color: '#6B7280', marginBottom: 5, display: 'block', fontWeight: 600 }

  return (
    <Modal title="Edit certification" onClose={handleCancel}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>

        <div>
          <label style={labelStyle}>Certification name *</label>
          <input type="text" value={form.cert_name} onChange={e => set('cert_name', e.target.value)} style={inputStyle} />
        </div>

        <div>
          <label style={labelStyle}>Issuing body</label>
          <input type="text" value={form.issuing_body} onChange={e => set('issuing_body', e.target.value)} style={inputStyle} />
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
          <label style={labelStyle}>Certificate document</label>
          <div style={{
            border: '2px dashed #E4E6EF', borderRadius: 8, padding: '16px',
            textAlign: 'center', background: '#F8F9FC', transition: 'all .12s'
          }}
            onMouseOver={e => e.currentTarget.style.borderColor = '#6B4EFF'}
            onMouseOut={e => e.currentTarget.style.borderColor = '#E4E6EF'}
          >
            {docPath ? (
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, justifyContent: 'center' }}>
                <div style={{ width: 32, height: 32, borderRadius: 6, background: '#EEF0FF', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 16 }}>📄</div>
                <div style={{ textAlign: 'left' }}>
                  <div style={{ fontSize: 13, fontWeight: 600, color: '#0F1117' }}>{docName}</div>
                  <button type="button" onClick={() => openFile(BUCKET, docPath)}
                    style={{ fontSize: 11, color: '#6B4EFF', fontWeight: 500, background: 'none', border: 'none', padding: 0, cursor: 'pointer', fontFamily: 'Inter, sans-serif' }}>
                    View document →
                  </button>
                </div>
                <button type="button" onClick={removeDoc}
                  style={{ marginLeft: 8, padding: '3px 8px', borderRadius: 4, border: '1px solid #FECACA', background: '#FEF2F2', color: '#DC2626', fontSize: 11, cursor: 'pointer' }}>
                  Remove
                </button>
              </div>
            ) : (
              <>
                <div style={{ fontSize: 24, marginBottom: 8 }}>📎</div>
                <div style={{ fontSize: 13, color: '#6B7280', marginBottom: 8 }}>
                  {uploading ? 'Uploading...' : 'Drop your certificate here or click to browse'}
                </div>
                <label style={{
                  padding: '7px 16px', background: '#6B4EFF', color: '#fff',
                  borderRadius: 6, fontSize: 12, fontWeight: 600, cursor: 'pointer',
                  opacity: uploading ? 0.6 : 1
                }}>
                  {uploading ? 'Uploading...' : 'Browse files'}
                  <input type="file" accept=".pdf,.jpg,.jpeg,.png,.doc,.docx" onChange={handleFileUpload}
                    style={{ display: 'none' }} disabled={uploading} />
                </label>
                <div style={{ fontSize: 11, color: '#9CA3AF', marginTop: 8 }}>PDF, JPG, PNG, DOC — max 10MB</div>
              </>
            )}
          </div>
        </div>

        {error && (
          <div style={{ background: '#FEF2F2', border: '1px solid #FECACA', borderRadius: 6, padding: '10px 12px', fontSize: 13, color: '#DC2626' }}>
            {error}
          </div>
        )}

        {/* Delete confirmation */}
        {confirmDelete && (
          <div style={{
            background: '#FEF2F2', border: '1px solid #FECACA',
            borderRadius: 8, padding: '14px 16px'
          }}>
            <div style={{ fontSize: 13, fontWeight: 600, color: '#DC2626', marginBottom: 10 }}>
              Are you sure you want to delete "{cert.cert_name}"? This cannot be undone.
            </div>
            <div style={{ display: 'flex', gap: 8 }}>
              <button type="button" onClick={handleDelete} disabled={deleting} style={{
                padding: '7px 16px', borderRadius: 6, border: 'none',
                background: '#DC2626', color: '#fff', fontSize: 13, fontWeight: 600,
                cursor: deleting ? 'not-allowed' : 'pointer', opacity: deleting ? 0.6 : 1
              }}>
                {deleting ? 'Deleting...' : 'Yes, delete'}
              </button>
              <button type="button" onClick={() => setConfirmDelete(false)} style={{
                padding: '7px 16px', borderRadius: 6,
                border: '1px solid #E4E6EF', background: '#fff',
                color: '#6B7280', fontSize: 13, cursor: 'pointer'
              }}>
                Cancel
              </button>
            </div>
          </div>
        )}

        <div style={{ display: 'flex', gap: 8, justifyContent: 'space-between', marginTop: 4 }}>
          {!confirmDelete && (
            <button type="button" onClick={() => setConfirmDelete(true)} disabled={loading || deleting}
              style={{
                padding: '8px 14px', borderRadius: 6,
                border: '1px solid #FECACA', background: '#FEF2F2',
                color: '#DC2626', fontSize: 13, cursor: 'pointer',
                opacity: loading || deleting ? 0.6 : 1
              }}>
              Delete
            </button>
          )}
          <div style={{ display: 'flex', gap: 8, marginLeft: 'auto' }}>
            <button type="button" className="btn btn-ghost" onClick={handleCancel}>Cancel</button>
            <button type="button" className="btn btn-primary" onClick={handleSave}
              disabled={loading || uploading} style={{ opacity: loading || uploading ? 0.6 : 1 }}>
              {loading ? 'Saving...' : 'Save changes'}
            </button>
          </div>
        </div>
      </div>
    </Modal>
  )
}