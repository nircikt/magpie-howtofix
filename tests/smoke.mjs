import { HowToFixPlugin } from "../index.mjs"
import { MODEL_ROWS } from "../src/models.mjs"
const p = await HowToFixPlugin({}, {})
const cfg = { provider: {} }
await p.config(cfg)
const models = await p.provider.models(null, {})
const ids = Object.keys(models)
const free = ids.filter(id => models[id].free)
console.log(JSON.stringify({
  total: ids.length,
  free: free.length,
  freeIds: free,
  hasName: models['grok-4.7']?.name,
  paidName: models['kiro/claude-sonnet-5']?.name,
  authMethods: p.auth.methods.map(m => m.label),
  providerId: p.provider.id,
  configApi: cfg.provider.howtofix.api,
}))