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
  // Weighted perceptual RGB distance (range 0..765)
  return Math.sqrt(2 * dr * dr + 4 * dg * dg + 3 * db * db);
}

function getChromaVector(r: number, g: number, b: number): [number, number, number] {
  const avg = (r + g + b) / 3;
  return [r - avg, g - avg, b - avg];
}

function chromaDist(
  r1: number,
  g1: number,
  b1: number,
  r2: number,
  g2: number,
  b2: number
): number {
  const [cr1, cg1, cb1] = getChromaVector(r1, g1, b1);
  const [cr2, cg2, cb2] = getChromaVector(r2, g2, b2);
  const dr = cr1 - cr2;
  const dg = cg1 - cg2;
  const db = cb1 - cb2;
  return Math.sqrt(dr * dr + dg * dg + db * db);
}

interface BackdropStop {
  r: number;
  g: number;
  b: number;
  spread: number;
  chromaSpread: number;
}

/**
 * Lightweight, 100% offline background-color-only removal:
 * 1) Clusters upper-perimeter samples so clothing/shoulders at the bottom edge never become background seeds.
 * 2) Uses both perceptual RGB distance and hue/chroma distance to block leaking into skin, hair, or clothing.
 * 3) Flood-fills from perimeter backdrop pixels and cleans trapped chromatic studio backdrop pockets.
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

    // 1. Sample top edge and upper left/right edges (avoid bottom clothes/shoulders)
    const upperSamples: Array<[number, number, number]> = [];
    let transparentEdgeCount = 0;
    let totalEdgeCount = 0;
    const pushBorderSample = (x: number, y: number, collectColor: boolean) => {
      const idx = (y * width + x) * 4;
      totalEdgeCount++;
      if (data[idx + 3] < 40) {
        transparentEdgeCount++;
        return;
      }
      if (collectColor) {
        upperSamples.push([data[idx], data[idx + 1], data[idx + 2]]);
      }
    };

    const stepX = Math.max(1, Math.floor(width / 60));
    const stepY = Math.max(1, Math.floor(height / 60));
    const upperEdgeYLimit = Math.max(2, Math.floor(height * 0.58));

    for (let x = 0; x < width; x += stepX) {
      pushBorderSample(x, 0, true);
      pushBorderSample(x, height - 1, false);
    }
    for (let y = 0; y < height; y += stepY) {
      const isUpper = y <= upperEdgeYLimit;
      pushBorderSample(0, y, isUpper);
      pushBorderSample(width - 1, y, isUpper);
    }

    // Already transparent cutout
    if (totalEdgeCount > 0 && transparentEdgeCount / totalEdgeCount > 0.65) {
      return encodeCanvasWithAlpha(canvas, maxDataUrlLength);
    }

    if (!upperSamples.length) {
      return encodeCanvasWithAlpha(canvas, maxDataUrlLength);
    }

    // 2. Cluster upper-border samples to isolate the true background color(s)
    interface RawCluster {
      sumR: number;
      sumG: number;
      sumB: number;
      meanR: number;
      meanG: number;
      meanB: number;
      samples: Array<[number, number, number]>;
    }
    const clusters: RawCluster[] = [];
    const clusterRadius = 42;
    const clusterChromaRadius = 22;

    for (const [r, g, b] of upperSamples) {
      let bestIdx = -1;
      let bestDist = Infinity;
      for (let i = 0; i < clusters.length; i++) {
        const c = clusters[i];
        const d = colorDist(r, g, b, c.meanR, c.meanG, c.meanB);
        const cd = chromaDist(r, g, b, c.meanR, c.meanG, c.meanB);
        if (d <= clusterRadius && cd <= clusterChromaRadius && d < bestDist) {
          bestDist = d;
          bestIdx = i;
        }
      }
      if (bestIdx >= 0) {
        const c = clusters[bestIdx];
        c.sumR += r;
        c.sumG += g;
        c.sumB += b;
        c.samples.push([r, g, b]);
        const n = c.samples.length;
        c.meanR = c.sumR / n;
        c.meanG = c.sumG / n;
        c.meanB = c.sumB / n;
      } else {
        clusters.push({
          sumR: r,
          sumG: g,
          sumB: b,
          meanR: r,
          meanG: g,
          meanB: b,
          samples: [[r, g, b]],
        });
      }
    }

    clusters.sort((a, b) => b.samples.length - a.samples.length);
    const primary = clusters[0];
    if (!primary) {
      return encodeCanvasWithAlpha(canvas, maxDataUrlLength);
    }

    // Keep primary backdrop cluster + secondary shaded stops of the same backdrop (never unrelated subject colors)
    const selectedClusters: RawCluster[] = [primary];
    for (let i = 1; i < clusters.length && selectedClusters.length < 3; i++) {
      const candidate = clusters[i];
      const coverage = candidate.samples.length / upperSamples.length;
      if (coverage < 0.1) continue;
      const dToPrimary = colorDist(
        candidate.meanR,
        candidate.meanG,
        candidate.meanB,
        primary.meanR,
        primary.meanG,
        primary.meanB
      );
      const cdToPrimary = chromaDist(
        candidate.meanR,
        candidate.meanG,
        candidate.meanB,
        primary.meanR,
        primary.meanG,
        primary.meanB
      );
      if (dToPrimary <= 115 && cdToPrimary <= 28) {
        selectedClusters.push(candidate);
      }
    }

    const backdropStops: BackdropStop[] = selectedClusters.map((c) => {
      const dists = c.samples
        .map(([r, g, b]) => colorDist(r, g, b, c.meanR, c.meanG, c.meanB))
        .sort((a, b) => a - b);
      const chromaDists = c.samples
        .map(([r, g, b]) => chromaDist(r, g, b, c.meanR, c.meanG, c.meanB))
        .sort((a, b) => a - b);
      const p85Idx = Math.min(c.samples.length - 1, Math.floor(c.samples.length * 0.85));
      return {
        r: Math.round(c.meanR),
        g: Math.round(c.meanG),
        b: Math.round(c.meanB),
        spread: dists[p85Idx] ?? 10,
        chromaSpread: chromaDists[p85Idx] ?? 6,
      };
    });

    const primaryStop = backdropStops[0];
    const [pcR, pcG, pcB] = getChromaVector(primaryStop.r, primaryStop.g, primaryStop.b);
    const primaryChromaMagnitude = Math.sqrt(pcR * pcR + pcG * pcG + pcB * pcB);
    const isChromaticBackdrop = primaryChromaMagnitude >= 26;

    const maxSpread = Math.max(...backdropStops.map((s) => s.spread));
    const maxChromaSpread = Math.max(...backdropStops.map((s) => s.chromaSpread));

    const maxColorDist = Math.min(82, Math.max(40, maxSpread * 2.0 + 26));
    const maxChromaDist = isChromaticBackdrop
      ? Math.min(40, Math.max(22, maxChromaSpread * 1.7 + 16))
      : Math.min(28, Math.max(17, maxChromaSpread * 1.5 + 13));
    const stepMaxDist = Math.min(28, Math.max(18, maxSpread * 1.2 + 14));

    const matchBackdrop = (r: number, g: number, b: number) => {
      let bestColorDist = Infinity;
      let bestChromaDist = Infinity;
      let bestStop = primaryStop;

      for (let s = 0; s < backdropStops.length; s++) {
        const stop = backdropStops[s];
        const d = colorDist(r, g, b, stop.r, stop.g, stop.b);
        const cd = chromaDist(r, g, b, stop.r, stop.g, stop.b);
        if (d < bestColorDist) {
          bestColorDist = d;
          bestChromaDist = cd;
          bestStop = stop;
        }
      }

      return { d: bestColorDist, cd: bestChromaDist, stop: bestStop };
    };

    // 3. Edge-connected flood-fill strictly seeded from perimeter pixels matching the backdrop color
    const bgMask = new Uint8Array(total);
    const queue = new Int32Array(total);
    let qHead = 0;
    let qTail = 0;

    const tryEnqueueSeed = (x: number, y: number, strictRatio: number) => {
      const pos = y * width + x;
      if (bgMask[pos]) return;
      const i = pos * 4;
      if (data[i + 3] < 40) {
        bgMask[pos] = 1;
        queue[qTail++] = pos;
        return;
      }
      const match = matchBackdrop(data[i], data[i + 1], data[i + 2]);
      if (match.d <= maxColorDist * strictRatio && match.cd <= maxChromaDist * strictRatio) {
        bgMask[pos] = 1;
        queue[qTail++] = pos;
      }
    };

    for (let x = 0; x < width; x++) {
      tryEnqueueSeed(x, 0, 0.95);
      tryEnqueueSeed(x, height - 1, 0.8);
    }
    for (let y = 1; y < height - 1; y++) {
      const ratio = y <= upperEdgeYLimit ? 0.95 : 0.82;
      tryEnqueueSeed(0, y, ratio);
      tryEnqueueSeed(width - 1, y, ratio);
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
        if (dNeighbor > stepMaxDist) continue;
        const match = matchBackdrop(nr, ng, nb);
        if (match.d <= maxColorDist && match.cd <= maxChromaDist) {
          bgMask[nPos] = 1;
          queue[qTail++] = nPos;
        }
      }
    }

    // 4. For chromatic studio backdrops (e.g. blue/red/green pas foto), clean trapped pockets around head/arms
    if (isChromaticBackdrop) {
      const tightColorDist = maxColorDist * 0.48;
      const tightChromaDist = maxChromaDist * 0.48;
      for (let pos = 0; pos < total; pos++) {
        if (bgMask[pos]) continue;
        const x = pos % width;
        const y = (pos - x) / width;
        const inLowerCenter = y > height * 0.7 && x > width * 0.22 && x < width * 0.78;
        if (inLowerCenter) continue;
        const i = pos * 4;
        if (data[i + 3] < 40) continue;
        const match = matchBackdrop(data[i], data[i + 1], data[i + 2]);
        if (match.d <= tightColorDist && match.cd <= tightChromaDist) {
          bgMask[pos] = 1;
        }
      }
    }

    // Safety guard: never erase almost the entire subject if background detection matched too broadly
    let removedCount = 0;
    for (let pos = 0; pos < total; pos++) {
      if (bgMask[pos]) removedCount++;
    }
    if (removedCount / total > 0.94) {
      return encodeCanvasWithAlpha(canvas, maxDataUrlLength);
    }

    // 5. Apply transparency + gentle 1px edge feathering & backdrop fringe decontamination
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
      const match = matchBackdrop(r, g, b);
      if (match.d < maxColorDist * 1.2 && match.cd < maxChromaDist * 1.3) {
        const factor = Math.max(
          0.32,
          Math.min(1, (match.d - maxColorDist * 0.48) / (maxColorDist * 0.72))
        );
        data[i + 3] = Math.round(data[i + 3] * factor);
        const mix = (1 - factor) * 0.32;
        data[i] = Math.max(0, Math.min(255, Math.round((r - match.stop.r * mix) / (1 - mix))));
        data[i + 1] = Math.max(0, Math.min(255, Math.round((g - match.stop.g * mix) / (1 - mix))));
        data[i + 2] = Math.max(0, Math.min(255, Math.round((b - match.stop.b * mix) / (1 - mix))));
      }
    }

    ctx.putImageData(imageData, 0, 0);
    return encodeCanvasWithAlpha(canvas, maxDataUrlLength);
  } finally {
    if (isFile) URL.revokeObjectURL(srcUrl);
  }
}
