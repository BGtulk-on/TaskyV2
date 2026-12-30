export const MAX_AVATAR_BYTES = 4 * 1024 * 1024

export function compressAvatarFile(file) {
  return new Promise((resolve, reject) => {
    if (!file || typeof file.type !== 'string' || !file.type.startsWith('image/')) {
      reject(new Error('Please select a valid image file'))
      return
    }
    if (file.size > MAX_AVATAR_BYTES) {
      reject(new Error('File > 4MB'))
      return
    }

    const objectUrl = URL.createObjectURL(file)
    const img = new Image()

    img.onload = () => {
      try {
        const srcW = img.naturalWidth || img.width
        const srcH = img.naturalHeight || img.height
        if (!srcW || !srcH) {
          reject(new Error('Could not read image dimensions'))
          return
        }

        const maxDim = 256
        const scale = Math.min(1, maxDim / Math.max(srcW, srcH))
        const width = Math.max(1, Math.round(srcW * scale))
        const height = Math.max(1, Math.round(srcH * scale))

        const canvas = document.createElement('canvas')
        canvas.width = width
        canvas.height = height
        const ctx = canvas.getContext('2d')
        if (!ctx) {
          reject(new Error('Could not process image'))
          return
        }

        ctx.drawImage(img, 0, 0, width, height)

        let dataUrl = canvas.toDataURL('image/webp', 0.8)
        if (!dataUrl || !dataUrl.startsWith('data:image/webp')) {
          dataUrl = canvas.toDataURL('image/jpeg', 0.8)
        }
        resolve(dataUrl)
      } catch {
        reject(new Error('Failed to compress image'))
      } finally {
        URL.revokeObjectURL(objectUrl)
      }
    }

    img.onerror = () => {
      URL.revokeObjectURL(objectUrl)
      reject(new Error('Failed to load image file'))
    }

    img.src = objectUrl
  })
}
