export async function independentPhotoFile(source, timeout = 30000) {
  let timer;
  try {
    if (!(source instanceof Blob) || !source.size) throw new Error('图片文件为空');
    const bytes = await Promise.race([
      source.arrayBuffer(),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('图片读取超时')), timeout); }),
    ]);
    if (bytes.byteLength !== source.size) throw new Error('图片数据不完整');
    // Copy bytes, not the original File/Blob reference retained by Safari.
    return new File([bytes], source.name || 'photograph.bin', {
      type: source.type || 'application/octet-stream',
      lastModified: source.lastModified ?? Date.now(),
    });
  } catch (cause) {
    const error = new Error('无法读取照片数据，请重新选择原照片');
    error.name = 'PhotoReadError';
    error.cause = cause;
    throw error;
  } finally { clearTimeout(timer); }
}

export function isHeic(file) {
  return /\.(heic|heif)$/i.test(file.name || '') || /image\/(heic|heif)/i.test(file.type);
}

export async function createPhotoPreview(blob, name = blob.name) {
  if (!isHeic({ name, type: blob.type })) return blob;
  const { default: heic2any } = await import('heic2any');
  const result = await heic2any({ blob, toType: 'image/jpeg', quality: 0.94 });
  const preview = Array.isArray(result) ? result[0] : result;
  if (!(preview instanceof Blob)) throw new Error('无法读取 HEIC 照片');
  return preview;
}
