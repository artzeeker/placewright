export interface PlaybookChapterDef {
  id: string
  title: string
  category: string
  summary: string
  tags: string[]
  content: string
}

export const PLAYBOOK_CHAPTERS: readonly PlaybookChapterDef[] = [
  {
    id: 'datastore-saves',
    title: 'DataStore Saves & Session Locking',
    category: 'Persistence',
    summary: 'Safe pcall/retry wrappers, UpdateAsync merging, schema versioning, and BindToClose.',
    tags: [
      'datastore',
      'save',
      'saving',
      'load',
      'profile',
      'profilestore',
      'persistence',
      'inventory',
      'currency',
      'progress',
      'bindtoclose'
    ],
    content: `### DataStore Saves & Session Locking
- Wrap every DataStore read/write in \`pcall\` with bounded exponential backoff retries (e.g., 3–5 attempts).
- Prefer \`UpdateAsync\` over \`SetAsync\` for player profiles so concurrent writes merge instead of silently overwriting progress.
- Track a \`schemaVersion\` integer in every player profile and run explicit migration functions when loading older versions.
- Implement session locking (or use a proven session-locked store) with a stale-lock timeout to prevent item duplication across servers.
- Save on \`PlayerRemoving\`, on a gentle autosave interval (60–120s with jitter), and flush all online players in \`game:BindToClose\`.
- Never write on every coin pickup or stat change; mutate in-memory state on the server and mark dirty for batched saves.
- Guard Studio testing cleanly if API Services are disabled so playtests degrade with a clear warning instead of crashing.`
  },
  {
    id: 'remote-security',
    title: 'RemoteEvent & Server Authority',
    category: 'Security',
    summary: 'Validate all client arguments, enforce server authority, rate-limit remotes, and avoid exploits.',
    tags: [
      'remote',
      'remoteevent',
      'remotefunction',
      'security',
      'exploit',
      'anticheat',
      'shop',
      'buy',
      'purchase',
      'damage',
      'hit',
      'validation',
      'server'
    ],
    content: `### RemoteEvent & Server Authority
- Treat every client-supplied argument as untrusted input. Validate \`typeof\`, finite numbers (\`value == value and math.abs(value) < math.huge\`), integers, string length limits, and enum allowlists.
- Keep currency, inventory ownership, damage calculation, rewards, cooldowns, and prices strictly server-authoritative. Clients request *intent* (e.g., item ID), never outcome (price or new balance).
- Add per-player per-remote rate limiting (token bucket or timestamp cooldown) to block spam/DoS calls.
- Avoid \`RemoteFunction:InvokeClient\` from the server — a stalled or exploiting client can hang the calling server thread indefinitely.
- Double-check distance/line-of-sight and equipped tool ownership on the server for world interactions, pickups, and combat hits.
- Never load dynamic external code via numeric \`require(assetId)\`, \`loadstring\`, or \`getfenv\`/\`setfenv\`.`
  },
  {
    id: 'phone-first-ui',
    title: 'Phone-First UI & Responsive Layout',
    category: 'UI / UX',
    summary: 'Scale-first sizing, constraints, safe areas, thumb zones, and mobile touch targets.',
    tags: [
      'ui',
      'gui',
      'hud',
      'menu',
      'modal',
      'screen',
      'mobile',
      'phone',
      'touch',
      'button',
      'layout',
      'responsive',
      'screengui',
      'shop'
    ],
    content: `### Phone-First UI & Responsive Layout
- Design for small phone viewports first (e.g., 812×375 landscape) before scaling up to desktop.
- Prefer \`UDim2.fromScale\` combined with \`UIAspectRatioConstraint\`, \`UISizeConstraint\`, \`UIListLayout\`, and \`UIPadding\` instead of rigid pixel offsets on root HUD containers.
- Respect device notches, top bars, and Roblox's built-in thumbstick/jump buttons; place primary action buttons inside comfortable thumb zones.
- Keep touch targets at least 44×44 logical pixels with readable text (\`TextScaled\` paired with \`UITextSizeConstraint\` min/max sizes).
- Use clear \`ScreenGui.ResetOnSpawn = false\` for persistent HUD/menus, and guard overlapping modals with a single UI state controller.
- Ensure every interactive element provides instant visual feedback on hover/press (and supports gamepad/keyboard navigation where practical).`
  },
  {
    id: 'core-loops-retention',
    title: 'Core Loops, First Minute & Retention',
    category: 'Game Design',
    summary: 'Fast playable onboarding, clear short/mid/long progression goals, and daily return hooks.',
    tags: [
      'loop',
      'onboarding',
      'tutorial',
      'retention',
      'daily',
      'reward',
      'quest',
      'streak',
      'rebirth',
      'progression',
      'simulator',
      'obby',
      'tycoon',
      'design'
    ],
    content: `### Core Loops, First Minute & Retention
- Put the player into the core action within 10–15 seconds of spawning. Replace walls of text with world cues (beams, highlights, concise objective pills).
- Structure three interlocking goal horizons: immediate action (5–30s), session upgrade/unlock (3–10m), and long-term prestige/collection (multi-session).
- Celebrate early milestones generously so new players feel momentum before introducing steeper progression curves.
- Add clean return hooks (daily login streak, timed spin wheel, rotating quests) backed by server UTC timestamps so client clock changes cannot exploit rewards.
- Keep lobbies uncluttered: clear sightlines from spawn directly to the play zone, shop, and next goal.`
  },
  {
    id: 'combat-game-feel',
    title: 'Combat, Hit-Stop & Game Feel',
    category: 'Gameplay',
    summary: 'Responsive attack phases, hit-stop, knockback, cooldowns, and fair server hit validation.',
    tags: [
      'combat',
      'fight',
      'sword',
      'weapon',
      'melee',
      'ability',
      'skill',
      'hit',
      'knockback',
      'hitstop',
      'cooldown',
      'damage',
      'enemy',
      'boss',
      'animation'
    ],
    content: `### Combat, Hit-Stop & Game Feel
- Split attacks into clear anticipation, active, and recovery windows so hits feel readable and dodgeable.
- Trigger client feedback (swing animation, trail, sound) immediately for responsiveness, while validating hit range, timing, cooldown, and damage strictly on the server.
- Add brief hit-stop (40–80ms animation pause or speed dip), micro screen shake, knockback impulse, and floating damage/impact pops to make hits feel weighty.
- Use \`OverlapParams\` / spatial queries (\`workspace:GetPartBoundsInBox\` / \`GetPartBoundsInRadius\`) instead of unreliable \`Touched\` events for melee hitboxes.
- Deduplicate targets hit per swing using a per-attack hit set so one frame doesn't multi-hit unintentionally.
- Clear debounce states and active hitbox tasks cleanly if the character dies or unequips mid-swing.`
  },
  {
    id: 'monetization-economy',
    title: 'Monetization & Economy Balance',
    category: 'Economy',
    summary: 'Idempotent ProcessReceipt handling, cached GamePass checks, and balanced sinks/faucets.',
    tags: [
      'monetization',
      'robux',
      'gamepass',
      'devproduct',
      'product',
      'receipt',
      'processreceipt',
      'shop',
      'price',
      'economy',
      'coin',
      'gem',
      'drop',
      'gacha',
      'crate'
    ],
    content: `### Monetization & Economy Balance
- Implement \`MarketplaceService.ProcessReceipt\` exactly once on the server, idempotently: record \`receiptInfo.PurchaseId\` in the player's DataStore before returning \`Enum.ProductPurchaseDecision.PurchaseGranted\`, and return \`NotProcessedYet\` on any save failure.
- Cache \`UserOwnsGamePassAsync\` results per player session and update on \`PromptGamePassPurchaseFinished\` (always wrapped in \`pcall\`).
- Balance currency faucets (rewards, income rates) against meaningful sinks (upgrades, eggs/crates, cosmetics, rebirths) so early play feels brisk and late play stays rewarding.
- Clearly display drop rates/odds for randomized rewards and follow Roblox policy compliance for paid random items.
- Offer value-adding convenience, cosmetics, and social boosts without locking the core game loop behind mandatory paywalls.`
  },
  {
    id: 'mobile-optimization',
    title: 'Mobile Performance & Memory Hygiene',
    category: 'Performance',
    summary: 'Event connection cleanup, StreamingEnabled safety, physics tuning, and asset budgets.',
    tags: [
      'performance',
      'lag',
      'fps',
      'memory',
      'leak',
      'cleanup',
      'disconnect',
      'maid',
      'trove',
      'janitor',
      'streaming',
      'mobile',
      'optimize',
      'optimization',
      'part',
      'physics'
    ],
    content: `### Mobile Performance & Memory Hygiene
- Always clean up \`RBXScriptConnection\`s, tweens, and spawned threads when instances/characters/players are removed (use a Janitor/Trove/Maid helper or explicit cleanup tables).
- Guard against \`StreamingEnabled\` assumptions on clients: use \`WaitForChild(name, timeout)\` and handle instances streaming in/out gracefully.
- Anchor static world parts, prefer simple \`CollisionFidelity\` (\`Box\` or \`Hull\`) for decorative meshes, and disable \`CanCollide\`/\`CanTouch\`/\`CastShadow\` where unneeded.
- Reuse object pools for frequent projectiles, damage numbers, and particles instead of instantiating/destroying hundreds of parts per second.
- Avoid expensive \`RenderStepped\` work; throttle UI updates and keep per-frame loops allocation-light.
- Watch total triangle, texture, and VRAM budgets so mid-range mobile devices hold smooth frame rates.`
  },
  {
    id: 'vfx-audio-juice',
    title: 'VFX, Audio & Visual Polish',
    category: 'Presentation',
    summary: 'Layered burst particles, tweened highlights, safe audio cleanup, and cohesive feedback.',
    tags: [
      'vfx',
      'particle',
      'effect',
      'trail',
      'beam',
      'glow',
      'highlight',
      'tween',
      'sound',
      'sfx',
      'music',
      'audio',
      'juice',
      'shake',
      'camera',
      'polish'
    ],
    content: `### VFX, Audio & Visual Polish
- Emit burst particles via \`:Emit(count)\` on pre-configured attachments rather than spawning endless enabled emitters; clean up temporary attachments via \`Debris:AddItem\` or explicit cleanup.
- Pair important events with 2–3 subtle layers: brief silhouette \`Highlight\` or flash, crisp particle burst, damped camera nudge, and matching SFX.
- Randomize SFX playback speed slightly (e.g., \`0.94–1.06\`) for repeated actions like footsteps, hits, and coin pickups so audio stays fresh.
- Route music and SFX through distinct \`SoundGroup\`s so players can adjust volumes independently in settings.
- Keep VFX colors and contrast legible against bright and dark environments, and cap particle counts for mobile performance.`
  }
]

export function estimateChapterTokens(text: string): number {
  return Math.max(1, Math.ceil(text.trim().length / 4))
}

export function findPlaybookChapter(id: string): PlaybookChapterDef | undefined {
  return PLAYBOOK_CHAPTERS.find((chapter) => chapter.id === id)
}
