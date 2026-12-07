import { createClient } from "../src/client.mjs"
import { createCatalogReader, modelsFromPricing } from "../src/catalog.mjs"
const client = createClient({})
// 1) public status
const st = await client.status()
console.log("STATUS", st.status, "checkin_enabled=", st.data?.data?.checkin_enabled, "discord_oauth=", st.data?.data?.discord_oauth, "turnstile=", st.data?.data?.turnstile_check)
// 2) public pricing -> live models
const pr = await client.pricing()
console.log("PRICING", pr.status, "model count=", pr.data?.data?.length)
const live = modelsFromPricing(pr.data)
console.log("LIVE models=", Object.keys(live||{}).length, "free=", Object.values(live||{}).filter(m=>m.free).length)
// 3) catalog reader live refresh
const reader = createCatalogReader({ client })
const cat = await reader.read({ force: true })
console.log("CATALOG", Object.keys(cat).length, "sample free=", cat["grok-4.7"]?.name, "paid=", cat["kiro/claude-sonnet-5"]?.name)
// 4) gateway /v1/models without key -> expect 401/402 (proves gateway reachable)
const gm = await client.validateKey("sk-invalid-test-key-000000000000000000")
console.log("GATEWAY no-auth status=", gm.status, "ok=", gm.ok)