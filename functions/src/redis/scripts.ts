export const MATCH_BET_LUA_V3 = `
local status, result = pcall(function()
    local myBookKey = KEYS[1]
    local oppBookKey = KEYS[2]
    local myAmountsKey = KEYS[3]
    local oppAmountsKey = KEYS[4]
    local matchStreamKey = KEYS[5]

    local side = string.upper(ARGV[1]) -- Case insensitive
    local odds = tonumber(ARGV[2])
    local amount = tonumber(ARGV[3])
    local betId = ARGV[4]
    local uid = ARGV[5]
    local timestamp = ARGV[6]
    local eventId = ARGV[7]
    local limit = tonumber(ARGV[8] or '50')

    local remaining = amount
    local matchedTotal = 0
    local matches = {}
    local limitReached = false

    -- 1. ATTEMPT MATCHING
    local oppOrders
    if side == 'BACK' then
        -- Backer looks for Layers (Low Odds First -> ZRANGE)
        -- Match if LayOdds >= MyOdds
        -- Lay Book is sorted Low to High (ZRANGE).
        -- We want to match the Highest Odds possible?
        -- No, we match the Best Available Price.
        -- Best Lay Price is High Odds.
        -- But Lay Book is sorted Low to High (Cheapest Liability).
        -- Wait. If I Back @ 2.0.
        -- Lay @ 1.9. (Liability 0.9).
        -- Lay @ 2.1. (Liability 1.1).
        -- Which one is "Best" for Backer? 2.1 (Higher Payout).
        -- So Backer should match against High Odds Lays.
        -- So we should iterate ZREVRANGE (High to Low).
        oppOrders = redis.call('ZREVRANGE', oppBookKey, 0, limit, 'WITHSCORES')
    else
        -- Layer looks for Backers (High Odds First -> ZREVRANGE)
        -- Match if BackOdds <= MyOdds
        -- Back Book is sorted High to Low.
        -- Best Back Price is Low Odds (for Layer).
        -- But we match the Market Price (Highest Back).
        -- So we iterate ZREVRANGE (High to Low).
        oppOrders = redis.call('ZREVRANGE', oppBookKey, 0, limit, 'WITHSCORES')
    end
    
    -- Check if we fetched a full page, implying there might be more
    if #oppOrders >= (limit * 2) then
        limitReached = true
    end

    for i = 1, #oppOrders, 2 do
        if remaining <= 0 then break end
        
        local oppBetId = oppOrders[i]
        local oppOdds = tonumber(oppOrders[i+1])
        local oppAmount = tonumber(redis.call('HGET', oppAmountsKey, oppBetId) or '0')
        
        local isMatch = false
        if side == 'BACK' then
            -- Backer wants High Odds. Match if Opp(Lay) >= MyOdds
            if oppOdds >= odds then isMatch = true end
        else
            -- Layer wants Low Odds. Match if Opp(Back) <= MyOdds
            if oppOdds <= odds then isMatch = true end
        end
        
        if isMatch and oppAmount > 0 then
            local matchAmount = math.min(remaining, oppAmount)
            
            -- 20% Rule: Minimum fill must be 20% of Maker's available amount
            local threshold = oppAmount * 0.20
            if matchAmount >= threshold then
                -- Update Opponent
                local oppRemaining = oppAmount - matchAmount
                if oppRemaining == 0 then
                    redis.call('ZREM', oppBookKey, oppBetId)
                    redis.call('HDEL', oppAmountsKey, oppBetId)
                else
                    redis.call('HSET', oppAmountsKey, oppBetId, oppRemaining)
                end
                
                -- Update Me
                remaining = remaining - matchAmount
                matchedTotal = matchedTotal + matchAmount
                
                -- Record Match
                local matchEntry = {
                    maker = oppBetId,
                    taker = betId,
                    amount = matchAmount,
                    odds = oppOdds, -- Match at Maker's Price
                    timestamp = timestamp
                }
                table.insert(matches, matchEntry)
                
                -- Publish to Stream (JSON for Ledger Worker)
                local matchPayload = cjson.encode({
                    makerBetId = oppBetId,
                    takerBetId = betId,
                    amount = matchAmount,
                    odds = oppOdds,
                    eventId = eventId,
                    timestamp = timestamp
                })
                redis.call('XADD', matchStreamKey, '*', 'data', matchPayload)
            end
        end
    end

    -- 2. PLACE REMAINING
    if remaining > 0 then
        redis.call('ZADD', myBookKey, odds, betId)
        redis.call('HSET', myAmountsKey, betId, remaining)
    end

    return cjson.encode({
        matched = matchedTotal,
        remaining = remaining,
        matches = matches,
        limitReached = limitReached
    })
end)

if status then
    return result
else
    return cjson.encode({ error = result })
end
`;

export const CANCEL_BET_LUA = `
local betId = KEYS[1]
local side = ARGV[1]
local eventId = ARGV[2]
local selection = ARGV[3]
local odds = ARGV[4]

local bookKey = "market:" .. eventId .. ":" .. selection .. ":" .. side
local amountsKey = "market_amounts:" .. eventId .. ":" .. selection .. ":" .. side

-- Check if bet exists in the order book
local score = redis.call('ZSCORE', bookKey, betId)
if not score then
    return 0 -- Bet not found (already matched or cancelled)
end

-- Get current amount
local amount = tonumber(redis.call('HGET', amountsKey, betId) or '0')

-- Remove from Order Book and Amounts
redis.call('ZREM', bookKey, betId)
redis.call('HDEL', amountsKey, betId)

return amount
`;

export const GET_MARKET_VIEW_LUA = `
local eventId = ARGV[1]
local selections = {'home', 'draw', 'away'}
local sides = {'BACK', 'LAY'}
local result = {}

for _, selection in ipairs(selections) do
    result[selection] = {}
    for _, side in ipairs(sides) do
        local bookKey = "market:" .. eventId .. ":" .. selection .. ":" .. side
        local amountsKey = "market_amounts:" .. eventId .. ":" .. selection .. ":" .. side
        
        -- Get top 50 orders to aggregate
        local orders
        if side == 'BACK' then
             orders = redis.call('ZREVRANGE', bookKey, 0, 49, 'WITHSCORES')
        else
             orders = redis.call('ZRANGE', bookKey, 0, 49, 'WITHSCORES')
        end
        
        local levels = {}
        local levelMap = {}
        
        for i = 1, #orders, 2 do
            local betId = orders[i]
            local odds = tonumber(orders[i+1])
            local amount = tonumber(redis.call('HGET', amountsKey, betId) or '0')
            
            if amount > 0 then
                -- Convert to string key for map, but keep numeric for sorting later if needed
                local oddsKey = tostring(odds)
                if not levelMap[oddsKey] then
                    levelMap[oddsKey] = { price = odds, size = 0 }
                    table.insert(levels, levelMap[oddsKey])
                end
                levelMap[oddsKey].size = levelMap[oddsKey].size + amount
            end
        end
        
        -- Return lowercase keys for frontend compatibility if needed, or keep uppercase
        -- Frontend likely expects 'back' and 'lay' properties.
        local sideKey = string.lower(side)
        result[selection][sideKey] = levels
    end
end

return cjson.encode(result)
`;

export const CONSUME_BET_LUA = `
local betId = KEYS[1]
local amountToConsume = tonumber(ARGV[1])
local side = ARGV[2]
local eventId = ARGV[3]
local selection = ARGV[4]
local odds = ARGV[5]

local bookKey = "market:" .. eventId .. ":" .. selection .. ":" .. side
local amountsKey = "market_amounts:" .. eventId .. ":" .. selection .. ":" .. side

local current = tonumber(redis.call('HGET', amountsKey, betId) or '0')
if current == 0 then return 0 end

local newAmount = current - amountToConsume
if newAmount <= 0 then
    redis.call('ZREM', bookKey, betId)
    redis.call('HDEL', amountsKey, betId)
    return current
else
    redis.call('HSET', amountsKey, betId, newAmount)
    return amountToConsume
end
`;
