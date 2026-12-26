import type { AssetStylePreset, AssetTemplateSummary, RobloxAssetProfile } from '@shared/contracts'

export interface ProceduralTemplateDef extends AssetTemplateSummary {
  code: string
}

export const PROCEDURAL_TEMPLATES: ProceduralTemplateDef[] = [
  {
    id: 'wooden-crate',
    name: 'Wooden Crate',
    description: 'Reinforced stylized shipping crate with recessed planks and corner framing.',
    profile: 'prop',
    style: 'pbr-stylized',
    code: `const params = [
  { key: 'size', label: 'Size (studs)', type: 'number', default: 3, min: 1.5, max: 6, step: 0.25 },
  { key: 'frameThickness', label: 'Frame Width', type: 'number', default: 0.35, min: 0.18, max: 0.65, step: 0.05 },
  { key: 'woodColor', label: 'Wood Color', type: 'color', default: '#a87442' },
  { key: 'trimColor', label: 'Trim Color', type: 'color', default: '#6e4728' },
  { key: 'diagonalBrace', label: 'Diagonal Brace', type: 'boolean', default: true }
];

function build(ctx, p) {
  const s = p.size;
  const f = p.frameThickness;
  const plankTex = ctx.texture('woodPlanks', { color: p.woodColor, scale: 4, roughness: 0.78 });
  const trimTex = ctx.texture('woodPlanks', { color: p.trimColor, scale: 6, roughness: 0.68 });
  const woodMat = ctx.material({ texture: plankTex });
  const trimMat = ctx.material({ texture: trimTex });
  const ironMat = ctx.material({ color: '#454a52', roughness: 0.45, metalness: 0.85 });

  const inner = s - f * 0.9;
  ctx.part('CrateBody', ctx.box(inner, inner, inner), woodMat, { pos: [0, s * 0.5, 0] });

  const frames = [];
  const off = (s - f) * 0.5;
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      frames.push(ctx.transform(ctx.box(f, s, f), { pos: [sx * off, s * 0.5, sz * off] }));
    }
  }
  for (const sy of [-1, 1]) {
    for (const sz of [-1, 1]) {
      frames.push(ctx.transform(ctx.box(s, f, f), { pos: [0, s * 0.5 + sy * off, sz * off] }));
      frames.push(ctx.transform(ctx.box(f, f, s), { pos: [sz * off, s * 0.5 + sy * off, 0] }));
    }
  }
  ctx.part('CrateFrame', ctx.merge(frames), trimMat);

  if (p.diagonalBrace) {
    const braceLen = s * 1.08;
    const brace = ctx.box(braceLen, f * 0.65, f * 0.35);
    const braces = [
      ctx.transform(brace, { pos: [0, s * 0.5, s * 0.46], rot: [0, 0, 45] }),
      ctx.transform(brace, { pos: [0, s * 0.5, -s * 0.46], rot: [0, 0, -45] }),
      ctx.transform(brace, { pos: [s * 0.46, s * 0.5, 0], rot: [0, 90, 45] }),
      ctx.transform(brace, { pos: [-s * 0.46, s * 0.5, 0], rot: [0, 90, -45] })
    ];
    ctx.part('Braces', ctx.merge(braces), trimMat);
  }

  const studs = [];
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      studs.push(ctx.transform(ctx.box(f * 0.38, f * 0.38, 0.08), { pos: [sx * off, s - f * 0.5, sz * (s * 0.5 + 0.01)] }));
      studs.push(ctx.transform(ctx.box(f * 0.38, f * 0.38, 0.08), { pos: [sx * off, f * 0.5, sz * (s * 0.5 + 0.01)] }));
    }
  }
  ctx.part('CornerRivets', ctx.merge(studs), ironMat);
}`
  },
  {
    id: 'treasure-chest',
    name: 'Treasure Chest',
    description: 'Classic arched-lid Roblox treasure chest with gold bands and front clasp.',
    profile: 'prop',
    style: 'pbr-stylized',
    code: `const params = [
  { key: 'width', label: 'Width (studs)', type: 'number', default: 4.2, min: 2.5, max: 7, step: 0.2 },
  { key: 'height', label: 'Base Height', type: 'number', default: 2.1, min: 1.2, max: 4, step: 0.1 },
  { key: 'depth', label: 'Depth (studs)', type: 'number', default: 2.7, min: 1.6, max: 5, step: 0.1 },
  { key: 'woodColor', label: 'Wood Color', type: 'color', default: '#7d4a26' },
  { key: 'metalColor', label: 'Band Color', type: 'color', default: '#d9a441' }
];

function build(ctx, p) {
  const w = p.width, h = p.height, d = p.depth;
  const woodTex = ctx.texture('woodPlanks', { color: p.woodColor, scale: 5, roughness: 0.72 });
  const metalTex = ctx.texture('brushedMetal', { color: p.metalColor, roughness: 0.28, metalness: 0.9 });
  const woodMat = ctx.material({ texture: woodTex });
  const goldMat = ctx.material({ texture: metalTex });
  const darkMat = ctx.material({ color: '#3b2414', roughness: 0.85, metalness: 0.1 });

  ctx.part('ChestBase', ctx.roundedBox(w, h, d, 0.1, 2), woodMat, { pos: [0, h * 0.5, 0] });

  const lidRadius = d * 0.5;
  const lid = ctx.transform(ctx.cylinder(lidRadius, lidRadius, w, 16), {
    pos: [0, h, 0],
    rot: [0, 0, 90]
  });
  ctx.part('ChestLid', lid, woodMat);

  const bands = [];
  for (const bx of [-w * 0.38, 0, w * 0.38]) {
    bands.push(ctx.transform(ctx.box(0.28, h + 0.08, d + 0.14), { pos: [bx, h * 0.5, 0] }));
    bands.push(ctx.transform(ctx.cylinder(lidRadius + 0.08, lidRadius + 0.08, 0.28, 16), {
      pos: [bx, h, 0],
      rot: [0, 0, 90]
    }));
  }
  ctx.part('GoldBands', ctx.merge(bands), goldMat);

  ctx.part('LockPlate', ctx.roundedBox(0.75, 0.9, 0.24, 0.05, 1), goldMat, {
    pos: [0, h * 0.88, d * 0.5 + 0.1]
  });
  ctx.part('Keyhole', ctx.box(0.18, 0.34, 0.12), darkMat, {
    pos: [0, h * 0.86, d * 0.5 + 0.2]
  });
}`
  },
  {
    id: 'stylized-pine-tree',
    name: 'Stylized Pine Tree',
    description: 'Layered low-poly pine tree great for forest environments and mobile performance.',
    profile: 'prop',
    style: 'low-poly',
    code: `const params = [
  { key: 'height', label: 'Height (studs)', type: 'number', default: 12, min: 6, max: 22, step: 0.5 },
  { key: 'tiers', label: 'Foliage Tiers', type: 'number', default: 4, min: 2, max: 6, step: 1 },
  { key: 'leafColor', label: 'Leaf Color', type: 'color', default: '#3e8c54' },
  { key: 'trunkColor', label: 'Trunk Color', type: 'color', default: '#6e472b' }
];

function build(ctx, p) {
  const h = p.height;
  const trunkH = h * 0.28;
  const trunkR = h * 0.06;
  const barkMat = ctx.material({ texture: ctx.texture('woodPlanks', { color: p.trunkColor, scale: 6, roughness: 0.92 }) });
  const leafMat = ctx.material({ color: p.leafColor, roughness: 0.82, metalness: 0.02 });

  ctx.part('Trunk', ctx.cylinder(trunkR * 0.72, trunkR * 1.15, trunkH, 7), barkMat, {
    pos: [0, trunkH * 0.5, 0]
  });

  const tiers = Math.round(p.tiers);
  const foliage = [];
  const startY = trunkH * 0.85;
  const foliageH = h - startY;
  for (let i = 0; i < tiers; i++) {
    const t = i / tiers;
    const tierR = h * (0.28 - t * 0.14);
    const tierH = (foliageH / tiers) * 1.48;
    const y = startY + t * (foliageH * 0.78) + tierH * 0.45;
    const cone = ctx.cone(tierR, tierH, 8);
    foliage.push(ctx.transform(cone, { pos: [0, y, 0], rot: [0, i * 22.5, 0] }));
  }
  ctx.part('Foliage', ctx.merge(foliage), leafMat);
}`
  },
  {
    id: 'fantasy-sword',
    name: 'Fantasy Sword',
    description: 'Roblox Tool-ready broadsword with beveled blade silhouette, crossguard, and pommel.',
    profile: 'tool',
    style: 'pbr-stylized',
    code: `const params = [
  { key: 'length', label: 'Blade Length', type: 'number', default: 4.0, min: 2.2, max: 6.5, step: 0.2 },
  { key: 'bladeColor', label: 'Blade Color', type: 'color', default: '#c8d2dc' },
  { key: 'guardColor', label: 'Guard Color', type: 'color', default: '#d6a244' },
  { key: 'gripColor', label: 'Grip Color', type: 'color', default: '#4a2f22' }
];

function build(ctx, p) {
  const L = p.length;
  const steelMat = ctx.material({ texture: ctx.texture('brushedMetal', { color: p.bladeColor, roughness: 0.22, metalness: 0.92 }) });
  const goldMat = ctx.material({ texture: ctx.texture('brushedMetal', { color: p.guardColor, roughness: 0.3, metalness: 0.88 }) });
  const gripMat = ctx.material({ texture: ctx.texture('fabric', { color: p.gripColor, roughness: 0.85, scale: 6 }) });

  const pommel = ctx.sphere(0.24, 10, 8);
  ctx.part('Pommel', pommel, goldMat, { pos: [0, 0.24, 0] });
  ctx.part('Grip', ctx.cylinder(0.14, 0.16, 1.15, 10), gripMat, { pos: [0, 0.92, 0] });
  ctx.part('Crossguard', ctx.roundedBox(1.55, 0.26, 0.34, 0.06, 2), goldMat, { pos: [0, 1.56, 0] });

  const bladeProfile = [
    [-0.28, 0],
    [0.28, 0],
    [0.22, L * 0.78],
    [0, L],
    [-0.22, L * 0.78]
  ];
  const blade = ctx.extrude(bladeProfile, { depth: 0.12 });
  ctx.part('Blade', blade, steelMat, { pos: [0, 1.66, 0] });
}`
  },
  {
    id: 'street-lamp',
    name: 'Street Lamp',
    description: 'Victorian park lamp post with lathe pedestal, arm, glass lantern, and warm emitter.',
    profile: 'prop',
    style: 'pbr-stylized',
    code: `const params = [
  { key: 'height', label: 'Height (studs)', type: 'number', default: 10.5, min: 6, max: 16, step: 0.5 },
  { key: 'ironColor', label: 'Iron Color', type: 'color', default: '#2c3138' },
  { key: 'glowColor', label: 'Lantern Glow', type: 'color', default: '#ffd98a' }
];

function build(ctx, p) {
  const h = p.height;
  const ironMat = ctx.material({ color: p.ironColor, roughness: 0.42, metalness: 0.85 });
  const glowMat = ctx.material({ color: p.glowColor, emissive: p.glowColor, roughness: 0.2, metalness: 0.05 });

  const baseProfile = [
    [0.85, 0],
    [0.8, 0.35],
    [0.55, 0.7],
    [0.62, 0.9],
    [0.34, 1.4],
    [0.22, h * 0.8],
    [0.32, h * 0.82],
    [0.18, h * 0.85]
  ];
  ctx.part('LampPost', ctx.lathe(baseProfile, 12), ironMat);

  const lanternY = h * 0.91;
  ctx.part('LanternCore', ctx.cylinder(0.55, 0.4, 1.15, 6), glowMat, { pos: [0, lanternY, 0] });
  ctx.part('LanternCap', ctx.cone(0.82, 0.72, 6), ironMat, { pos: [0, lanternY + 0.88, 0] });
  ctx.part('Finial', ctx.sphere(0.16, 8, 6), ironMat, { pos: [0, lanternY + 1.32, 0] });
}`
  },
  {
    id: 'stylized-rock',
    name: 'Stylized Boulder',
    description: 'Low-poly displaced rock formation with stone shading and flat low-poly silhouette.',
    profile: 'prop',
    style: 'low-poly',
    code: `const params = [
  { key: 'radius', label: 'Radius (studs)', type: 'number', default: 2.2, min: 0.8, max: 6, step: 0.2 },
  { key: 'rough', label: 'Jaggedness', type: 'number', default: 0.48, min: 0.1, max: 0.9, step: 0.04 },
  { key: 'seed', label: 'Seed', type: 'number', default: 17, min: 1, max: 999, step: 1 },
  { key: 'color', label: 'Rock Color', type: 'color', default: '#7a8088' }
];

function build(ctx, p) {
  const mat = ctx.material({ color: p.color, roughness: 0.92, metalness: 0.02 });
  const base = ctx.sphere(p.radius, 12, 8);
  const jagged = ctx.displace(base, { scale: 0.95, amplitude: p.radius * p.rough * 0.45, seed: p.seed });
  const squashed = ctx.transform(jagged, { scale: [1.18, 0.82, 1.0], pos: [0, p.radius * 0.65, 0] });
  ctx.part('Boulder', squashed, mat);
}`
  }
]

export function listAssetTemplates(): AssetTemplateSummary[] {
  return PROCEDURAL_TEMPLATES.map(({ id, name, description, profile, style }) => ({
    id,
    name,
    description,
    profile: profile as RobloxAssetProfile,
    style: style as AssetStylePreset
  }))
}

export function findAssetTemplate(id: string): ProceduralTemplateDef | null {
  return PROCEDURAL_TEMPLATES.find((t) => t.id === id) ?? null
}
