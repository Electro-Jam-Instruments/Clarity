/**
 * THE KOKORO MODEL AND VOICES, PINNED AND CHECKED.
 *
 * Part of the Kokoro voice add-on: only kokoro.worker.js imports this.
 *
 * The model and its voice files come from Hugging Face. They used to follow the
 * repository's `main` branch, so a change there would have reached every user
 * unannounced. Now every file is read at one fixed commit, and each one is
 * checked against the SHA-256 recorded here before it is used or cached: a file
 * that does not match is refused, and the voice says it could not load.
 *
 * To move to a newer model: take the commit from
 *   https://huggingface.co/api/models/onnx-community/Kokoro-82M-v1.0-ONNX/revision/main
 * and the files' SHA-256 values (the LFS oid, or sha256sum of the small files)
 * from .../tree/<commit>/onnx and .../tree/<commit>/voices, and change both here.
 */

export const KOKORO_MODEL = 'onnx-community/Kokoro-82M-v1.0-ONNX'
export const KOKORO_REVISION = '1939ad2a8e416c0acfeecc08a694d14ef25f2231'

// Path in the repository -> SHA-256. Only the files Clarity uses: the model at
// q8 (WASM) and fp32 (WebGPU), its tokenizer, and the voices it offers.
export const KOKORO_FILES = {
  'config.json': 'df34b4f930b23447cd4dc410fabfb42eb3f24e803e6c3f97d618fb359380a36f',
  'tokenizer.json': '77a02c8e164413299b4b4c403b14f8e0e1c1b727db4d46a09d6327b861060a34',
  'tokenizer_config.json': 'be1cb066d6ef6b074b3f15e6a6dd21ac88ff3cdaedf325f0aaed686c70f75d20',
  'onnx/model_quantized.onnx': 'fbae9257e1e05ffc727e951ef9b9c98418e6d79f1c9b6b13bd59f5c9028a1478',
  'onnx/model.onnx': '8fbea51ea711f2af382e88c833d9e288c6dc82ce5e98421ea61c058ce21a34cb',
  'voices/af_heart.bin': 'd583ccff3cdca2f7fae535cb998ac07e9fcb90f09737b9a41fa2734ec44a8f0b',
  'voices/af_bella.bin': 'f69d836209b78eb8c66e75e3cda491e26ea838a3674257e9d4e5703cbaf55c8b',
  'voices/af_nicole.bin': 'cd2191ab31b914ed7b318416b0e4440fdf392ddad9106a060819aa600a64f59a',
  'voices/af_sarah.bin': '4409fbc125afabacc615d94db5398d847006a737b0247d6892b7a9a0007a2f0a',
  'voices/af_sky.bin': '4435255c9744f3f31659e0d714ab7689bf65d9e77ec1cce060f083912614f0b9',
  'voices/am_adam.bin': '162b035ed91cfc48b6046982184c645f72edcdd1b82843347f605d7bf7b15716',
  'voices/am_michael.bin': '1d1f21dd8da39c30705cd4c75d039d265e9bc4a2a93ed09bc9e1b1225eb95ba1',
  'voices/bf_emma.bin': '669fe0647f9dd04fcab92f1439a40eeb4c8b4ab1f82e4996fe3d918ce4a63b73',
  'voices/bf_isabella.bin': '3754352c4aaa46d17f27654ab7518d65b62ad6163a0f55a5f4330c2da2c4e94f',
  'voices/bm_george.bin': 'c4b235a4c1f2cd3b939fed08b899ce9385638b763f7b73a59616c4fc9bd6c9bc',
  'voices/bm_lewis.bin': 'b8f671cef828c30e66fdf0b0756a76bba58f6bb3398cbbf27058642acbcedb97'
}

const PREFIX = `https://huggingface.co/${KOKORO_MODEL}/resolve/`

/**
 * Where a request for one of the model's files really goes, and what it must
 * hash to: any revision (kokoro-js asks for the voices at `main`) is read at the
 * pinned one. A file of the model's repository that is not pinned is answered as
 * missing (`missing: true`), never fetched. Anything else is left alone. Pure.
 * @param {string} url
 * @returns {{ url: string, sha256: string|null, missing?: boolean }}
 */
export function pinnedRequest(url) {
  if (typeof url !== 'string' || !url.startsWith(PREFIX)) return { url, sha256: null }
  const rest = url.slice(PREFIX.length)
  const file = rest.slice(rest.indexOf('/') + 1).split('?')[0]
  const sha256 = KOKORO_FILES[file]
  if (!sha256) return { url, sha256: null, missing: true }
  return { url: `${PREFIX}${KOKORO_REVISION}/${file}`, sha256 }
}

// SHA-256 in plain JavaScript. crypto.subtle exists only on secure pages, and a
// server reached at http://<LAN address> is not one; this works everywhere.
const K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
])

/**
 * @param {ArrayBuffer|Uint8Array} data
 * @returns {string} lowercase hex
 */
export function sha256Hex(data) {
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data)
  const n = bytes.length
  const blocks = Math.ceil((n + 9) / 64)
  const tail = new Uint8Array(128)
  const tailStart = (blocks - (n % 64 + 9 > 64 ? 2 : 1)) * 64
  tail.set(bytes.subarray(tailStart))
  tail[n - tailStart] = 0x80
  const bits = n * 8
  const end = (blocks * 64) - tailStart
  const tv = new DataView(tail.buffer)
  tv.setUint32(end - 8, Math.floor(bits / 0x100000000))
  tv.setUint32(end - 4, bits >>> 0)
  const h = new Uint32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19])
  const w = new Uint32Array(64)
  const main = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  for (let b = 0; b < blocks; b++) {
    const off = b * 64
    const fromTail = off >= tailStart
    for (let i = 0; i < 16; i++) w[i] = fromTail ? tv.getUint32(off - tailStart + i * 4) : main.getUint32(off + i * 4)
    for (let i = 16; i < 64; i++) {
      const a = w[i - 15], c = w[i - 2]
      const s0 = ((a >>> 7) | (a << 25)) ^ ((a >>> 18) | (a << 14)) ^ (a >>> 3)
      const s1 = ((c >>> 17) | (c << 15)) ^ ((c >>> 19) | (c << 13)) ^ (c >>> 10)
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) | 0
    }
    let A = h[0], B = h[1], C = h[2], D = h[3], E = h[4], F = h[5], G = h[6], H = h[7]
    for (let i = 0; i < 64; i++) {
      const S1 = ((E >>> 6) | (E << 26)) ^ ((E >>> 11) | (E << 21)) ^ ((E >>> 25) | (E << 7))
      const t1 = (H + S1 + ((E & F) ^ (~E & G)) + K[i] + w[i]) | 0
      const S0 = ((A >>> 2) | (A << 30)) ^ ((A >>> 13) | (A << 19)) ^ ((A >>> 22) | (A << 10))
      const t2 = (S0 + ((A & B) ^ (A & C) ^ (B & C))) | 0
      H = G; G = F; F = E; E = (D + t1) | 0; D = C; C = B; B = A; A = (t1 + t2) | 0
    }
    h[0] += A; h[1] += B; h[2] += C; h[3] += D; h[4] += E; h[5] += F; h[6] += G; h[7] += H
  }
  return Array.from(h, (x) => x.toString(16).padStart(8, '0')).join('')
}

/**
 * fetch, with the model's files read at the pinned commit and refused unless
 * they match their SHA-256. Installed over the worker's own fetch, so
 * transformers.js (the model) and kokoro-js (the voices) both go through it.
 * @param {typeof fetch} realFetch
 * @returns {typeof fetch}
 */
export function makePinnedFetch(realFetch) {
  return async function pinnedFetch(input, init) {
    const asked = typeof input === 'string' ? input : input?.url
    const { url, sha256, missing } = pinnedRequest(asked)
    if (missing) return new Response(null, { status: 404, statusText: 'Not one of the pinned files' })
    if (!sha256) return realFetch(input, init)
    const res = await realFetch(url, init)
    if (!res.ok) return res
    const body = await res.arrayBuffer()
    const got = sha256Hex(body)
    if (got !== sha256) throw new Error(`Kokoro's ${url.split('/').slice(-2).join('/')} is not the pinned file (its SHA-256 differs), so it was not used`)
    return new Response(body, { status: res.status, statusText: res.statusText, headers: res.headers })
  }
}
