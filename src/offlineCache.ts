const IDB_NAME = 'nahla_local_cache';
const IDB_VERSION = 1;
const STORE_KV = 'kv';
const STORE_PHOTOS = 'photos';

let dbPromise: Promise<IDBDatabase> | null = null;

function openLocalDb(): Promise<IDBDatabase> {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const request = indexedDB.open(IDB_NAME, IDB_VERSION);
      request.onupgradeneeded = () => {
        const database = request.result;
        if (!database.objectStoreNames.contains(STORE_KV)) {
          database.createObjectStore(STORE_KV);
        }
        if (!database.objectStoreNames.contains(STORE_PHOTOS)) {
          database.createObjectStore(STORE_PHOTOS);
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }
  return dbPromise;
}

export async function saveLocalProfile<T>(uid: string, profile: T): Promise<void> {
  try {
    const idb = await openLocalDb();
    await new Promise<void>((resolve, reject) => {
      const tx = idb.transaction(STORE_KV, 'readwrite');
      tx.objectStore(STORE_KV).put(profile, `profile:${uid}`);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch (err) {
    console.warn('saveLocalProfile failed:', err);
  }
}

export async function loadLocalProfile<T>(uid: string): Promise<T | null> {
  try {
    const idb = await openLocalDb();
    return await new Promise<T | null>((resolve, reject) => {
      const tx = idb.transaction(STORE_KV, 'readonly');
      const req = tx.objectStore(STORE_KV).get(`profile:${uid}`);
      req.onsuccess = () => resolve((req.result as T) ?? null);
      req.onerror = () => reject(req.error);
    });
  } catch {
    return null;
  }
}

export async function saveSessionSnapshot<T>(session: T): Promise<void> {
  try {
    const idb = await openLocalDb();
    await new Promise<void>((resolve, reject) => {
      const tx = idb.transaction(STORE_KV, 'readwrite');
      tx.objectStore(STORE_KV).put(session, 'active_session');
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch (err) {
    console.warn('saveSessionSnapshot failed:', err);
  }
}

export async function loadSessionSnapshot<T>(): Promise<T | null> {
  try {
    const idb = await openLocalDb();
    return await new Promise<T | null>((resolve, reject) => {
      const tx = idb.transaction(STORE_KV, 'readonly');
      const req = tx.objectStore(STORE_KV).get('active_session');
      req.onsuccess = () => resolve((req.result as T) ?? null);
      req.onerror = () => reject(req.error);
    });
  } catch {
    return null;
  }
}

export async function clearSessionSnapshot(): Promise<void> {
  try {
    const idb = await openLocalDb();
    await new Promise<void>((resolve, reject) => {
      const tx = idb.transaction(STORE_KV, 'readwrite');
      tx.objectStore(STORE_KV).delete('active_session');
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // ignore
  }
}

export async function saveLocalAppData<G, M>(uid: string, galleries: G[], memories: M[]): Promise<void> {
  try {
    const idb = await openLocalDb();
    await new Promise<void>((resolve, reject) => {
      const tx = idb.transaction(STORE_KV, 'readwrite');
      tx.objectStore(STORE_KV).put({ galleries, memories }, `appdata:${uid}`);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch (err) {
    console.warn('saveLocalAppData failed:', err);
  }
}

export async function loadLocalAppData<G, M>(
  uid: string
): Promise<{ galleries: G[]; memories: M[] } | null> {
  try {
    const idb = await openLocalDb();
    return await new Promise<{ galleries: G[]; memories: M[] } | null>((resolve, reject) => {
      const tx = idb.transaction(STORE_KV, 'readonly');
      const req = tx.objectStore(STORE_KV).get(`appdata:${uid}`);
      req.onsuccess = () =>
        resolve((req.result as { galleries: G[]; memories: M[] }) ?? null);
      req.onerror = () => reject(req.error);
    });
  } catch {
    return null;
  }
}

export async function saveLocalPhotos(memoryId: string, photos: string[]): Promise<void> {
  try {
    const idb = await openLocalDb();
    await new Promise<void>((resolve, reject) => {
      const tx = idb.transaction(STORE_PHOTOS, 'readwrite');
      tx.objectStore(STORE_PHOTOS).put(photos, memoryId);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch (err) {
    console.warn('saveLocalPhotos failed:', err);
  }
}

export async function loadLocalPhotos(memoryId: string): Promise<string[] | null> {
  try {
    const idb = await openLocalDb();
    return await new Promise<string[] | null>((resolve, reject) => {
      const tx = idb.transaction(STORE_PHOTOS, 'readonly');
      const req = tx.objectStore(STORE_PHOTOS).get(memoryId);
      req.onsuccess = () => resolve((req.result as string[]) ?? null);
      req.onerror = () => reject(req.error);
    });
  } catch {
    return null;
  }
}

export async function deleteLocalPhotos(memoryId: string): Promise<void> {
  try {
    const idb = await openLocalDb();
    await new Promise<void>((resolve, reject) => {
      const tx = idb.transaction(STORE_PHOTOS, 'readwrite');
      tx.objectStore(STORE_PHOTOS).delete(memoryId);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // ignore
  }
}

export async function compressImageFile(
  file: File,
  maxDimension: number,
  maxDataUrlLength: number
): Promise<string> {
  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Gambar tidak dapat dibaca.'));
      el.src = objectUrl;
    });

    const scale = Math.min(1, maxDimension / Math.max(img.naturalWidth || 1, img.naturalHeight || 1));
    const width = Math.max(1, Math.round((img.naturalWidth || 1) * scale));
    const height = Math.max(1, Math.round((img.naturalHeight || 1) * scale));

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas tidak tersedia.');
    ctx.drawImage(img, 0, 0, width, height);

    let quality = 0.8;
    let dataUrl = canvas.toDataURL('image/jpeg', quality);
    while (dataUrl.length > maxDataUrlLength && quality > 0.32) {
      quality -= 0.12;
      dataUrl = canvas.toDataURL('image/jpeg', quality);
    }

    if (dataUrl.length > maxDataUrlLength) {
      const shrinkScale = Math.sqrt(maxDataUrlLength / dataUrl.length) * 0.9;
      canvas.width = Math.max(64, Math.round(width * shrinkScale));
      canvas.height = Math.max(64, Math.round(height * shrinkScale));
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      dataUrl = canvas.toDataURL('image/jpeg', 0.65);
    }

    return dataUrl;
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

async function loadImageElement(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    if (!src.startsWith('data:') && !src.startsWith('blob:')) {
      img.crossOrigin = 'anonymous';
    }
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Gambar tidak dapat dimuat untuk memproses background.'));
    img.src = src;
  });
}

function encodeCanvasWithAlpha(
  sourceCanvas: HTMLCanvasElement,
  maxDataUrlLength: number
): string {
  const tryEncode = (canvas: HTMLCanvasElement, mime: string, quality?: number) =>
    quality !== undefined ? canvas.toDataURL(mime, quality) : canvas.toDataURL(mime);

  // WebP preserves alpha with ~4x smaller size than PNG on modern desktop & mobile browsers
  let mime = 'image/webp';
  let probe = tryEncode(sourceCanvas, mime, 0.88);
  if (!probe.startsWith('data:image/webp')) {
    mime = 'image/png';
    probe = tryEncode(sourceCanvas, mime);
  }

  let dataUrl = probe;
  if (mime === 'image/webp') {
    let quality = 0.84;
    while (dataUrl.length > maxDataUrlLength && quality > 0.36) {
      dataUrl = tryEncode(sourceCanvas, mime, quality);
      quality -= 0.12;
    }
  }

  if (dataUrl.length > maxDataUrlLength) {
    const workCanvas = document.createElement('canvas');
    const workCtx = workCanvas.getContext('2d');
    if (workCtx) {
      let scale = Math.sqrt(maxDataUrlLength / dataUrl.length) * 0.88;
      for (let attempt = 0; attempt < 3 && dataUrl.length > maxDataUrlLength; attempt++) {
        workCanvas.width = Math.max(72, Math.round(sourceCanvas.width * scale));
        workCanvas.height = Math.max(72, Math.round(sourceCanvas.height * scale));
        workCtx.clearRect(0, 0, workCanvas.width, workCanvas.height);
        workCtx.drawImage(sourceCanvas, 0, 0, workCanvas.width, workCanvas.height);
        dataUrl = mime === 'image/webp' ? tryEncode(workCanvas, mime, 0.72) : tryEncode(workCanvas, mime);
        scale *= 0.78;
      }
    }
  }

  return dataUrl;
}

function colorDist(
  r1: number,
  g1: number,
  b1: number,
  r2: number,
  g2: number,
  b2: number
): number {
  const dr = r1 - r2;
  const dg = g1 - g2;
  const db = b1 - b2;
  // Weighted perceptual RGB distance
  return Math.sqrt(2 * dr * dr + 4 * dg * dg + 3 * db * db);
}

/**
 * Lightweight, 100% offline edge-connected background removal:
 * samples border backdrop colors, flood-fills connected backdrop regions
 * without erasing enclosed subject highlights, and applies soft edge feathering.
 */
export async function removeImageBackground(
  source: File | string,
  maxDimension: number,
  maxDataUrlLength: number
): Promise<string> {
  const isFile = source instanceof File;
  const srcUrl = isFile ? URL.createObjectURL(source) : source;
  try {
    const img = await loadImageElement(srcUrl);
    const natW = img.naturalWidth || 1;
    const natH = img.naturalHeight || 1;
    const scale = Math.min(1, maxDimension / Math.max(natW, natH));
    const width = Math.max(1, Math.round(natW * scale));
    const height = Math.max(1, Math.round(natH * scale));

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) throw new Error('Canvas tidak tersedia.');

    ctx.drawImage(img, 0, 0, width, height);
    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;
    const total = width * height;

    // 1. Gather perimeter samples (top, bottom, left, right)
    const borderSamples: Array<[number, number, number]> = [];
    let transparentEdgeCount = 0;
    let totalEdgeCount = 0;
    const samplePixel = (x: number, y: number) => {
      const idx = (y * width + x) * 4;
      totalEdgeCount++;
      if (data[idx + 3] < 40) {
        transparentEdgeCount++;
        return;
      }
      borderSamples.push([data[idx], data[idx + 1], data[idx + 2]]);
    };

    const stepX = Math.max(1, Math.floor(width / 48));
    const stepY = Math.max(1, Math.floor(height / 48));
    for (let x = 0; x < width; x += stepX) {
      samplePixel(x, 0);
      samplePixel(x, height - 1);
    }
    for (let y = 0; y < height; y += stepY) {
      samplePixel(0, y);
      samplePixel(width - 1, y);
    }

    // Already transparent cutout
    if (totalEdgeCount > 0 && transparentEdgeCount / totalEdgeCount > 0.65) {
      return encodeCanvasWithAlpha(canvas, maxDataUrlLength);
    }

    if (!borderSamples.length) {
      return encodeCanvasWithAlpha(canvas, maxDataUrlLength);
    }

    // Compute median border RGB as primary backdrop seed
    const rs = borderSamples.map((s) => s[0]).sort((a, b) => a - b);
    const gs = borderSamples.map((s) => s[1]).sort((a, b) => a - b);
    const bs = borderSamples.map((s) => s[2]).sort((a, b) => a - b);
    const mid = Math.floor(borderSamples.length / 2);
    const seedR = rs[mid];
    const seedG = gs[mid];
    const seedB = bs[mid];

    // Also capture 4 corner colors to handle gentle lighting gradients across studio backdrops
    const corners: Array<[number, number, number]> = [
      [0, 0],
      [width - 1, 0],
      [0, height - 1],
      [width - 1, height - 1],
    ].map(([cx, cy]) => {
      const i = (cy * width + cx) * 4;
      return [data[i], data[i + 1], data[i + 2]];
    });

    const minRefDist = (r: number, g: number, b: number) => {
      let best = colorDist(r, g, b, seedR, seedG, seedB);
      for (let c = 0; c < corners.length; c++) {
        const d = colorDist(r, g, b, corners[c][0], corners[c][1], corners[c][2]);
        if (d < best) best = d;
      }
      return best;
    };

    // Estimate backdrop variance along edges to adapt tolerance automatically
    const edgeDists = borderSamples.map(([r, g, b]) => minRefDist(r, g, b)).sort((a, b) => a - b);
    const p75EdgeDist = edgeDists[Math.min(edgeDists.length - 1, Math.floor(edgeDists.length * 0.75))];
    const globalMaxDist = Math.min(145, Math.max(76, p75EdgeDist * 2.15 + 48));
    const stepMaxDist = 36;

    // 2. Flood-fill from all perimeter pixels
    const bgMask = new Uint8Array(total);
    const queue = new Int32Array(total);
    let qHead = 0;
    let qTail = 0;

    const tryEnqueueSeed = (x: number, y: number) => {
      const pos = y * width + x;
      if (bgMask[pos]) return;
      const i = pos * 4;
      if (data[i + 3] < 40 || minRefDist(data[i], data[i + 1], data[i + 2]) <= globalMaxDist) {
        bgMask[pos] = 1;
        queue[qTail++] = pos;
      }
    };

    for (let x = 0; x < width; x++) {
      tryEnqueueSeed(x, 0);
      tryEnqueueSeed(x, height - 1);
    }
    for (let y = 1; y < height - 1; y++) {
      tryEnqueueSeed(0, y);
      tryEnqueueSeed(width - 1, y);
    }

    const dx = [1, -1, 0, 0];
    const dy = [0, 0, 1, -1];
    while (qHead < qTail) {
      const cur = queue[qHead++];
      const cx = cur % width;
      const cy = (cur - cx) / width;
      const ci = cur * 4;
      const cr = data[ci];
      const cg = data[ci + 1];
      const cb = data[ci + 2];

      for (let k = 0; k < 4; k++) {
        const nx = cx + dx[k];
        const ny = cy + dy[k];
        if (nx < 0 || nx >= width || ny < 0 || ny >= height) continue;
        const nPos = ny * width + nx;
        if (bgMask[nPos]) continue;
        const ni = nPos * 4;
        const na = data[ni + 3];
        if (na < 40) {
          bgMask[nPos] = 1;
          queue[qTail++] = nPos;
          continue;
        }
        const nr = data[ni];
        const ng = data[ni + 1];
        const nb = data[ni + 2];
        const dNeighbor = colorDist(cr, cg, cb, nr, ng, nb);
        const dRef = minRefDist(nr, ng, nb);
        if (dNeighbor <= stepMaxDist && dRef <= globalMaxDist) {
          bgMask[nPos] = 1;
          queue[qTail++] = nPos;
        }
      }
    }

    // 3. Apply transparency + 2px soft alpha feathering & backdrop color decontamination
    const isBoundary = new Uint8Array(total);
    for (let pos = 0; pos < total; pos++) {
      if (bgMask[pos]) {
        data[pos * 4 + 3] = 0;
        continue;
      }
      const x = pos % width;
      const y = (pos - x) / width;
      for (let k = 0; k < 4; k++) {
        const nx = x + dx[k];
        const ny = y + dy[k];
        if (nx >= 0 && nx < width && ny >= 0 && ny < height && bgMask[ny * width + nx]) {
          isBoundary[pos] = 1;
          break;
        }
      }
    }

    for (let pos = 0; pos < total; pos++) {
      if (!isBoundary[pos]) continue;
      const i = pos * 4;
      const r = data[i];
      const g = data[i + 1];
      const b = data[i + 2];
      const dRef = minRefDist(r, g, b);
      if (dRef < globalMaxDist * 1.15) {
        const factor = Math.max(0.18, Math.min(1, (dRef - globalMaxDist * 0.45) / (globalMaxDist * 0.7)));
        data[i + 3] = Math.round(data[i + 3] * factor);
        // Gentle fringe pull away from backdrop seed to prevent light/dark halo
        const mix = (1 - factor) * 0.35;
        data[i] = Math.max(0, Math.min(255, Math.round((r - seedR * mix) / (1 - mix))));
        data[i + 1] = Math.max(0, Math.min(255, Math.round((g - seedG * mix) / (1 - mix))));
        data[i + 2] = Math.max(0, Math.min(255, Math.round((b - seedB * mix) / (1 - mix))));
      }
    }

    ctx.putImageData(imageData, 0, 0);
    return encodeCanvasWithAlpha(canvas, maxDataUrlLength);
  } finally {
    if (isFile) URL.revokeObjectURL(srcUrl);
  }
}
