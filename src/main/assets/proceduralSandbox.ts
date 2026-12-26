import { Worker } from 'node:worker_threads'
import type { ProceduralParamDef, ProceduralParamValues } from '@shared/contracts'

export const MAX_SANDBOX_OPS = 2000
export const MAX_SANDBOX_PARTS = 128
export const MAX_SANDBOX_TEXTURES = 16
const SANDBOX_VM_TIMEOUT_MS = 5000
const SANDBOX_WATCHDOG_MS = 6500

export interface RecordedGeomOp {
  id: number
  kind: string
  args: Record<string, unknown>
}

export interface RecordedTextureOp {
  id: number
  kind: string
  opts: Record<string, unknown>
}

export interface RecordedMaterialOp {
  id: number
  opts: Record<string, unknown>
}

export interface RecordedPartOp {
  name: string
  geomId: number
  materialId: number
  transform?: {
    pos?: [number, number, number]
    rot?: [number, number, number]
    scale?: [number, number, number] | number
  }
}

export interface SandboxExecutionResult {
  paramsSchema: ProceduralParamDef[]
  geomOps: RecordedGeomOp[]
  textureOps: RecordedTextureOp[]
  materialOps: RecordedMaterialOp[]
  parts: RecordedPartOp[]
}

const WORKER_SCRIPT = `
const { parentPort, workerData } = require('node:worker_threads');
const vm = require('node:vm');

const { code, paramValues, maxOps, maxParts, maxTextures, vmTimeoutMs } = workerData;

function sanitizeVec3(v, fallback = [0, 0, 0]) {
  if (!Array.isArray(v)) return fallback;
  return [
    Number.isFinite(Number(v[0])) ? Number(v[0]) : fallback[0],
    Number.isFinite(Number(v[1])) ? Number(v[1]) : fallback[1],
    Number.isFinite(Number(v[2])) ? Number(v[2]) : fallback[2]
  ];
}

function sanitizeTransform(t) {
  if (!t || typeof t !== 'object') return undefined;
  const out = {};
  if (Array.isArray(t.pos)) out.pos = sanitizeVec3(t.pos, [0, 0, 0]);
  if (Array.isArray(t.rot)) out.rot = sanitizeVec3(t.rot, [0, 0, 0]);
  if (typeof t.scale === 'number' && Number.isFinite(t.scale)) out.scale = t.scale;
  else if (Array.isArray(t.scale)) out.scale = sanitizeVec3(t.scale, [1, 1, 1]);
  return out;
}

function normalizeClone(val, depth = 0) {
  if (depth > 6) return null;
  if (val === null || val === undefined) return val;
  if (typeof val === 'number') return Number.isFinite(val) ? val : 0;
  if (typeof val === 'string' || typeof val === 'boolean') return val;
  if (Array.isArray(val)) return val.slice(0, 512).map((item) => normalizeClone(item, depth + 1));
  if (typeof val === 'object') {
    const out = {};
    for (const key of Object.keys(val).slice(0, 64)) {
      if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
      out[key] = normalizeClone(val[key], depth + 1);
    }
    return out;
  }
  return null;
}

try {
  const geomOps = [];
  const textureOps = [];
  const materialOps = [];
  const parts = [];
  let nextGeomId = 1;
  let nextTexId = 1;
  let nextMatId = 1;

  function pushGeom(kind, args) {
    if (geomOps.length >= maxOps) {
      throw new Error('Procedural script exceeded maximum geometry operations (' + maxOps + ').');
    }
    const id = nextGeomId++;
    geomOps.push({ id, kind, args: normalizeClone(args) });
    return { __kind: 'geom', id };
  }

  function geomIdOf(handle) {
    if (!handle || typeof handle !== 'object' || handle.__kind !== 'geom') {
      throw new Error('Expected a geometry handle from ctx.* shape builders.');
    }
    return handle.id;
  }

  function makePrng(seed = 1) {
    let s = (Math.floor(Number(seed) || 1) >>> 0) || 1;
    return function() {
      s = (s + 0x6d2b79f5) >>> 0;
      let t = Math.imul(s ^ (s >>> 15), 1 | s);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  const ctx = Object.freeze({
    box: (w = 1, h = 1, d = 1, opts) => pushGeom('box', { w, h, d, ...(opts || {}) }),
    roundedBox: (w = 1, h = 1, d = 1, radius = 0.08, segs = 2) =>
      pushGeom('roundedBox', { w, h, d, radius, segs }),
    cylinder: (rTop = 0.5, rBot = 0.5, h = 1, segs = 16) =>
      pushGeom('cylinder', { rTop, rBot, h, segs }),
    cone: (r = 0.5, h = 1, segs = 16) =>
      pushGeom('cylinder', { rTop: 0, rBot: r, h, segs }),
    sphere: (r = 0.5, wSegs = 16, hSegs = 10) =>
      pushGeom('sphere', { r, wSegs, hSegs }),
    capsule: (r = 0.35, len = 0.8, segs = 14) =>
      pushGeom('capsule', { r, len, segs }),
    torus: (majorR = 0.5, tubeR = 0.12, radialSegs = 10, tubularSegs = 20) =>
      pushGeom('torus', { majorR, tubeR, radialSegs, tubularSegs }),
    prism: (r = 0.5, h = 1, sides = 6) =>
      pushGeom('cylinder', { rTop: r, rBot: r, h, segs: sides }),
    wedge: (w = 1, h = 1, d = 1) => pushGeom('wedge', { w, h, d }),
    lathe: (points2D, segs = 16) => pushGeom('lathe', { points2D, segs }),
    extrude: (points2D, opts = {}) => pushGeom('extrude', { points2D, opts }),
    tube: (path3D, r = 0.1, tubularSegs = 16, radialSegs = 8, closed = false) =>
      pushGeom('tube', { path3D, r, tubularSegs, radialSegs, closed }),
    loft: (rings3D, closedCaps = true) => pushGeom('loft', { rings3D, closedCaps }),
    transform: (g, t) => pushGeom('transform', { geomId: geomIdOf(g), transform: sanitizeTransform(t) || {} }),
    displace: (g, opts = {}) => pushGeom('displace', { geomId: geomIdOf(g), opts }),
    taper: (g, opts = {}) => pushGeom('taper', { geomId: geomIdOf(g), opts }),
    twist: (g, opts = {}) => pushGeom('twist', { geomId: geomIdOf(g), opts }),
    bend: (g, opts = {}) => pushGeom('bend', { geomId: geomIdOf(g), opts }),
    mirror: (g, axis = 'x') => pushGeom('mirror', { geomId: geomIdOf(g), axis }),
    radialArray: (g, opts = {}) => pushGeom('radialArray', { geomId: geomIdOf(g), opts }),
    linearArray: (g, opts = {}) => pushGeom('linearArray', { geomId: geomIdOf(g), opts }),
    merge: (geoms) => {
      if (!Array.isArray(geoms) || geoms.length === 0) {
        throw new Error('ctx.merge expects a non-empty array of geometries.');
      }
      return pushGeom('merge', { geomIds: geoms.map(geomIdOf) });
    },
    texture: (kind = 'woodPlanks', opts = {}) => {
      if (textureOps.length >= maxTextures) {
        throw new Error('Procedural script exceeded maximum textures (' + maxTextures + ').');
      }
      const id = nextTexId++;
      textureOps.push({ id, kind: String(kind), opts: normalizeClone(opts) });
      return { __kind: 'tex', id };
    },
    material: (opts = {}) => {
      const id = nextMatId++;
      const clean = normalizeClone(opts) || {};
      if (opts && opts.texture && opts.texture.__kind === 'tex') {
        clean.textureId = opts.texture.id;
        delete clean.texture;
      }
      materialOps.push({ id, opts: clean });
      return { __kind: 'mat', id };
    },
    part: (name, g, mat, t) => {
      if (parts.length >= maxParts) {
        throw new Error('Procedural script exceeded maximum part count (' + maxParts + ').');
      }
      const matId = mat && mat.__kind === 'mat' ? mat.id : 0;
      parts.push({
        name: String(name || ('Part_' + (parts.length + 1))).slice(0, 64),
        geomId: geomIdOf(g),
        materialId: matId,
        transform: sanitizeTransform(t)
      });
    },
    rand: makePrng
  });

  const sandbox = {
    Math,
    Object,
    Array,
    Number,
    String,
    Boolean,
    JSON,
    Infinity,
    NaN,
    isFinite,
    isNaN,
    parseFloat,
    parseInt,
    __exports: {}
  };
  const context = vm.createContext(sandbox, {
    codeGeneration: { strings: false, wasm: false }
  });

  const wrapped = '"use strict";\\n' +
    String(code) + '\\n' +
    'if (typeof params !== "undefined") __exports.params = params;\\n' +
    'if (typeof build === "function") __exports.build = build;\\n';

  const script = new vm.Script(wrapped, { filename: 'generator.js' });
  script.runInContext(context, { timeout: vmTimeoutMs });

  if (typeof sandbox.__exports.build !== 'function') {
    throw new Error('generator.js must define function build(ctx, p) { ... }');
  }

  const rawParams = Array.isArray(sandbox.__exports.params)
    ? normalizeClone(sandbox.__exports.params)
    : [];
  const paramsSchema = [];
  const resolvedValues = {};

  for (const raw of rawParams.slice(0, 24)) {
    if (!raw || typeof raw !== 'object' || typeof raw.key !== 'string') continue;
    const key = raw.key.trim().slice(0, 40);
    if (!key) continue;
    const label = typeof raw.label === 'string' ? raw.label.slice(0, 48) : key;
    if (raw.type === 'number') {
      const min = Number.isFinite(Number(raw.min)) ? Number(raw.min) : 0;
      const max = Number.isFinite(Number(raw.max)) ? Number(raw.max) : Math.max(min + 1, 10);
      const step = Number.isFinite(Number(raw.step)) && Number(raw.step) > 0 ? Number(raw.step) : 0.1;
      const def = Number.isFinite(Number(raw.default)) ? Number(raw.default) : min;
      paramsSchema.push({ key, label, type: 'number', default: def, min, max, step });
      const override = paramValues && paramValues[key];
      resolvedValues[key] =
        typeof override === 'number' && Number.isFinite(override)
          ? Math.max(min, Math.min(max, override))
          : def;
    } else if (raw.type === 'color') {
      const def = typeof raw.default === 'string' ? raw.default : '#cccccc';
      paramsSchema.push({ key, label, type: 'color', default: def });
      const override = paramValues && paramValues[key];
      resolvedValues[key] = typeof override === 'string' ? override : def;
    } else if (raw.type === 'boolean') {
      const def = Boolean(raw.default);
      paramsSchema.push({ key, label, type: 'boolean', default: def });
      const override = paramValues && paramValues[key];
      resolvedValues[key] = typeof override === 'boolean' ? override : def;
    } else if (raw.type === 'select' && Array.isArray(raw.options)) {
      const options = raw.options
        .filter((o) => o && typeof o.value === 'string')
        .map((o) => ({ label: String(o.label || o.value), value: String(o.value) }))
        .slice(0, 16);
      if (options.length === 0) continue;
      const def = typeof raw.default === 'string' ? raw.default : options[0].value;
      paramsSchema.push({ key, label, type: 'select', default: def, options });
      const override = paramValues && paramValues[key];
      resolvedValues[key] =
        typeof override === 'string' && options.some((o) => o.value === override)
          ? override
          : def;
    }
  }

  sandbox.__ctx = ctx;
  sandbox.__p = resolvedValues;
  vm.runInContext('__exports.build(__ctx, __p)', context, { timeout: vmTimeoutMs });

  if (parts.length === 0) {
    throw new Error('build(ctx, p) finished without creating any parts via ctx.part(...).');
  }

  parentPort.postMessage({
    ok: true,
    result: { paramsSchema, geomOps, textureOps, materialOps, parts }
  });
} catch (error) {
  parentPort.postMessage({
    ok: false,
    error: error && error.message ? String(error.message) : String(error)
  });
}
`

export function runProceduralSandbox(
  code: string,
  paramValues: ProceduralParamValues = {},
  timeoutMs = SANDBOX_WATCHDOG_MS
): Promise<SandboxExecutionResult> {
  return new Promise((resolve, reject) => {
    let settled = false
    const worker = new Worker(WORKER_SCRIPT, {
      eval: true,
      workerData: {
        code,
        paramValues,
        maxOps: MAX_SANDBOX_OPS,
        maxParts: MAX_SANDBOX_PARTS,
        maxTextures: MAX_SANDBOX_TEXTURES,
        vmTimeoutMs: Math.min(SANDBOX_VM_TIMEOUT_MS, timeoutMs)
      },
      resourceLimits: {
        maxOldGenerationSizeMb: 128,
        maxYoungGenerationSizeMb: 32
      }
    })

    const finish = (cb: () => void): void => {
      if (settled) return
      settled = true
      clearTimeout(watchdog)
      void worker.terminate().catch(() => undefined)
      cb()
    }

    const watchdog = setTimeout(() => {
      finish(() => {
        reject(new Error(`Procedural generator timed out after ${timeoutMs}ms.`))
      })
    }, timeoutMs)

    worker.once(
      'message',
      (msg: { ok: boolean; result?: SandboxExecutionResult; error?: string }) => {
        finish(() => {
          if (msg.ok && msg.result) {
            resolve(msg.result)
          } else {
            reject(new Error(msg.error || 'Procedural script failed.'))
          }
        })
      }
    )

    worker.once('error', (error: unknown) => {
      finish(() => {
        reject(new Error(error instanceof Error ? error.message : 'Procedural worker crashed.'))
      })
    })

    worker.once('exit', (exitCode) => {
      if (!settled) {
        finish(() => {
          reject(new Error(`Procedural worker exited unexpectedly (${exitCode}).`))
        })
      }
    })
  })
}
