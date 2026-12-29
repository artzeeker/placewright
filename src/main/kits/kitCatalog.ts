import type { GameKitCategory } from '@shared/contracts'

export interface GameKitFileDef {
  relativePath: string
  content: string
}

export interface GameKitDef {
  id: string
  name: string
  category: GameKitCategory
  description: string
  dependencies: string[]
  files: GameKitFileDef[]
  setupNotes: string[]
}

export const GAME_KITS: readonly GameKitDef[] = [
  {
    id: 'datastore-save',
    name: 'DataStore Save Manager',
    category: 'persistence',
    description:
      'Session-locked DataStore profile loader with pcall/retry backoff, schema versioning, autosave, and BindToClose flushing.',
    dependencies: [],
    setupNotes: [
      'Require `Server.Kits.SaveManager` from `src/server/init.server.luau` and call `SaveManager.start()`.',
      'Edit `src/shared/Kits/SaveSchema.luau` to add your game currencies, inventory, or migration steps.',
      'Enable Studio Access to API Services in Game Settings when testing live DataStores in Studio.'
    ],
    files: [
      {
        relativePath: 'src/shared/Kits/SaveSchema.luau',
        content: `--!strict
export type PlayerData = {
\tschemaVersion: number,
\tcoins: number,
\tstreak: number,
\tlastDailyUtcDay: number,
\tprocessedReceipts: { [string]: boolean },
\townedItems: { [string]: boolean },
}

local SaveSchema = {}

SaveSchema.CURRENT_VERSION = 1

function SaveSchema.createDefault(): PlayerData
\treturn {
\t\tschemaVersion = SaveSchema.CURRENT_VERSION,
\t\tcoins = 0,
\t\tstreak = 0,
\t\tlastDailyUtcDay = 0,
\t\tprocessedReceipts = {},
\t\townedItems = {},
\t}
end

function SaveSchema.migrate(raw: any): PlayerData
\tlocal base = SaveSchema.createDefault()
\tif typeof(raw) ~= "table" then
\t\treturn base
\tend

\tbase.coins = if typeof(raw.coins) == "number" and raw.coins == raw.coins then math.max(0, math.floor(raw.coins)) else base.coins
\tbase.streak = if typeof(raw.streak) == "number" and raw.streak == raw.streak then math.max(0, math.floor(raw.streak)) else base.streak
\tbase.lastDailyUtcDay = if typeof(raw.lastDailyUtcDay) == "number" then math.floor(raw.lastDailyUtcDay) else base.lastDailyUtcDay

\tif typeof(raw.processedReceipts) == "table" then
\t\tfor id, ok in raw.processedReceipts do
\t\t\tif typeof(id) == "string" and ok == true then
\t\t\t\tbase.processedReceipts[id] = true
\t\t\tend
\t\tend
\tend

\tif typeof(raw.ownedItems) == "table" then
\t\tfor id, ok in raw.ownedItems do
\t\t\tif typeof(id) == "string" and ok == true then
\t\t\t\tbase.ownedItems[id] = true
\t\t\tend
\t\tend
\tend

\tbase.schemaVersion = SaveSchema.CURRENT_VERSION
\treturn base
end

return SaveSchema
`
      },
      {
        relativePath: 'src/server/Kits/SaveManager.luau',
        content: `--!strict
local DataStoreService = game:GetService("DataStoreService")
local Players = game:GetService("Players")
local ReplicatedStorage = game:GetService("ReplicatedStorage")

local SaveSchema = require(ReplicatedStorage:WaitForChild("Shared"):WaitForChild("Kits"):WaitForChild("SaveSchema"))

export type PlayerData = SaveSchema.PlayerData

local STORE_NAME = "RobluePlayerData_v1"
local MAX_RETRIES = 4
local AUTOSAVE_SECONDS = 90
local LOCK_TIMEOUT_SECONDS = 300

local SaveManager = {}

local store: DataStore? = nil
local profiles: { [number]: PlayerData } = {}
local dirty: { [number]: boolean } = {}
local started = false

local function getStore(): DataStore?
\tif store then
\t\treturn store
\tend
\tlocal ok, result = pcall(function()
\t\treturn DataStoreService:GetDataStore(STORE_NAME)
\tend)
\tif ok then
\t\tstore = result
\t\treturn result
\tend
\twarn("[SaveManager] DataStore unavailable (Studio API access may be disabled):", result)
\treturn nil
end

local function retryCall<T>(fn: () -> T): (boolean, any)
\tlocal lastErr: any = nil
\tfor attempt = 1, MAX_RETRIES do
\t\tlocal ok, result = pcall(fn)
\t\tif ok then
\t\t\treturn true, result
\t\tend
\t\tlastErr = result
\t\tif attempt < MAX_RETRIES then
\t\t\ttask.wait(0.5 * (2 ^ (attempt - 1)))
\t\tend
\tend
\treturn false, lastErr
end

function SaveManager.get(player: Player): PlayerData?
\treturn profiles[player.UserId]
end

function SaveManager.markDirty(player: Player)
\tif profiles[player.UserId] then
\t\tdirty[player.UserId] = true
\tend
end

function SaveManager.loadPlayer(player: Player): PlayerData
\tlocal key = "player_" .. tostring(player.UserId)
\tlocal ds = getStore()
\tif not ds then
\t\tlocal fallback = SaveSchema.createDefault()
\t\tprofiles[player.UserId] = fallback
\t\treturn fallback
\tend

\tlocal now = os.time()
\tlocal jobId = if game.JobId ~= "" then game.JobId else "studio"
\tlocal ok, saved = retryCall(function()
\t\treturn ds:UpdateAsync(key, function(current: any)
\t\t\tlocal record = if typeof(current) == "table" then current else { data = SaveSchema.createDefault() }
\t\t\tlocal lock = record.lock
\t\t\tif typeof(lock) == "table" and lock.jobId ~= jobId and typeof(lock.at) == "number" then
\t\t\t\tif (now - lock.at) < LOCK_TIMEOUT_SECONDS then
\t\t\t\t\treturn nil
\t\t\t\tend
\t\t\tend
\t\t\trecord.data = SaveSchema.migrate(record.data)
\t\t\trecord.lock = { jobId = jobId, at = now }
\t\t\treturn record
\t\tend)
\tend)

\tlocal profile = if ok and typeof(saved) == "table" then SaveSchema.migrate(saved.data) else SaveSchema.createDefault()
\tprofiles[player.UserId] = profile
\tdirty[player.UserId] = false
\treturn profile
end

function SaveManager.savePlayer(player: Player, releaseLock: boolean): boolean
\tlocal profile = profiles[player.UserId]
\tif not profile then
\t\treturn true
\tend
\tlocal ds = getStore()
\tif not ds then
\t\treturn false
\tend
\tlocal key = "player_" .. tostring(player.UserId)
\tlocal jobId = if game.JobId ~= "" then game.JobId else "studio"
\tlocal now = os.time()
\tlocal ok = retryCall(function()
\t\treturn ds:UpdateAsync(key, function(current: any)
\t\t\tlocal record = if typeof(current) == "table" then current else {}
\t\t\trecord.data = profile
\t\t\trecord.lock = if releaseLock then nil else { jobId = jobId, at = now }
\t\t\treturn record
\t\tend)
\tend)
\tif ok then
\t\tdirty[player.UserId] = false
\tend
\treturn ok
end

function SaveManager.start()
\tif started then
\t\treturn
\tend
\tstarted = true

\tPlayers.PlayerAdded:Connect(function(player)
\t\tSaveManager.loadPlayer(player)
\tend)

\tPlayers.PlayerRemoving:Connect(function(player)
\t\tSaveManager.savePlayer(player, true)
\t\tprofiles[player.UserId] = nil
\t\tdirty[player.UserId] = nil
\tend)

\tfor _, player in Players:GetPlayers() do
\t\ttask.spawn(SaveManager.loadPlayer, player)
\tend

\ttask.spawn(function()
\t\twhile true do
\t\t\ttask.wait(AUTOSAVE_SECONDS)
\t\t\tfor _, player in Players:GetPlayers() do
\t\t\t\tif dirty[player.UserId] then
\t\t\t\t\tSaveManager.savePlayer(player, false)
\t\t\t\tend
\t\t\tend
\t\tend
\tend)

\tgame:BindToClose(function()
\t\tfor _, player in Players:GetPlayers() do
\t\t\tSaveManager.savePlayer(player, true)
\t\tend
\tend)
end

return SaveManager
`
      }
    ]
  },
  {
    id: 'coin-shop',
    name: 'Coin & Pass Shop Framework',
    category: 'economy',
    description:
      'Server-authoritative coin item purchases, cached GamePass checks, and idempotent MarketplaceService.ProcessReceipt handling.',
    dependencies: ['datastore-save'],
    setupNotes: [
      'Require `Server.Kits.ShopService` and call `ShopService.start()` after `SaveManager.start()`.',
      'Replace placeholder product/pass IDs in `src/shared/Kits/ShopCatalog.luau` with your own experience IDs.'
    ],
    files: [
      {
        relativePath: 'src/shared/Kits/ShopCatalog.luau',
        content: `--!strict
export type ShopItem = {
\tid: string,
\tlabel: string,
\tpriceCoins: number,
}

export type CoinProduct = {
\tproductId: number,
\tcoins: number,
}

local ShopCatalog = {}

ShopCatalog.ITEMS = {
\t{ id = "speed_boost", label = "Speed Boost", priceCoins = 100 },
\t{ id = "golden_trail", label = "Golden Trail", priceCoins = 250 },
} :: { ShopItem }

ShopCatalog.DEV_PRODUCTS = {
\t-- Replace with real Developer Product IDs from Creator Hub
} :: { CoinProduct }

function ShopCatalog.findItem(itemId: string): ShopItem?
\tfor _, item in ShopCatalog.ITEMS do
\t\tif item.id == itemId then
\t\t\treturn item
\t\tend
\tend
\treturn nil
end

function ShopCatalog.findProduct(productId: number): CoinProduct?
\tfor _, product in ShopCatalog.DEV_PRODUCTS do
\t\tif product.productId == productId then
\t\t\treturn product
\t\tend
\tend
\treturn nil
end

return ShopCatalog
`
      },
      {
        relativePath: 'src/server/Kits/ShopService.luau',
        content: `--!strict
local MarketplaceService = game:GetService("MarketplaceService")
local Players = game:GetService("Players")
local ReplicatedStorage = game:GetService("ReplicatedStorage")

local ShopCatalog = require(ReplicatedStorage:WaitForChild("Shared"):WaitForChild("Kits"):WaitForChild("ShopCatalog"))
local SaveManager = require(script.Parent:WaitForChild("SaveManager"))

local ShopService = {}

local lastBuyAt: { [number]: number } = {}
local gamePassCache: { [string]: boolean } = {}
local started = false

local function getOrCreateRemotes(): (RemoteEvent, RemoteEvent)
\tlocal folder = ReplicatedStorage:FindFirstChild("KitRemotes")
\tif not folder then
\t\tfolder = Instance.new("Folder")
\t\tfolder.Name = "KitRemotes"
\t\tfolder.Parent = ReplicatedStorage
\tend

\tlocal buyEvent = folder:FindFirstChild("ShopPurchase") :: RemoteEvent?
\tif not buyEvent then
\t\tlocal ev = Instance.new("RemoteEvent")
\t\tev.Name = "ShopPurchase"
\t\tev.Parent = folder
\t\tbuyEvent = ev
\tend

\tlocal resultEvent = folder:FindFirstChild("ShopResult") :: RemoteEvent?
\tif not resultEvent then
\t\tlocal ev = Instance.new("RemoteEvent")
\t\tev.Name = "ShopResult"
\t\tev.Parent = folder
\t\tresultEvent = ev
\tend

\treturn buyEvent :: RemoteEvent, resultEvent :: RemoteEvent
end

function ShopService.ownsGamePass(player: Player, passId: number): boolean
\tif passId <= 0 then
\t\treturn false
\tend
\tlocal key = tostring(player.UserId) .. ":" .. tostring(passId)
\tif gamePassCache[key] ~= nil then
\t\treturn gamePassCache[key]
\tend
\tlocal ok, owns = pcall(function()
\t\treturn MarketplaceService:UserOwnsGamePassAsync(player.UserId, passId)
\tend)
\tlocal owned = ok and owns == true
\tif ok then
\t\tgamePassCache[key] = owned
\tend
\treturn owned
end

function ShopService.start()
\tif started then
\t\treturn
\tend
\tstarted = true

\tlocal buyEvent, resultEvent = getOrCreateRemotes()

\tbuyEvent.OnServerEvent:Connect(function(player: Player, itemId: unknown)
\t\tif typeof(itemId) ~= "string" or #itemId == 0 or #itemId > 64 then
\t\t\tresultEvent:FireClient(player, false, "Invalid item.")
\t\t\treturn
\t\tend
\t\tlocal now = os.clock()
\t\tif now - (lastBuyAt[player.UserId] or 0) < 0.35 then
\t\t\treturn
\t\tend
\t\tlastBuyAt[player.UserId] = now

\t\tlocal item = ShopCatalog.findItem(itemId)
\t\tif not item then
\t\t\tresultEvent:FireClient(player, false, "Unknown item.")
\t\t\treturn
\t\tend
\t\tlocal profile = SaveManager.get(player)
\t\tif not profile then
\t\t\tresultEvent:FireClient(player, false, "Profile still loading.")
\t\t\treturn
\t\tend
\t\tif profile.ownedItems[item.id] then
\t\t\tresultEvent:FireClient(player, false, "Already owned.")
\t\t\treturn
\t\tend
\t\tif profile.coins < item.priceCoins then
\t\t\tresultEvent:FireClient(player, false, "Not enough coins.")
\t\t\treturn
\t\tend

\t\tprofile.coins -= item.priceCoins
\t\tprofile.ownedItems[item.id] = true
\t\tSaveManager.markDirty(player)
\t\tresultEvent:FireClient(player, true, item.id)
\tend)

\tMarketplaceService.ProcessReceipt = function(receiptInfo)
\t\tlocal player = Players:GetPlayerByUserId(receiptInfo.PlayerId)
\t\tif not player then
\t\t\treturn Enum.ProductPurchaseDecision.NotProcessedYet
\t\tend
\t\tlocal profile = SaveManager.get(player)
\t\tif not profile then
\t\t\treturn Enum.ProductPurchaseDecision.NotProcessedYet
\t\tend
\t\tlocal purchaseId = receiptInfo.PurchaseId
\t\tif profile.processedReceipts[purchaseId] then
\t\t\treturn Enum.ProductPurchaseDecision.PurchaseGranted
\t\tend
\t\tlocal product = ShopCatalog.findProduct(receiptInfo.ProductId)
\t\tif not product then
\t\t\treturn Enum.ProductPurchaseDecision.NotProcessedYet
\t\tend

\t\tprofile.coins += product.coins
\t\tprofile.processedReceipts[purchaseId] = true
\t\tlocal saved = SaveManager.savePlayer(player, false)
\t\tif saved then
\t\t\treturn Enum.ProductPurchaseDecision.PurchaseGranted
\t\tend
\t\treturn Enum.ProductPurchaseDecision.NotProcessedYet
\tend

\tMarketplaceService.PromptGamePassPurchaseFinished:Connect(function(player, passId, purchased)
\t\tif purchased then
\t\t\tlocal key = tostring(player.UserId) .. ":" .. tostring(passId)
\t\t\tgamePassCache[key] = true
\t\tend
\tend)

\tPlayers.PlayerRemoving:Connect(function(player)
\t\tlastBuyAt[player.UserId] = nil
\t\tlocal prefix = tostring(player.UserId) .. ":"
\t\tfor key in gamePassCache do
\t\t\tif string.sub(key, 1, #prefix) == prefix then
\t\t\t\tgamePassCache[key] = nil
\t\t\tend
\t\tend
\tend)
end

return ShopService
`
      }
    ]
  },
  {
    id: 'round-loop',
    name: 'Round & Lobby Loop Controller',
    category: 'gameplay',
    description:
      'Clean intermission -> active round -> cleanup state machine with ReplicatedStorage state attributes for late joiners.',
    dependencies: [],
    setupNotes: [
      'Require `Server.Kits.RoundController` and pass optional `onRoundStart` / `onRoundEnd` callbacks.',
      'Clients can read `ReplicatedStorage` attributes `RoundPhase` and `RoundTimeLeft` for HUD updates.'
    ],
    files: [
      {
        relativePath: 'src/shared/Kits/RoundTypes.luau',
        content: `--!strict
export type RoundPhase = "intermission" | "active" | "ending"

export type RoundConfig = {
\tminPlayers: number,
\tintermissionSeconds: number,
\troundSeconds: number,
\tendingSeconds: number,
}

local RoundTypes = {}

RoundTypes.DEFAULT_CONFIG = {
\tminPlayers = 1,
\tintermissionSeconds = 12,
\troundSeconds = 60,
\tendingSeconds = 5,
} :: RoundConfig

return RoundTypes
`
      },
      {
        relativePath: 'src/server/Kits/RoundController.luau',
        content: `--!strict
local Players = game:GetService("Players")
local ReplicatedStorage = game:GetService("ReplicatedStorage")

local RoundTypes = require(ReplicatedStorage:WaitForChild("Shared"):WaitForChild("Kits"):WaitForChild("RoundTypes"))

export type RoundHooks = {
\tonRoundStart: ((participants: { Player }) -> ())?,
\tonRoundEnd: ((participants: { Player }) -> ())?,
}

local RoundController = {}

local running = false

local function publishState(phase: RoundTypes.RoundPhase, timeLeft: number)
\tReplicatedStorage:SetAttribute("RoundPhase", phase)
\tReplicatedStorage:SetAttribute("RoundTimeLeft", math.max(0, math.floor(timeLeft)))
end

local function countdown(phase: RoundTypes.RoundPhase, seconds: number)
\tfor remaining = seconds, 1, -1 do
\t\tif not running then
\t\t\treturn
\t\tend
\t\tpublishState(phase, remaining)
\t\ttask.wait(1)
\tend
\tpublishState(phase, 0)
end

function RoundController.start(configOverride: RoundTypes.RoundConfig?, hooks: RoundHooks?)
\tif running then
\t\treturn
\tend
\trunning = true
\tlocal cfg = configOverride or RoundTypes.DEFAULT_CONFIG

\ttask.spawn(function()
\t\twhile running do
\t\t\twhile running and #Players:GetPlayers() < cfg.minPlayers do
\t\t\t\tpublishState("intermission", cfg.intermissionSeconds)
\t\t\t\ttask.wait(1)
\t\t\tend
\t\t\tif not running then
\t\t\t\tbreak
\t\t\tend

\t\t\tcountdown("intermission", cfg.intermissionSeconds)
\t\t\tif not running then
\t\t\t\tbreak
\t\t\tend

\t\t\tlocal participants = Players:GetPlayers()
\t\t\tif hooks and hooks.onRoundStart then
\t\t\t\tlocal ok, err = pcall(hooks.onRoundStart, participants)
\t\t\t\tif not ok then
\t\t\t\t\twarn("[RoundController] onRoundStart error:", err)
\t\t\t\tend
\t\t\tend

\t\t\tcountdown("active", cfg.roundSeconds)

\t\t\tif hooks and hooks.onRoundEnd then
\t\t\t\tlocal ok, err = pcall(hooks.onRoundEnd, participants)
\t\t\t\tif not ok then
\t\t\t\t\twarn("[RoundController] onRoundEnd error:", err)
\t\t\t\tend
\t\t\tend

\t\t\tcountdown("ending", cfg.endingSeconds)
\t\tend
\tend)
end

function RoundController.stop()
\trunning = false
end

return RoundController
`
      }
    ]
  },
  {
    id: 'daily-rewards',
    name: 'Daily Rewards & Spin Wheel',
    category: 'economy',
    description:
      'UTC-day login streak tracking with server-side weighted spin wheel prize rolls (tamper-proof against client clock changes).',
    dependencies: ['datastore-save'],
    setupNotes: [
      'Require `Server.Kits.DailyRewardsService` and call `DailyRewardsService.start()` after `SaveManager.start()`.',
      'Customize rewards and weights inside `src/shared/Kits/DailyRewardsConfig.luau`.'
    ],
    files: [
      {
        relativePath: 'src/shared/Kits/DailyRewardsConfig.luau',
        content: `--!strict
export type SpinPrize = {
\tid: string,
\tlabel: string,
\tcoins: number,
\tweight: number,
}

local DailyRewardsConfig = {}

DailyRewardsConfig.STREAK_COINS = { 50, 75, 100, 150, 200, 250, 500 }

DailyRewardsConfig.SPIN_PRIZES = {
\t{ id = "small_coins", label = "50 Coins", coins = 50, weight = 45 },
\t{ id = "med_coins", label = "125 Coins", coins = 125, weight = 30 },
\t{ id = "big_coins", label = "300 Coins", coins = 300, weight = 18 },
\t{ id = "jackpot", label = "1,000 Coins", coins = 1000, weight = 7 },
} :: { SpinPrize }

function DailyRewardsConfig.rollPrize(rng: Random): SpinPrize
\tlocal total = 0
\tfor _, prize in DailyRewardsConfig.SPIN_PRIZES do
\t\ttotal += prize.weight
\tend
\tlocal pick = rng:NextNumber(0, total)
\tlocal cursor = 0
\tfor _, prize in DailyRewardsConfig.SPIN_PRIZES do
\t\tcursor += prize.weight
\t\tif pick <= cursor then
\t\t\treturn prize
\t\tend
\tend
\treturn DailyRewardsConfig.SPIN_PRIZES[1]
end

return DailyRewardsConfig
`
      },
      {
        relativePath: 'src/server/Kits/DailyRewardsService.luau',
        content: `--!strict
local ReplicatedStorage = game:GetService("ReplicatedStorage")

local DailyRewardsConfig = require(ReplicatedStorage:WaitForChild("Shared"):WaitForChild("Kits"):WaitForChild("DailyRewardsConfig"))
local SaveManager = require(script.Parent:WaitForChild("SaveManager"))

local DailyRewardsService = {}

local rng = Random.new()
local started = false

local function currentUtcDay(): number
\treturn math.floor(os.time() / 86400)
end

local function ensureRemote(): RemoteEvent
\tlocal folder = ReplicatedStorage:FindFirstChild("KitRemotes")
\tif not folder then
\t\tfolder = Instance.new("Folder")
\t\tfolder.Name = "KitRemotes"
\t\tfolder.Parent = ReplicatedStorage
\tend
\tlocal existing = folder:FindFirstChild("ClaimDailyReward") :: RemoteEvent?
\tif existing then
\t\treturn existing
\tend
\tlocal ev = Instance.new("RemoteEvent")
\tev.Name = "ClaimDailyReward"
\tev.Parent = folder
\treturn ev
end

function DailyRewardsService.claim(player: Player): (boolean, number, number, string?)
\tlocal profile = SaveManager.get(player)
\tif not profile then
\t\treturn false, 0, 0, nil
\tend
\tlocal today = currentUtcDay()
\tif profile.lastDailyUtcDay >= today then
\t\treturn false, profile.streak, 0, nil
\tend

\tif profile.lastDailyUtcDay == today - 1 then
\t\tprofile.streak += 1
\telse
\t\tprofile.streak = 1
\tend
\tprofile.lastDailyUtcDay = today

\tlocal streakIdx = ((profile.streak - 1) % #DailyRewardsConfig.STREAK_COINS) + 1
\tlocal baseReward = DailyRewardsConfig.STREAK_COINS[streakIdx]
\tlocal spin = DailyRewardsConfig.rollPrize(rng)
\tlocal totalCoins = baseReward + spin.coins

\tprofile.coins += totalCoins
\tSaveManager.markDirty(player)
\treturn true, profile.streak, totalCoins, spin.id
end

function DailyRewardsService.start()
\tif started then
\t\treturn
\tend
\tstarted = true
\tlocal remote = ensureRemote()
\tremote.OnServerEvent:Connect(function(player: Player)
\t\tlocal ok, streak, coins, prizeId = DailyRewardsService.claim(player)
\t\tremote:FireClient(player, ok, streak, coins, prizeId)
\tend)
end

return DailyRewardsService
`
      }
    ]
  },
  {
    id: 'mobile-hud',
    name: 'Phone-First HUD & Menu Shell',
    category: 'ui',
    description:
      'Responsive Scale-based ScreenGui shell with aspect/size constraints, safe-area padding, single-modal controller, and toast pops.',
    dependencies: [],
    setupNotes: [
      'Require `Client.Kits.MobileHudController` from `src/client/init.client.luau` and call `MobileHudController.mount()`.',
      'Use `MobileHudController.showToast("Message")` to display clean non-blocking notifications.'
    ],
    files: [
      {
        relativePath: 'src/client/Kits/MobileHudController.luau',
        content: `--!strict
local Players = game:GetService("Players")
local TweenService = game:GetService("TweenService")

local MobileHudController = {}

local activeGui: ScreenGui? = nil
local toastLabel: TextLabel? = nil
local activeModal: Frame? = nil

function MobileHudController.mount(): ScreenGui
\tif activeGui then
\t\treturn activeGui
\tend

\tlocal player = Players.LocalPlayer
\tlocal playerGui = player:WaitForChild("PlayerGui")

\tlocal gui = Instance.new("ScreenGui")
\tgui.Name = "MobileHudShell"
\tgui.ResetOnSpawn = false
\tgui.ZIndexBehavior = Enum.ZIndexBehavior.Sibling

\tlocal safeArea = Instance.new("Frame")
\tsafeArea.Name = "SafeArea"
\tsafeArea.BackgroundTransparency = 1
\tsafeArea.Size = UDim2.fromScale(1, 1)
\tsafeArea.Parent = gui

\tlocal padding = Instance.new("UIPadding")
\tpadding.PaddingTop = UDim.new(0.03, 0)
\tpadding.PaddingBottom = UDim.new(0.03, 0)
\tpadding.PaddingLeft = UDim.new(0.025, 0)
\tpadding.PaddingRight = UDim.new(0.025, 0)
\tpadding.Parent = safeArea

\tlocal toast = Instance.new("TextLabel")
\ttoast.Name = "Toast"
\ttoast.AnchorPoint = Vector2.new(0.5, 0)
\ttoast.Position = UDim2.fromScale(0.5, 0.04)
\ttoast.Size = UDim2.fromScale(0.45, 0.08)
\ttoast.BackgroundColor3 = Color3.fromRGB(24, 26, 31)
\ttoast.BackgroundTransparency = 1
\ttoast.TextTransparency = 1
\ttoast.TextColor3 = Color3.fromRGB(234, 237, 242)
\ttoast.Font = Enum.Font.GothamSemibold
\ttoast.TextScaled = true
\ttoast.Visible = false
\ttoast.Parent = safeArea

\tlocal sizeConstraint = Instance.new("UISizeConstraint")
\tsizeConstraint.MinSize = Vector2.new(180, 40)
\tsizeConstraint.MaxSize = Vector2.new(440, 56)
\tsizeConstraint.Parent = toast

\tlocal textConstraint = Instance.new("UITextSizeConstraint")
\ttextConstraint.MinTextSize = 12
\ttextConstraint.MaxTextSize = 18
\ttextConstraint.Parent = toast

\tlocal corner = Instance.new("UICorner")
\tcorner.CornerRadius = UDim.new(0.25, 0)
\tcorner.Parent = toast

\tgui.Parent = playerGui
\tactiveGui = gui
\ttoastLabel = toast
\treturn gui
end

function MobileHudController.setOpenModal(modal: Frame?)
\tif activeModal and activeModal ~= modal then
\t\tactiveModal.Visible = false
\tend
\tactiveModal = modal
\tif activeModal then
\t\tactiveModal.Visible = true
\tend
end

function MobileHudController.showToast(message: string, durationSeconds: number?)
\tlocal label = toastLabel
\tif not label then
\t\tMobileHudController.mount()
\t\tlabel = toastLabel
\tend
\tif not label then
\t\treturn
\tend

\tlabel.Text = message
\tlabel.Visible = true
\tlocal tweenIn = TweenService:Create(
\t\tlabel,
\t\tTweenInfo.new(0.18, Enum.EasingStyle.Quad, Enum.EasingDirection.Out),
\t\t{ BackgroundTransparency = 0.12, TextTransparency = 0 }
\t)
\ttweenIn:Play()

\ttask.delay(durationSeconds or 2.2, function()
\t\tif label.Text ~= message then
\t\t\treturn
\t\tend
\t\tlocal tweenOut = TweenService:Create(
\t\t\tlabel,
\t\t\tTweenInfo.new(0.22, Enum.EasingStyle.Quad, Enum.EasingDirection.In),
\t\t\t{ BackgroundTransparency = 1, TextTransparency = 1 }
\t\t)
\t\ttweenOut:Play()
\t\ttweenOut.Completed:Once(function()
\t\t\tif label.Text == message then
\t\t\t\tlabel.Visible = false
\t\t\tend
\t\tend)
\tend)
end

return MobileHudController
`
      }
    ]
  },
  {
    id: 'vfx-juice',
    name: 'VFX & Game-Feel Helper',
    category: 'vfx',
    description:
      'Damped camera shake, brief animation hit-stop, Debris-cleaned particle bursts, and pitch-varied SFX playback.',
    dependencies: [],
    setupNotes: [
      'Require `Client.Kits.VfxJuice` from client weapon/action scripts.',
      'Call `VfxJuice.shakeCamera(0.35, 0.18)` or `VfxJuice.playSfx(soundId, 0.7)` on impacts.'
    ],
    files: [
      {
        relativePath: 'src/client/Kits/VfxJuice.luau',
        content: `--!strict
local Debris = game:GetService("Debris")
local RunService = game:GetService("RunService")
local SoundService = game:GetService("SoundService")

local VfxJuice = {}

local rng = Random.new()

function VfxJuice.shakeCamera(intensity: number, durationSeconds: number)
\tlocal camera = workspace.CurrentCamera
\tif not camera then
\t\treturn
\tend
\tlocal start = os.clock()
\tlocal connection: RBXScriptConnection? = nil
\tconnection = RunService.RenderStepped:Connect(function()
\t\tlocal elapsed = os.clock() - start
\t\tif elapsed >= durationSeconds then
\t\t\tif connection then
\t\t\t\tconnection:Disconnect()
\t\t\tend
\t\t\treturn
\t\tend
\t\tlocal decay = 1 - (elapsed / durationSeconds)
\t\tlocal offset = Vector3.new(
\t\t\t(rng:NextNumber() * 2 - 1) * intensity * decay,
\t\t\t(rng:NextNumber() * 2 - 1) * intensity * decay,
\t\t\t0
\t\t)
\t\tcamera.CFrame = camera.CFrame * CFrame.new(offset)
\tend)
end

function VfxJuice.hitStop(track: AnimationTrack?, pauseSeconds: number)
\tif not track then
\t\treturn
\tend
\tlocal previousSpeed = track.Speed
\ttrack:AdjustSpeed(0.05)
\ttask.delay(pauseSeconds, function()
\t\tif track.IsPlaying then
\t\t\ttrack:AdjustSpeed(previousSpeed)
\t\tend
\tend)
end

function VfxJuice.emitBurst(worldPosition: Vector3, color: Color3, count: number?)
\tlocal anchor = Instance.new("Part")
\tanchor.Anchored = true
\tanchor.CanCollide = false
\tanchor.CanTouch = false
\tanchor.CanQuery = false
\tanchor.Transparency = 1
\tanchor.Size = Vector3.new(0.2, 0.2, 0.2)
\tanchor.Position = worldPosition
\tanchor.Parent = workspace

\tlocal emitter = Instance.new("ParticleEmitter")
\temitter.Color = ColorSequence.new(color)
\temitter.Rate = 0
\temitter.Lifetime = NumberRange.new(0.22, 0.45)
\temitter.Speed = NumberRange.new(8, 16)
\temitter.SpreadAngle = Vector2.new(180, 180)
\temitter.Size = NumberSequence.new({
\t\tNumberSequenceKeypoint.new(0, 0.45),
\t\tNumberSequenceKeypoint.new(1, 0),
\t})
\temitter.Parent = anchor
\temitter:Emit(count or 12)
\tDebris:AddItem(anchor, 1.0)
end

function VfxJuice.playSfx(soundId: string, volume: number?, pitchJitter: number?)
\tlocal sound = Instance.new("Sound")
\tsound.SoundId = soundId
\tsound.Volume = volume or 0.65
\tlocal jitter = pitchJitter or 0.06
\tsound.PlaybackSpeed = 1 + rng:NextNumber(-jitter, jitter)
\tsound.Parent = SoundService
\tsound:Play()
\tDebris:AddItem(sound, 4.0)
end

return VfxJuice
`
      }
    ]
  }
]

export function findGameKit(id: string): GameKitDef | undefined {
  return GAME_KITS.find((kit) => kit.id === id)
}
