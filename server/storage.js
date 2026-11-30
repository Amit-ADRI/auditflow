import { v2 as cloudinary } from 'cloudinary'
import fs from 'node:fs/promises'
import path from 'node:path'
import crypto from 'node:crypto'

const configured = Boolean(process.env.CLOUDINARY_CLOUD_NAME && process.env.CLOUDINARY_API_KEY && process.env.CLOUDINARY_API_SECRET)
if (configured) cloudinary.config({ cloud_name: process.env.CLOUDINARY_CLOUD_NAME, api_key: process.env.CLOUDINARY_API_KEY, api_secret: process.env.CLOUDINARY_API_SECRET })

export const storageMode = configured ? 'cloudinary' : 'local'
const localPath = publicId => path.resolve('storage/uploads', path.basename(publicId))

export async function saveFile(file, folder = 'auditflow') {
  if (configured) {
    // 'authenticated' files can only be opened through a signed link (see fileUrl), never by guessing the URL.
    const result = await new Promise((resolve, reject) => {
      const stream = cloudinary.uploader.upload_stream({ folder, resource_type: 'auto', type: 'authenticated', use_filename: true, unique_filename: true }, (error, data) => error ? reject(error) : resolve(data))
      stream.end(file.buffer)
    })
    return { provider: 'cloudinary', url: result.secure_url, publicId: result.public_id, name: file.originalname, size: file.size }
  }
  const dir = path.resolve('storage/uploads')
  await fs.mkdir(dir, { recursive: true })
  const safe = file.originalname.replace(/[^a-zA-Z0-9._-]/g, '-')
  const filename = `${Date.now()}-${crypto.randomBytes(4).toString('hex')}-${safe}`
  await fs.writeFile(path.join(dir, filename), file.buffer)
  return { provider: 'local', url: `/uploads/${filename}`, publicId: filename, name: file.originalname, size: file.size }
}

// Cloudinary delivery URLs look like https://res.cloudinary.com/<cloud>/<resource_type>/<type>/v123/<public_id>.<ext>
const cloudinaryParts = url => {
  const m = String(url || '').match(/\/(image|video|raw)\/(upload|authenticated|private)\/(?:v\d+\/)?.+?(?:\.([a-z0-9]+))?(?:\?.*)?$/i)
  return { resourceType: m?.[1] || 'image', type: m?.[2] || 'upload', format: m?.[3] || '' }
}

// Where to send a viewer for a stored file. Authenticated Cloudinary files get a signed link valid for 5 minutes;
// files uploaded before that change were public and keep their stored URL. Local files return null (served by the app).
export function fileUrl(attachment) {
  if (String(attachment.provider).toUpperCase() !== 'CLOUDINARY') return null
  const { resourceType, type, format } = cloudinaryParts(attachment.url)
  if (type !== 'authenticated' || !configured) return attachment.url
  // Raw files keep their extension in the public id, so no separate format is passed for them.
  return cloudinary.utils.private_download_url(attachment.publicId, resourceType === 'raw' ? '' : format, { resource_type: resourceType, type: 'authenticated', expires_at: Math.floor(Date.now() / 1000) + 300 })
}
export const localFile = attachment => localPath(attachment.publicId)

// Deletes a stored file (LOCAL or CLOUDINARY). Never throws: a missing file must not block removing its record.
export async function removeFile(attachment) {
  try {
    if (String(attachment.provider).toUpperCase() === 'CLOUDINARY') {
      if (!configured) return console.warn('Cloudinary is not configured; could not delete', attachment.publicId)
      const { resourceType, type } = cloudinaryParts(attachment.url)
      await cloudinary.uploader.destroy(attachment.publicId, { resource_type: resourceType, type, invalidate: true })
    } else await fs.unlink(localPath(attachment.publicId))
  } catch (e) { if (e?.code !== 'ENOENT') console.error('Could not delete stored file', attachment.publicId, e?.message || e) }
}
